import {
  effectiveColorSettings,
  evaluateAnimatedTransform,
} from "../model/keyframes";
import {
  Asset,
  defaultCaptionStyle,
  ProjectDocument,
} from "../model/project";
import { findActiveCaptions } from "../model/srt";
import { getMediaPreviewUrl, rustFfmpegPreviewFrame } from "../services/tauriBridge";
import {
  CompactTrackIndex,
  fetchTrackSamplesRange,
  findNextSyncIndex,
  findPrecedingSyncIndex,
  findSampleIndexByTime,
  sharedMp4Cache,
} from "./mp4Index";
import {
  computeClipFadeFactor,
  drawCaptionCueOverlay,
  drawTextOverlayClip,
} from "./textRenderer";
import {
  ActiveTrackClip,
  AdaptiveDraftController,
  computeAspectFitRect,
  DraftModeSetting,
  PreviewQualityMode,
  resolveActiveTextLayers,
  resolveActiveVideoLayers,
} from "./timelinePlayback";

export type DecodeModeLabel =
  | "idle"
  | "webcodecs-proxy"
  | "webcodecs-original"
  | "html-video"
  | "ffmpeg-fallback"
  | "image";

export interface CompositorTelemetry {
  fps: number;
  targetFps: number;
  droppedFrames: number;
  activeDecoders: number;
  draftScale: number;
  quality: PreviewQualityMode;
  draftSetting: DraftModeSetting;
  decodeMode: DecodeModeLabel;
  seekLatencyMs: number;
  sliceCacheMb: number;
}

interface DecodedFrameEntry {
  tsUs: number;
  frame: VideoFrame;
}

function resolveBestSampleNearTime(
  track: CompactTrackIndex,
  targetUs: number
): number {
  if (track.count === 0) return -1;
  const rough = findSampleIndexByTime(track, targetUs);
  const lo = Math.max(0, rough - 6);
  const hi = Math.min(track.count - 1, rough + 8);
  let best = rough;
  let bestDiff = Math.abs(track.ctsUs[rough] - targetUs);
  for (let i = lo; i <= hi; i++) {
    const cts = track.ctsUs[i];
    if (cts <= targetUs + 8_000) {
      const diff = targetUs - cts;
      if (diff >= -8_000 && Math.abs(diff) <= bestDiff) {
        best = i;
        bestDiff = Math.abs(diff);
      }
    }
  }
  return best;
}

/**
 * Single hardware/software VideoDecoder stream slot.
 * Two slots max ensure strictly <= 2 concurrent video decodes across the app.
 */
class VideoDecoderSlot {
  private decoder: VideoDecoder | null = null;
  private configKey = "";
  private activeUrl = "";
  private activeTrack: CompactTrackIndex | null = null;

  private frames: DecodedFrameEntry[] = [];
  private currentFrame: DecodedFrameEntry | null = null;
  private currentSyncIdx = -1;
  private fedUpToIdx = -1;
  private discardBeforeUs = -1;

  private busy = false;
  private prefetchBusy = false;
  private closed = false;
  private generation = 0;
  private unsupportedCodecs = new Set<string>();

  private ffmpegFrame: { key: string; bitmap: ImageBitmap } | null = null;
  private ffmpegBusy = false;
  private pendingFfmpegReq: {
    assetPath: string;
    timeSec: number;
    maxW: number;
    key: string;
  } | null = null;

  private htmlVideo: HTMLVideoElement | null = null;
  private htmlVideoUrl = "";
  private htmlVideoReady = false;
  private htmlLoadPromise: Promise<boolean> | null = null;
  private htmlSeekInFlight = false;
  private htmlFailedUrls = new Set<string>();

  public isDecoderActive(): boolean {
    return (
      (this.decoder !== null && this.decoder.state === "configured") ||
      (this.htmlVideo !== null && !this.htmlVideo.paused && this.htmlVideoReady)
    );
  }

  public isCodecUnsupported(codec: string): boolean {
    return this.unsupportedCodecs.has(codec);
  }

  private clearDecodedFrames(): void {
    if (this.currentFrame) {
      this.currentFrame.frame.close();
      this.currentFrame = null;
    }
    for (const f of this.frames) {
      f.frame.close();
    }
    this.frames = [];
  }

  public pauseHtmlVideo(): void {
    if (this.htmlVideo && !this.htmlVideo.paused) {
      try {
        this.htmlVideo.pause();
      } catch {
        // ignore pause errors
      }
    }
  }

  public releaseHtmlVideo(): void {
    this.pauseHtmlVideo();
    this.htmlVideoUrl = "";
    this.htmlVideoReady = false;
    this.htmlLoadPromise = null;
    this.htmlSeekInFlight = false;
    if (this.htmlVideo) {
      try {
        this.htmlVideo.removeAttribute("src");
        this.htmlVideo.load();
      } catch {
        // ignore cleanup errors
      }
      this.htmlVideo = null;
    }
  }

  public releaseWebCodecsOnly(): void {
    this.generation++;
    this.clearDecodedFrames();
    this.configKey = "";
    this.activeUrl = "";
    this.activeTrack = null;
    this.currentSyncIdx = -1;
    this.fedUpToIdx = -1;
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // ignore close errors
      }
      this.decoder = null;
    }
  }

  public releaseDecoder(): void {
    this.pauseHtmlVideo();
    this.releaseWebCodecsOnly();
  }

  public releaseAll(): void {
    this.closed = true;
    this.releaseDecoder();
    this.releaseHtmlVideo();
    if (this.ffmpegFrame) {
      this.ffmpegFrame.bitmap.close();
      this.ffmpegFrame = null;
    }
  }

  private insertDecodedFrame(frame: VideoFrame): void {
    const tsUs = frame.timestamp ?? 0;
    if (this.discardBeforeUs >= 0 && tsUs < this.discardBeforeUs) {
      frame.close();
      return;
    }
    this.frames.push({ tsUs, frame });
    // Keep presentation timestamp order in case B-frames reorder
    if (
      this.frames.length >= 2 &&
      this.frames[this.frames.length - 2].tsUs > tsUs
    ) {
      this.frames.sort((a, b) => a.tsUs - b.tsUs);
    }
    // Keep GPU VideoFrame texture pool compact (<= 5 queued frames per slot)
    // to never exhaust Windows MFT D3D11 surfaces on 8 GB iGPUs.
    while (this.frames.length > 5) {
      const oldest = this.frames.shift();
      oldest?.frame.close();
    }
  }

  private pickBestCachedFrame(targetUs: number): VideoFrame | null {
    const toleranceUs = 16_000;
    while (this.frames.length > 0 && this.frames[0].tsUs <= targetUs + toleranceUs) {
      const next = this.frames.shift()!;
      if (this.currentFrame) {
        this.currentFrame.frame.close();
      }
      this.currentFrame = next;
    }

    if (this.currentFrame) {
      // Only treat currentFrame as valid if it belongs near targetUs (within ~0.6s)
      if (Math.abs(targetUs - this.currentFrame.tsUs) < 600_000) {
        return this.currentFrame.frame;
      }
    }
    if (this.frames.length > 0) {
      return this.frames[0].frame;
    }
    return this.currentFrame?.frame ?? null;
  }

  private async ensureConfigured(
    url: string,
    track: CompactTrackIndex
  ): Promise<boolean> {
    if (typeof VideoDecoder === "undefined") return false;
    const key = `${url}#${track.trackId}#${track.codec}`;
    if (this.decoder && this.decoder.state === "configured" && this.configKey === key) {
      return true;
    }

    this.releaseDecoder();
    this.configKey = key;
    this.activeUrl = url;
    this.activeTrack = track;

    const decoder = new VideoDecoder({
      output: (vf) => {
        if (this.closed) {
          vf.close();
          return;
        }
        this.insertDecodedFrame(vf);
      },
      error: () => {
        this.clearDecodedFrames();
        this.decoder = null;
      },
    });

    try {
      decoder.configure({
        codec: track.codec,
        description: track.description,
        optimizeForLatency: true,
      });
      this.decoder = decoder;
      return true;
    } catch {
      this.unsupportedCodecs.add(track.codec);
      try {
        decoder.close();
      } catch {
        // ignore
      }
      this.decoder = null;
      return false;
    }
  }

  public async getFrameForMp4(
    url: string,
    track: CompactTrackIndex,
    sourceTimeSec: number,
    isPlaying: boolean
  ): Promise<VideoFrame | null> {
    if (this.unsupportedCodecs.has(track.codec)) return null;
    const targetUs = Math.max(0, Math.round(sourceTimeSec * 1_000_000));
    const configured = await this.ensureConfigured(url, track);
    if (!configured || !this.decoder) return null;

    const targetIdx = resolveBestSampleNearTime(track, targetUs);
    if (targetIdx < 0) return null;

    const syncIdx = findPrecedingSyncIndex(track, targetIdx);
    const sameStream = this.activeUrl === url && this.activeTrack === track;
    // Continuous sequential advance stays in pipeline even across IDR keyframes
    // without resetting the hardware/software VideoDecoder!
    const isSequentialForward =
      sameStream &&
      this.fedUpToIdx >= 0 &&
      targetIdx >= this.fedUpToIdx - 12 &&
      targetIdx <= this.fedUpToIdx + (isPlaying ? 24 : 14) &&
      (this.currentSyncIdx === syncIdx || syncIdx <= this.fedUpToIdx + 24);

    if (sameStream && !isPlaying && this.currentFrame) {
      const diff = Math.abs(this.currentFrame.tsUs - targetUs);
      if (diff <= 14_000 && this.fedUpToIdx >= targetIdx) {
        return this.currentFrame.frame;
      }
    }

    if (this.busy) {
      return this.pickBestCachedFrame(targetUs);
    }

    const gen = this.generation;
    // Fast path during smooth continuous playback: if buffered decoded frames already
    // exist ahead of targetUs, return immediately (~0.3ms) and prefetch ahead asynchronously!
    if (isPlaying && isSequentialForward && this.frames.length >= 1) {
      this.currentSyncIdx = syncIdx;
      const picked = this.pickBestCachedFrame(targetUs);
      if (this.fedUpToIdx < targetIdx + 5 && !this.prefetchBusy) {
        void this.prefetchAhead(url, track, gen, targetIdx + 6);
      }
      if (picked) {
        return picked;
      }
    }

    this.busy = true;
    try {
      let feedStart = targetIdx;
      let feedEnd = targetIdx;
      let forceFlush = false;

      if (isSequentialForward) {
        this.currentSyncIdx = syncIdx;
        this.discardBeforeUs = -1;
        if (targetIdx <= this.fedUpToIdx && this.frames.length === 0 && this.currentFrame) {
          if (Math.abs(targetUs - this.currentFrame.tsUs) > 25_000) {
            this.clearDecodedFrames();
            this.decoder.reset();
            this.decoder.configure({
              codec: track.codec,
              description: track.description,
              optimizeForLatency: true,
            });
            this.discardBeforeUs = Math.max(0, targetUs - 40_000);
            feedStart = syncIdx;
            feedEnd = Math.min(track.count - 1, targetIdx + (isPlaying ? 6 : 2));
            forceFlush = !isPlaying;
          } else {
            feedStart = 1;
            feedEnd = 0;
          }
        } else {
          const desiredLead = isPlaying ? 6 : 1;
          if (this.fedUpToIdx < targetIdx + (isPlaying ? 3 : 0)) {
            feedStart = Math.max(syncIdx, this.fedUpToIdx + 1);
            feedEnd = Math.min(track.count - 1, targetIdx + desiredLead);
          } else {
            feedStart = 1;
            feedEnd = 0;
          }
          // Never stall continuous playback calling flush() mid-stream!
          forceFlush = !isPlaying && this.frames.length === 0;
        }
      } else {
        this.clearDecodedFrames();
        if (this.decoder.state === "configured") {
          this.decoder.reset();
        }
        this.decoder.configure({
          codec: track.codec,
          description: track.description,
          optimizeForLatency: true,
        });
        this.currentSyncIdx = syncIdx;
        this.fedUpToIdx = syncIdx - 1;
        // Drop intermediate GOP frames inside output callback before targetUs so
        // D3D11 VideoFrame textures are immediately released even for 60-frame GOPs!
        this.discardBeforeUs = Math.max(0, targetUs - 45_000);
        feedStart = syncIdx;
        const nextSync = findNextSyncIndex(track, targetIdx);
        feedEnd = isPlaying
          ? Math.min(track.count - 1, Math.min(nextSync, targetIdx + 6))
          : Math.min(track.count - 1, targetIdx + 2);
        forceFlush = !isPlaying;
      }

      if (feedStart <= feedEnd) {
        const samples = await fetchTrackSamplesRange(
          url,
          track,
          feedStart,
          feedEnd,
          sharedMp4Cache.sliceCache
        );
        if (gen !== this.generation || !this.decoder || this.decoder.state !== "configured") {
          return this.pickBestCachedFrame(targetUs);
        }
        for (const s of samples) {
          if (this.decoder.state !== "configured") break;
          this.decoder.decode(
            new EncodedVideoChunk({
              type: track.isSync[s.idx] ? "key" : "delta",
              timestamp: track.ctsUs[s.idx],
              duration: track.durationsUs[s.idx],
              data: s.data,
            })
          );
          this.fedUpToIdx = s.idx;
        }
        if (forceFlush) {
          await Promise.race([
            this.decoder.flush(),
            new Promise<void>((r) => setTimeout(r, 450)),
          ]);
        } else if (isPlaying && this.frames.length === 0) {
          // Brief micro-yield to let decoder emit first frame on cold clip start without flush
          await new Promise<void>((r) => setTimeout(r, 12));
        }
      }

      this.discardBeforeUs = -1;
      return this.pickBestCachedFrame(targetUs);
    } catch {
      this.releaseDecoder();
      return null;
    } finally {
      this.busy = false;
    }
  }

  private async prefetchAhead(
    url: string,
    track: CompactTrackIndex,
    gen: number,
    upToIdx: number
  ): Promise<void> {
    if (this.prefetchBusy || this.busy || this.closed) return;
    const feedStart = this.fedUpToIdx + 1;
    const feedEnd = Math.min(track.count - 1, upToIdx);
    if (feedStart > feedEnd) return;

    this.prefetchBusy = true;
    try {
      const samples = await fetchTrackSamplesRange(
        url,
        track,
        feedStart,
        feedEnd,
        sharedMp4Cache.sliceCache
      );
      if (gen !== this.generation || !this.decoder || this.decoder.state !== "configured") {
        return;
      }
      for (const s of samples) {
        if (gen !== this.generation || !this.decoder || this.decoder.state !== "configured") break;
        this.decoder.decode(
          new EncodedVideoChunk({
            type: track.isSync[s.idx] ? "key" : "delta",
            timestamp: track.ctsUs[s.idx],
            duration: track.durationsUs[s.idx],
            data: s.data,
          })
        );
        this.fedUpToIdx = s.idx;
      }
    } catch {
      // background prefetch failed; next synchronous decode recovers cleanly
    } finally {
      this.prefetchBusy = false;
    }
  }

  public async getFfmpegFallbackBitmap(
    assetPath: string,
    sourceTimeSec: number,
    maxW: number
  ): Promise<ImageBitmap | null> {
    const bucketMs = Math.round(Math.max(0, sourceTimeSec) * 30) * 33;
    const key = `${assetPath}@${bucketMs}@${maxW}`;
    if (this.ffmpegFrame && this.ffmpegFrame.key === key) {
      return this.ffmpegFrame.bitmap;
    }

    this.pendingFfmpegReq = { assetPath, timeSec: sourceTimeSec, maxW, key };
    if (this.ffmpegBusy) {
      return this.ffmpegFrame?.bitmap ?? null;
    }

    this.ffmpegBusy = true;
    try {
      while (this.pendingFfmpegReq && !this.closed) {
        const req = this.pendingFfmpegReq;
        this.pendingFfmpegReq = null;
        if (this.ffmpegFrame && this.ffmpegFrame.key === req.key) {
          continue;
        }
        try {
          const bytes = await rustFfmpegPreviewFrame(req.assetPath, req.timeSec, req.maxW);
          if (this.closed) break;
          const bmp = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
          if (this.closed) {
            bmp.close();
            break;
          }
          if (this.ffmpegFrame) {
            this.ffmpegFrame.bitmap.close();
          }
          this.ffmpegFrame = { key: req.key, bitmap: bmp };
        } catch {
          // ignore transient seek error
        }
      }
    } finally {
      this.ffmpegBusy = false;
    }

    return this.ffmpegFrame?.bitmap ?? null;
  }

  public async getHtmlVideoDrawable(
    url: string,
    sourceTimeSec: number,
    isPlaying: boolean,
    playbackRate: number
  ): Promise<HTMLVideoElement | null> {
    if (typeof document === "undefined" || this.htmlFailedUrls.has(url)) {
      return null;
    }
    if (!this.htmlVideo) {
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.crossOrigin = "anonymous";
      v.addEventListener("error", () => {
        if (this.htmlVideoUrl) {
          this.htmlFailedUrls.add(this.htmlVideoUrl);
        }
        this.htmlVideoReady = false;
      });
      this.htmlVideo = v;
    }

    const video = this.htmlVideo;
    if (this.htmlVideoUrl !== url) {
      this.htmlVideoUrl = url;
      this.htmlVideoReady = false;
      this.htmlSeekInFlight = false;
      video.src = url;
      video.load();
      this.htmlLoadPromise = new Promise<boolean>((resolve) => {
        let settled = false;
        const done = (ok: boolean) => {
          if (settled) return;
          settled = true;
          vCleanup();
          this.htmlVideoReady = ok;
          resolve(ok);
        };
        const onReady = () => done(true);
        const onErr = () => done(false);
        const vCleanup = () => {
          video.removeEventListener("loadeddata", onReady);
          video.removeEventListener("canplay", onReady);
          video.removeEventListener("error", onErr);
        };
        if (video.readyState >= 2) {
          done(true);
          return;
        }
        video.addEventListener("loadeddata", onReady, { once: true });
        video.addEventListener("canplay", onReady, { once: true });
        video.addEventListener("error", onErr, { once: true });
        setTimeout(() => done(video.readyState >= 2), 260);
      });
    }

    if (!this.htmlVideoReady && this.htmlLoadPromise) {
      await Promise.race([
        this.htmlLoadPromise,
        new Promise<void>((r) => setTimeout(r, isPlaying ? 40 : 220)),
      ]);
      if (video.readyState >= 2) {
        this.htmlVideoReady = true;
      }
    }

    if (!this.htmlVideoReady || this.htmlFailedUrls.has(url) || video.readyState < 2) {
      return null;
    }

    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Number.POSITIVE_INFINITY;
    const targetSec = Math.min(Math.max(0, sourceTimeSec), Math.max(0, dur - 0.01));

    if (isPlaying && playbackRate > 0) {
      const clampedRate = Math.max(0.1, Math.min(8, playbackRate));
      if (Math.abs(video.playbackRate - clampedRate) > 0.02) {
        video.playbackRate = clampedRate;
      }
      if (!this.htmlSeekInFlight && Math.abs(video.currentTime - targetSec) > 0.28) {
        this.htmlSeekInFlight = true;
        const onSeeked = () => {
          this.htmlSeekInFlight = false;
        };
        video.addEventListener("seeked", onSeeked, { once: true });
        setTimeout(() => {
          this.htmlSeekInFlight = false;
        }, 450);
        try {
          video.currentTime = targetSec;
        } catch {
          this.htmlSeekInFlight = false;
        }
      }
      if (video.paused && !video.ended) {
        void video.play().catch(() => {});
      }
      return video.readyState >= 2 ? video : null;
    }

    // Paused, scrubbing, or reverse shuttle: keep paused and seek cleanly
    if (!video.paused) {
      try {
        video.pause();
      } catch {
        // ignore
      }
    }
    if (Math.abs(video.currentTime - targetSec) > 0.035) {
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          video.removeEventListener("seeked", finish);
          resolve();
        };
        video.addEventListener("seeked", finish, { once: true });
        try {
          video.currentTime = targetSec;
        } catch {
          finish();
          return;
        }
        setTimeout(finish, 180);
      });
    }

    if (video.seeking || video.readyState < 2) {
      return null;
    }
    return video;
  }
}

export class VideoCompositorEngine {
  private slots: [VideoDecoderSlot, VideoDecoderSlot] = [
    new VideoDecoderSlot(),
    new VideoDecoderSlot(),
  ];
  private imageCache = new Map<string, Promise<ImageBitmap | null>>();
  private resolvedBitmaps = new Map<string, ImageBitmap>();
  private draftCtrl = new AdaptiveDraftController();

  private quality: PreviewQualityMode = "proxy";
  private draftSetting: DraftModeSetting = "auto";
  private decodeMode: DecodeModeLabel = "idle";

  private droppedFrames = 0;
  private windowFrames = 0;
  private windowDropped = 0;
  private windowStartMs = performance.now();
  private measuredFps = 0;
  private lastSeekLatencyMs = 0;
  private lastPlayedTimelineSec = -1;
  private rendering = false;
  private queuedRender: {
    canvas: HTMLCanvasElement;
    project: ProjectDocument;
    timelineSec: number;
    isPlaying: boolean;
    missingAssetIds: Set<string>;
    drawSafeArea: boolean;
    shuttleRate: number;
    resolve: (t: CompositorTelemetry) => void;
  } | null = null;

  public setQuality(q: PreviewQualityMode): void {
    if (this.quality !== q) {
      this.quality = q;
      this.slots[0].releaseDecoder();
      this.slots[1].releaseDecoder();
    }
  }

  public setDraftSetting(d: DraftModeSetting): void {
    this.draftSetting = d;
    if (d !== "auto") {
      this.draftCtrl.reset();
    }
  }

  public resetPlaybackStats(): void {
    this.windowFrames = 0;
    this.windowDropped = 0;
    this.windowStartMs = performance.now();
    this.lastPlayedTimelineSec = -1;
  }

  public getTelemetry(targetFps: number): CompositorTelemetry {
    return {
      fps: Math.round(this.measuredFps * 10) / 10,
      targetFps,
      droppedFrames: this.droppedFrames,
      activeDecoders:
        (this.slots[0].isDecoderActive() ? 1 : 0) +
        (this.slots[1].isDecoderActive() ? 1 : 0),
      draftScale: this.draftCtrl.getScale(this.draftSetting),
      quality: this.quality,
      draftSetting: this.draftSetting,
      decodeMode: this.decodeMode,
      seekLatencyMs: Math.round(this.lastSeekLatencyMs * 10) / 10,
      sliceCacheMb:
        Math.round((sharedMp4Cache.sliceCache.getByteUsage() / (1024 * 1024)) * 10) /
        10,
    };
  }

  private getImageAssetBitmap(asset: Asset): Promise<ImageBitmap | null> {
    const cacheKey = `${asset.id}:${asset.path}`;
    const hit = this.imageCache.get(cacheKey);
    if (hit) {
      this.imageCache.delete(cacheKey);
      this.imageCache.set(cacheKey, hit);
      return hit;
    }

    const p = (async () => {
      try {
        const url = await getMediaPreviewUrl(`img_${asset.id}`, asset.path);
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const blob = await resp.blob();
        const bmp = await createImageBitmap(blob);
        this.resolvedBitmaps.set(cacheKey, bmp);
        return bmp;
      } catch {
        return null;
      }
    })();

    this.imageCache.set(cacheKey, p);
    while (this.imageCache.size > 8) {
      const oldestKey = this.imageCache.keys().next().value;
      if (!oldestKey) break;
      this.imageCache.delete(oldestKey);
      const bmp = this.resolvedBitmaps.get(oldestKey);
      if (bmp) {
        bmp.close();
        this.resolvedBitmaps.delete(oldestKey);
      }
    }
    return p;
  }

  private pickAssetUrlInfo(asset: Asset): {
    key: string;
    path: string;
    usingProxy: boolean;
  } {
    if (
      this.quality === "proxy" &&
      asset.proxyPath &&
      asset.proxyStatus === "ready"
    ) {
      return {
        key: `proxy_${asset.id}`,
        path: asset.proxyPath,
        usingProxy: true,
      };
    }
    return {
      key: `orig_${asset.id}`,
      path: asset.path,
      usingProxy: false,
    };
  }

  private async decodeLayerDrawable(
    slot: VideoDecoderSlot,
    layer: ActiveTrackClip,
    renderWidth: number,
    isPlaying: boolean,
    shuttleRate: number
  ): Promise<{
    drawable: CanvasImageSource | null;
    srcW: number;
    srcH: number;
    mode: DecodeModeLabel;
  }> {
    if (layer.asset.type === "image") {
      slot.releaseDecoder();
      const bmp = await this.getImageAssetBitmap(layer.asset);
      return {
        drawable: bmp,
        srcW: bmp?.width || layer.asset.width || 1080,
        srcH: bmp?.height || layer.asset.height || 1920,
        mode: "image",
      };
    }

    const { key, path, usingProxy } = this.pickAssetUrlInfo(layer.asset);
    let url = "";
    try {
      url = await sharedMp4Cache.getMediaUrl(key, path, getMediaPreviewUrl);
    } catch {
      return { drawable: null, srcW: 0, srcH: 0, mode: "idle" };
    }

    const idx = await sharedMp4Cache.getIndex(url);
    if (idx && idx.video && !slot.isCodecUnsupported(idx.video.codec)) {
      slot.pauseHtmlVideo();
      const frame = await slot.getFrameForMp4(
        url,
        idx.video,
        layer.sourceTimeSec,
        isPlaying
      );
      if (frame) {
        return {
          drawable: frame,
          srcW: frame.displayWidth || idx.width || layer.asset.width,
          srcH: frame.displayHeight || idx.height || layer.asset.height,
          mode: usingProxy ? "webcodecs-proxy" : "webcodecs-original",
        };
      }
      // Keep active WebCodecs decoder intact if MP4 video is simply warming up
      return {
        drawable: null,
        srcW: idx.width || layer.asset.width,
        srcH: idx.height || layer.asset.height,
        mode: usingProxy ? "webcodecs-proxy" : "webcodecs-original",
      };
    }

    // Native hardware <video> path for WebM (VP8/VP9/AV1), MOV, or non-indexed MP4
    // so 1080p clips play immediately after import at 30+ fps with no proxy wait.
    slot.releaseWebCodecsOnly();
    const htmlVid = await slot.getHtmlVideoDrawable(
      url,
      layer.sourceTimeSec,
      isPlaying,
      layer.clip.speed * shuttleRate
    );
    if (htmlVid) {
      return {
        drawable: htmlVid,
        srcW: htmlVid.videoWidth || layer.asset.width,
        srcH: htmlVid.videoHeight || layer.asset.height,
        mode: "html-video",
      };
    }

    // Final fallback: FFmpeg single JPEG decode (exotic MKV/AVI codecs or slow unindexed paused seek)
    const bmp = await slot.getFfmpegFallbackBitmap(
      layer.asset.path,
      layer.sourceTimeSec,
      renderWidth
    );
    return {
      drawable: bmp,
      srcW: bmp?.width || layer.asset.width,
      srcH: bmp?.height || layer.asset.height,
      mode: "ffmpeg-fallback",
    };
  }

  public renderFrame(
    canvas: HTMLCanvasElement,
    project: ProjectDocument,
    timelineSec: number,
    isPlaying: boolean,
    missingAssetIds: Set<string>,
    drawSafeArea: boolean,
    shuttleRate = 1
  ): Promise<CompositorTelemetry> {
    if (this.rendering) {
      return new Promise((resolve) => {
        if (this.queuedRender) {
          this.queuedRender.resolve(this.getTelemetry(project.settings.fps));
        }
        this.queuedRender = {
          canvas,
          project,
          timelineSec,
          isPlaying,
          missingAssetIds,
          drawSafeArea,
          shuttleRate,
          resolve,
        };
      });
    }

    this.rendering = true;
    return this.executeRender(
      canvas,
      project,
      timelineSec,
      isPlaying,
      missingAssetIds,
      drawSafeArea,
      shuttleRate
    ).finally(async () => {
      try {
        while (this.queuedRender) {
          const next = this.queuedRender;
          this.queuedRender = null;
          const telem = await this.executeRender(
            next.canvas,
            next.project,
            next.timelineSec,
            next.isPlaying,
            next.missingAssetIds,
            next.drawSafeArea,
            next.shuttleRate
          );
          next.resolve(telem);
        }
      } finally {
        this.rendering = false;
      }
    });
  }

  private async executeRender(
    canvas: HTMLCanvasElement,
    project: ProjectDocument,
    timelineSec: number,
    isPlaying: boolean,
    missingAssetIds: Set<string>,
    drawSafeArea: boolean,
    shuttleRate = 1
  ): Promise<CompositorTelemetry> {
    const startMs = performance.now();
    const scale = this.draftCtrl.getScale(this.draftSetting);
    const cw = Math.max(160, Math.round((project.settings.width * scale) / 2) * 2);
    const ch = Math.max(160, Math.round((project.settings.height * scale) / 2) * 2);

    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const layers = resolveActiveVideoLayers(project, timelineSec).filter(
      (l) => !missingAssetIds.has(l.asset.id)
    );
    const textLayers = resolveActiveTextLayers(project, timelineSec);
    const activeCaptions = findActiveCaptions(project.captions ?? [], timelineSec);

    if (layers.length === 0) {
      this.slots[0].releaseDecoder();
      this.slots[1].releaseDecoder();
      this.decodeMode = "idle";
    } else if (layers.length === 1) {
      this.slots[1].releaseDecoder();
    }

    const resolved = await Promise.all(
      layers.slice(0, 2).map((layer, i) =>
        this.decodeLayerDrawable(this.slots[i], layer, cw, isPlaying, shuttleRate)
      )
    );

    const ctx = canvas.getContext("2d", { alpha: false });
    if (ctx) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, cw, ch);

      const videoTrackOrder = new Map<string, number>([
        ["v1", 0],
        ["v2", 1],
      ]);
      const ops: Array<{
        order: number;
        run: () => void;
      }> = [];

      for (let i = 0; i < layers.length && i < 2; i++) {
        const res = resolved[i];
        const layer = layers[i];
        if (!res.drawable || res.srcW <= 0 || res.srcH <= 0) continue;
        this.decodeMode = res.mode;
        ops.push({
          order: videoTrackOrder.get(layer.track.id) ?? i,
          run: () => {
            const tr = evaluateAnimatedTransform(layer.clip, timelineSec);
            const cropL = Math.max(0, Math.min(0.45, tr.cropLeft ?? 0));
            const cropR = Math.max(0, Math.min(0.45, tr.cropRight ?? 0));
            const cropT = Math.max(0, Math.min(0.45, tr.cropTop ?? 0));
            const cropB = Math.max(0, Math.min(0.45, tr.cropBottom ?? 0));

            const sx = cropL * res.srcW;
            const sy = cropT * res.srcH;
            const sw = Math.max(2, res.srcW * (1 - cropL - cropR));
            const sh = Math.max(2, res.srcH * (1 - cropT - cropB));

            const fit = computeAspectFitRect(sw, sh, cw, ch);
            const fade = computeClipFadeFactor(layer.clip, timelineSec);

            // Transition math (entrance over transitionIn.duration)
            let transAlpha = 1;
            let transDx = 0;
            let transScale = 1;
            const trans = layer.clip.transitionIn;
            if (trans && trans.type !== "none" && trans.duration > 0.01) {
              const elapsed = Math.max(0, timelineSec - layer.clip.start);
              if (elapsed < trans.duration) {
                const u = elapsed / trans.duration;
                switch (trans.type) {
                  case "cross-dissolve":
                    transAlpha = u;
                    break;
                  case "fade-black":
                    transAlpha = u;
                    break;
                  case "slide-left":
                    transDx = (1 - u) * cw;
                    break;
                  case "slide-right":
                    transDx = -(1 - u) * cw;
                    break;
                  case "zoom-in":
                    transAlpha = u;
                    transScale = 1.25 - 0.25 * u;
                    break;
                }
              }
            }

            const cx = cw / 2 + (tr.x / project.settings.width) * cw + transDx;
            const cy = ch / 2 + (tr.y / project.settings.height) * ch;
            const color = effectiveColorSettings(layer.clip);

            ctx.save();
            ctx.globalAlpha = Math.max(0, Math.min(1, tr.opacity * fade * transAlpha));
            ctx.translate(cx, cy);
            ctx.rotate((tr.rotation * Math.PI) / 180);
            ctx.scale(
              tr.scaleX * transScale * (tr.flipH ? -1 : 1),
              tr.scaleY * transScale * (tr.flipV ? -1 : 1)
            );

            const hasFilter =
              Math.abs(color.brightness) > 0.005 ||
              Math.abs(color.contrast - 1) > 0.005 ||
              Math.abs(color.saturation - 1) > 0.005;
            if (hasFilter) {
              const bPct = Math.max(0.2, Math.min(2.0, 1 + color.brightness));
              ctx.filter = `brightness(${bPct}) contrast(${color.contrast}) saturate(${color.saturation})`;
            }

            ctx.drawImage(
              res.drawable!,
              sx,
              sy,
              sw,
              sh,
              -fit.w / 2,
              -fit.h / 2,
              fit.w,
              fit.h
            );
            ctx.filter = "none";

            if (Math.abs(color.temperature) > 0.01) {
              ctx.fillStyle =
                color.temperature > 0
                  ? `rgba(255, 145, 45, ${Math.min(0.28, color.temperature * 0.22)})`
                  : `rgba(45, 145, 255, ${Math.min(0.28, Math.abs(color.temperature) * 0.22)})`;
              ctx.fillRect(-fit.w / 2, -fit.h / 2, fit.w, fit.h);
            }

            if (color.vignette > 0.01) {
              const radius = Math.hypot(fit.w / 2, fit.h / 2);
              const grad = ctx.createRadialGradient(0, 0, radius * 0.35, 0, 0, radius);
              grad.addColorStop(0, "rgba(0,0,0,0)");
              grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, color.vignette * 0.85)})`);
              ctx.fillStyle = grad;
              ctx.fillRect(-fit.w / 2, -fit.h / 2, fit.w, fit.h);
            }
            ctx.restore();
          },
        });
      }

      for (const tl of textLayers) {
        ops.push({
          order: (videoTrackOrder.get(tl.track.id) ?? 1) + 0.5,
          run: () => {
            drawTextOverlayClip(
              ctx,
              cw,
              ch,
              project.settings.width,
              project.settings.height,
              tl.clip,
              timelineSec
            );
          },
        });
      }

      ops.sort((a, b) => a.order - b.order);
      for (const op of ops) {
        op.run();
      }

      if (activeCaptions.length > 0) {
        const style = project.captionStyle ?? defaultCaptionStyle();
        for (const cue of activeCaptions) {
          drawCaptionCueOverlay(ctx, cw, ch, project.settings.width, cue, style);
        }
      }

      if (drawSafeArea && project.settings.preset === "9:16") {
        this.drawReelsSafeArea(ctx, cw, ch);
      }
    }

    const elapsedMs = performance.now() - startMs;
    if (!isPlaying) {
      this.lastSeekLatencyMs = elapsedMs;
      this.lastPlayedTimelineSec = -1;
    } else {
      this.windowFrames++;
      if (this.lastPlayedTimelineSec >= 0 && this.windowFrames > 2) {
        const dt = timelineSec - this.lastPlayedTimelineSec;
        const frameDur = 1 / Math.max(1, project.settings.fps);
        if (dt > frameDur * 1.85) {
          const missed = Math.max(0, Math.floor(dt / frameDur) - 1);
          this.droppedFrames += missed;
          this.windowDropped += missed;
        }
      }
      this.lastPlayedTimelineSec = timelineSec;

      const winDtMs = performance.now() - this.windowStartMs;
      if (winDtMs >= 600) {
        this.measuredFps = (this.windowFrames * 1000) / winDtMs;
        this.draftCtrl.recordWindow(
          this.draftSetting,
          this.measuredFps,
          project.settings.fps,
          this.windowDropped
        );
        this.windowFrames = 0;
        this.windowDropped = 0;
        this.windowStartMs = performance.now();
      }
    }

    return this.getTelemetry(project.settings.fps);
  }

  private drawReelsSafeArea(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number
  ): void {
    // 9:16 Reels / YouTube Shorts safe zone: top 14%, bottom 20%, right 14%, left 5%
    const left = cw * 0.05;
    const right = cw * 0.86;
    const top = ch * 0.14;
    const bottom = ch * 0.80;

    ctx.save();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
    ctx.lineWidth = Math.max(1, Math.round(cw / 360));
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(left, top, right - left, bottom - top);

    // Subtle shaded unsafe edge zones
    ctx.fillStyle = "rgba(15, 23, 42, 0.25)";
    ctx.fillRect(0, 0, cw, top);
    ctx.fillRect(0, bottom, cw, ch - bottom);
    ctx.fillRect(right, top, cw - right, bottom - top);
    ctx.restore();
  }

  public dispose(): void {
    this.slots[0].releaseAll();
    this.slots[1].releaseAll();
    for (const bmp of this.resolvedBitmaps.values()) {
      bmp.close();
    }
    this.resolvedBitmaps.clear();
    this.imageCache.clear();
  }
}
