import { evaluateAnimatedVolume } from "../model/keyframes";
import {
  Asset,
  Clip,
  getClipTimelineDuration,
  getProjectDuration,
  ProjectDocument,
} from "../model/project";
import {
  getMediaPreviewUrl,
  prepareSpeedReverseAudio,
} from "../services/tauriBridge";
import {
  CompactTrackIndex,
  fetchTrackSamplesRange,
  findSampleIndexByTime,
  sharedMp4Cache,
} from "./mp4Index";
import {
  computeTrackDuckingMultiplier,
  PreviewQualityMode,
} from "./timelinePlayback";
import { computeClipFadeFactor } from "./textRenderer";

interface ScheduledAudioNode {
  trackId: string;
  clipId: string;
  source: AudioBufferSourceNode;
  clipGain: GainNode;
}

interface ClipAudioCursor {
  clipKey: string;
  nextTimelineSec: number;
}

interface StreamAudioEntry {
  url: string;
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  clipGain: GainNode;
  connectedTrackId: string | null;
}

interface ActiveStreamPlay {
  clipKey: string;
  trackId: string;
  clip: Clip;
  entry: StreamAudioEntry;
  endTimelineSec: number;
}

function getPlayableUrlKey(asset: Asset, quality: PreviewQualityMode): {
  key: string;
  path: string;
} {
  // Even if video preview is set to "original" on a WebM/MKV file, if an MP4 proxy
  // exists for that video, streaming AAC from the proxy uses <2 MB RAM vs full decodeAudioData.
  if (quality === "proxy" && asset.proxyPath && asset.proxyStatus === "ready") {
    return { key: `proxy_${asset.id}`, path: asset.proxyPath };
  }
  const ext = asset.path.split(".").pop()?.toLowerCase() ?? "";
  if (
    asset.type === "video" &&
    ext !== "mp4" &&
    ext !== "mov" &&
    ext !== "m4v" &&
    asset.proxyPath &&
    asset.proxyStatus === "ready"
  ) {
    return { key: `proxy_${asset.id}`, path: asset.proxyPath };
  }
  return { key: `orig_${asset.id}`, path: asset.path };
}

function extractAudioDataToPlanarF32(ad: AudioData): {
  sampleRate: number;
  channels: Float32Array[];
} {
  const nCh = ad.numberOfChannels;
  const nFrames = ad.numberOfFrames;
  const channels: Float32Array[] = [];

  try {
    for (let ch = 0; ch < nCh; ch++) {
      const buf = new Float32Array(nFrames);
      ad.copyTo(buf, { planeIndex: ch, format: "f32-planar" });
      channels.push(buf);
    }
    return { sampleRate: ad.sampleRate, channels };
  } catch {
    // Fallback if driver only supports native interleaved/planar format without conversion
    const fmt = ad.format ?? "f32";
    if (fmt === "f32-planar") {
      for (let ch = 0; ch < nCh; ch++) {
        const buf = new Float32Array(nFrames);
        ad.copyTo(buf, { planeIndex: ch });
        channels.push(buf);
      }
    } else if (fmt === "f32") {
      const inter = new Float32Array(nFrames * nCh);
      ad.copyTo(inter, { planeIndex: 0 });
      for (let ch = 0; ch < nCh; ch++) {
        const buf = new Float32Array(nFrames);
        for (let i = 0; i < nFrames; i++) buf[i] = inter[i * nCh + ch];
        channels.push(buf);
      }
    } else if (fmt === "s16-planar") {
      for (let ch = 0; ch < nCh; ch++) {
        const s = new Int16Array(nFrames);
        ad.copyTo(s, { planeIndex: ch });
        const buf = new Float32Array(nFrames);
        for (let i = 0; i < nFrames; i++) buf[i] = s[i] / 32768;
        channels.push(buf);
      }
    } else {
      const s = new Int16Array(nFrames * nCh);
      ad.copyTo(s, { planeIndex: 0 });
      for (let ch = 0; ch < nCh; ch++) {
        const buf = new Float32Array(nFrames);
        for (let i = 0; i < nFrames; i++) buf[i] = s[(i * nCh + ch)] / 32768;
        channels.push(buf);
      }
    }
    return { sampleRate: ad.sampleRate, channels };
  }
}

export async function decodeAacSampleSlice(
  url: string,
  track: CompactTrackIndex,
  srcStartSec: number,
  srcEndSec: number
): Promise<{ buffer: AudioBuffer | null; actualEndSrcSec: number }> {
  if (typeof AudioDecoder === "undefined" || track.count === 0) {
    return { buffer: null, actualEndSrcSec: srcEndSec };
  }

  const startIdx = findSampleIndexByTime(track, srcStartSec * 1_000_000);
  const endIdx = findSampleIndexByTime(track, srcEndSec * 1_000_000);
  const primeIdx = Math.max(0, startIdx - 1);
  const clampedEnd = Math.min(track.count - 1, Math.max(primeIdx, endIdx));
  if (clampedEnd < primeIdx) {
    return { buffer: null, actualEndSrcSec: srcEndSec };
  }

  const packets = await fetchTrackSamplesRange(
    url,
    track,
    primeIdx,
    clampedEnd,
    sharedMp4Cache.sliceCache
  );
  if (packets.length === 0) {
    return { buffer: null, actualEndSrcSec: srcEndSec };
  }

  const decoded: Array<{
    startSec: number;
    durSec: number;
    sampleRate: number;
    channels: Float32Array[];
  }> = [];

  let decoderErr: Error | null = null;
  const decoder = new AudioDecoder({
    output: (ad) => {
      try {
        const { sampleRate, channels } = extractAudioDataToPlanarF32(ad);
        const startSec = ad.timestamp / 1_000_000;
        const durSec = ad.numberOfFrames / sampleRate;
        decoded.push({ startSec, durSec, sampleRate, channels });
      } finally {
        ad.close();
      }
    },
    error: (err) => {
      decoderErr = err;
    },
  });

  try {
    decoder.configure({
      codec: track.codec,
      sampleRate: track.sampleRate ?? 48000,
      numberOfChannels: track.channelCount ?? 2,
      description: track.description,
    });

    for (const pkt of packets) {
      if (decoderErr) break;
      decoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: track.ctsUs[pkt.idx],
          duration: track.durationsUs[pkt.idx],
          data: pkt.data,
        })
      );
    }
    await decoder.flush();
  } catch {
    return { buffer: null, actualEndSrcSec: srcEndSec };
  } finally {
    try {
      decoder.close();
    } catch {
      // ignore close failures
    }
  }

  if (decoderErr || decoded.length === 0) {
    return { buffer: null, actualEndSrcSec: srcEndSec };
  }

  // Keep decoded frames overlapping [srcStartSec, srcEndSec]
  const sampleRate = decoded[0].sampleRate;
  const nCh = decoded[0].channels.length;
  const segments: Array<{ channels: Float32Array[]; offset: number; len: number }> = [];
  let totalFrames = 0;
  let actualEndSrcSec = srcStartSec;

  for (const seg of decoded) {
    const segEnd = seg.startSec + seg.durSec;
    if (segEnd <= srcStartSec - 0.0005 || seg.startSec >= srcEndSec + 0.0005) {
      continue;
    }
    const segFrames = seg.channels[0].length;
    const trimFront = Math.max(0, Math.floor((srcStartSec - seg.startSec) * sampleRate));
    const trimEnd = Math.min(segFrames, Math.ceil((srcEndSec - seg.startSec) * sampleRate));
    const len = trimEnd - trimFront;
    if (len > 0) {
      segments.push({ channels: seg.channels, offset: trimFront, len });
      totalFrames += len;
      const chunkActualEnd = seg.startSec + (trimFront + len) / sampleRate;
      if (chunkActualEnd > actualEndSrcSec) {
        actualEndSrcSec = chunkActualEnd;
      }
    }
  }

  if (totalFrames <= 0) {
    return { buffer: null, actualEndSrcSec: srcEndSec };
  }

  const audioBuffer = new AudioBuffer({
    length: totalFrames,
    numberOfChannels: nCh,
    sampleRate,
  });

  for (let ch = 0; ch < nCh; ch++) {
    const dst = audioBuffer.getChannelData(ch);
    let cursor = 0;
    for (const seg of segments) {
      dst.set(seg.channels[ch].subarray(seg.offset, seg.offset + seg.len), cursor);
      cursor += seg.len;
    }
  }

  return { buffer: audioBuffer, actualEndSrcSec };
}

/**
 * Web Audio master clock + streaming WebCodecs AudioDecoder engine.
 * - Uses AudioContext.currentTime as master clock during forward playback.
 * - Streams AAC slices on demand via Mp4MediaIndex (~1s lookahead) for low RAM.
 * - Falls back to bounded AudioBuffer LRU for audio-only assets (.mp3/.wav/.ogg/.flac).
 */
export class AudioPlaybackEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf = new Float32Array(256);
  private trackGains = new Map<string, GainNode>();
  private activeNodes = new Set<ScheduledAudioNode>();
  private audioBufferCache = new Map<string, Promise<AudioBuffer | null>>();
  private streamPool = new Map<string, StreamAudioEntry>();
  private activeStreams = new Map<string, ActiveStreamPlay>();

  private playing = false;
  private playbackRate = 1;
  private anchorTimelineSec = 0;
  private anchorAudioCtxTime = 0;
  private anchorPerfMs = 0;
  private masterVolume = 1;
  private quality: PreviewQualityMode = "proxy";
  private project: ProjectDocument | null = null;

  private scheduleTimer: number | null = null;
  private clipCursors = new Map<string, ClipAudioCursor>();
  private schedulingBusy = false;
  private playGeneration = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const ctx = new AudioContext();
      const masterGain = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      masterGain.gain.value = this.masterVolume;
      masterGain.connect(limiter);
      limiter.connect(analyser);
      analyser.connect(ctx.destination);
      this.ctx = ctx;
      this.masterGain = masterGain;
      this.limiter = limiter;
      this.analyser = analyser;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private getOrCreateTrackGain(trackId: string): GainNode {
    const ctx = this.ensureContext();
    let node = this.trackGains.get(trackId);
    if (!node) {
      node = ctx.createGain();
      node.connect(this.masterGain!);
      this.trackGains.set(trackId, node);
    }
    return node;
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public getPlaybackRate(): number {
    return this.playbackRate;
  }

  public getMasterTimelineTime(): number {
    if (!this.playing) return this.anchorTimelineSec;
    if (this.playbackRate > 0 && this.ctx && this.ctx.state === "running") {
      const dt = Math.max(0, this.ctx.currentTime - this.anchorAudioCtxTime);
      return this.anchorTimelineSec + dt * this.playbackRate;
    }
    const dtWall = (performance.now() - this.anchorPerfMs) / 1000;
    return Math.max(0, this.anchorTimelineSec + dtWall * this.playbackRate);
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(2, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.masterVolume, this.ctx.currentTime);
    }
  }

  public updateMix(project: ProjectDocument, masterVolume: number, quality?: PreviewQualityMode): void {
    this.project = project;
    if (quality) this.quality = quality;
    this.setMasterVolume(masterVolume);

    const ctx = this.ctx;
    if (!ctx) return;

    if (this.limiter) {
      const limOn = project.audioMix?.limiterEnabled ?? true;
      this.limiter.threshold.setValueAtTime(limOn ? -1.5 : 0, ctx.currentTime);
      this.limiter.ratio.setValueAtTime(limOn ? 20 : 1, ctx.currentTime);
    }

    const nowT = this.getMasterTimelineTime();
    for (const track of project.tracks) {
      const tg = this.trackGains.get(track.id);
      if (tg) {
        const base = track.muted ? 0 : (track.volume ?? 1);
        const duck = computeTrackDuckingMultiplier(project, track.id, nowT);
        tg.gain.setTargetAtTime(base * duck, ctx.currentTime, 0.06);
      }
      for (const n of this.activeNodes) {
        if (n.trackId === track.id) {
          const clip = track.clips.find((c) => c.id === n.clipId);
          if (clip && (clip.fadeIn ?? 0) === 0 && (clip.fadeOut ?? 0) === 0) {
            n.clipGain.gain.setValueAtTime(Math.max(0, clip.volume), ctx.currentTime);
          }
        }
      }
    }
  }

  public getMeterLevel(): number {
    if (!this.playing || !this.analyser || this.playbackRate <= 0) return 0;
    this.analyser.getFloatTimeDomainData(this.analyserBuf);
    let peak = 0;
    for (let i = 0; i < this.analyserBuf.length; i++) {
      const a = Math.abs(this.analyserBuf[i]);
      if (a > peak) peak = a;
    }
    return Math.min(1, peak * 1.15);
  }

  public stopAllNodes(): void {
    for (const n of this.activeNodes) {
      try {
        n.source.stop();
        n.source.disconnect();
        n.clipGain.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeNodes.clear();
    for (const st of this.activeStreams.values()) {
      try {
        st.entry.el.pause();
      } catch {
        // ignore pause errors
      }
    }
    this.activeStreams.clear();
    this.clipCursors.clear();
  }

  public start(
    project: ProjectDocument,
    timelineSec: number,
    shuttleRate: number,
    quality: PreviewQualityMode,
    masterVolume: number
  ): void {
    this.playGeneration++;
    this.stopAllNodes();
    if (this.scheduleTimer !== null) {
      window.clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }

    const ctx = this.ensureContext();
    this.project = project;
    this.quality = quality;
    this.setMasterVolume(masterVolume);
    this.playbackRate = shuttleRate === 0 ? 1 : shuttleRate;
    this.anchorTimelineSec = Math.max(0, timelineSec);
    this.anchorAudioCtxTime = ctx.currentTime;
    this.anchorPerfMs = performance.now();
    this.playing = true;
    this.updateMix(project, masterVolume, quality);

    if (this.playbackRate > 0) {
      void this.scheduleLookahead(this.playGeneration);
      this.scheduleTimer = window.setInterval(() => {
        if (this.playing) {
          void this.scheduleLookahead(this.playGeneration);
        }
      }, 220);
    }
  }

  public pause(): number {
    const pausedAt = this.getMasterTimelineTime();
    this.playGeneration++;
    this.playing = false;
    if (this.scheduleTimer !== null) {
      window.clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    this.stopAllNodes();
    this.anchorTimelineSec = pausedAt;
    return pausedAt;
  }

  public seek(timelineSec: number): void {
    const clamped = Math.max(0, timelineSec);
    if (this.playing && this.project) {
      this.start(
        this.project,
        clamped,
        this.playbackRate,
        this.quality,
        this.masterVolume
      );
      return;
    }
    this.stopAllNodes();
    this.anchorTimelineSec = clamped;
  }

  private getFullDecodedAudioBuffer(url: string): Promise<AudioBuffer | null> {
    const hit = this.audioBufferCache.get(url);
    if (hit) {
      this.audioBufferCache.delete(url);
      this.audioBufferCache.set(url, hit);
      return hit;
    }
    const p = (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const arr = await resp.arrayBuffer();
        const ctx = this.ensureContext();
        return await ctx.decodeAudioData(arr);
      } catch {
        return null;
      }
    })();
    this.audioBufferCache.set(url, p);
    while (this.audioBufferCache.size > 6) {
      const oldest = this.audioBufferCache.keys().next().value;
      if (!oldest) break;
      this.audioBufferCache.delete(oldest);
    }
    return p;
  }

  private async scheduleLookahead(gen: number): Promise<void> {
    if (this.schedulingBusy || !this.playing || !this.project || this.playbackRate <= 0) {
      return;
    }
    if (gen !== this.playGeneration) return;
    this.schedulingBusy = true;

    try {
      const project = this.project;
      const nowT = this.getMasterTimelineTime();
      const projDur = getProjectDuration(project);
      if (nowT >= projDur && projDur > 0) return;

      // Maintain active streaming audio elements (fades, volume, clip end boundary)
      const ctxNow = this.ensureContext().currentTime;
      for (const [k, st] of this.activeStreams.entries()) {
        if (nowT >= st.endTimelineSec || nowT < st.clip.start - 0.1) {
          try {
            st.entry.el.pause();
          } catch {
            // ignore
          }
          this.activeStreams.delete(k);
        } else {
          const g = Math.max(0, evaluateAnimatedVolume(st.clip, nowT)) * computeClipFadeFactor(st.clip, nowT);
          st.entry.clipGain.gain.setTargetAtTime(g, ctxNow, 0.03);
        }
      }

      const horizonT = nowT + 1.15 * Math.max(1, this.playbackRate);
      const assetsById = new Map(project.assets.map((a) => [a.id, a]));

      for (const track of project.tracks) {
        if (track.muted) continue;
        const trackGain = this.getOrCreateTrackGain(track.id);
        const duck = computeTrackDuckingMultiplier(project, track.id, nowT);
        trackGain.gain.setTargetAtTime(
          (track.volume ?? 1) * duck,
          this.ensureContext().currentTime,
          0.07
        );

        for (const clip of track.clips) {
          if (clip.clipType === "text" || clip.audioPitchMode === "mute") continue;
          const asset = assetsById.get(clip.assetId);
          if (!asset || (!asset.hasAudio && asset.type !== "audio")) continue;
          const clipEnd = clip.start + getClipTimelineDuration(clip);
          if (clipEnd <= nowT || clip.start >= horizonT) continue;

          const clipKey = `${track.id}:${clip.id}`;
          let cursor = this.clipCursors.get(clipKey);
          if (!cursor || cursor.nextTimelineSec < nowT - 0.5) {
            cursor = { clipKey, nextTimelineSec: Math.max(clip.start, nowT) };
            this.clipCursors.set(clipKey, cursor);
          }

          const winStartT = Math.max(clip.start, cursor.nextTimelineSec);
          const winEndT = Math.min(clipEnd, horizonT);
          if (winEndT <= winStartT + 0.01) continue;

          // Pitch-preserved speed change, denoise, or reverse audio uses cached FFmpeg processed WAV
          const needsFxWav =
            Boolean(clip.reversed) ||
            Math.abs(clip.speed - 1) > 0.01 ||
            Boolean(clip.denoise);
          if (needsFxWav) {
            if (cursor.nextTimelineSec > winStartT + 0.01) continue;
            try {
              const fxPath = await prepareSpeedReverseAudio(
                asset.path,
                asset.hash,
                clip.in,
                clip.out,
                clip.speed,
                Boolean(clip.reversed),
                Boolean(clip.denoise)
              );
              if (gen !== this.playGeneration || !this.playing) return;
              const fxUrl = await sharedMp4Cache.getMediaUrl(
                `fx_${clip.id}_${clip.speed}_${clip.reversed ? 1 : 0}_${clip.denoise ? 1 : 0}`,
                fxPath,
                getMediaPreviewUrl
              );
              const fullBuf = await this.getFullDecodedAudioBuffer(fxUrl);
              if (gen !== this.playGeneration || !this.playing) return;
              if (fullBuf) {
                const bufOffset = Math.max(0, winStartT - clip.start);
                const remDur = Math.min(clipEnd - winStartT, fullBuf.duration - bufOffset);
                if (remDur > 0.01) {
                  this.enqueueFullClipBufferNode(
                    track.id,
                    clip,
                    fullBuf,
                    winStartT,
                    bufOffset,
                    remDur,
                    trackGain,
                    1 // Speed is already pre-applied with preserved pitch inside WAV!
                  );
                }
              }
            } catch {
              // ignore transient fx error
            }
            cursor.nextTimelineSec = clipEnd;
            continue;
          }

          const sliceEndT = Math.min(winEndT, winStartT + 0.65 * Math.max(1, this.playbackRate));
          const { key, path } = getPlayableUrlKey(asset, this.quality);
          let url: string;
          try {
            url = await sharedMp4Cache.getMediaUrl(key, path, getMediaPreviewUrl);
          } catch {
            continue;
          }
          if (gen !== this.playGeneration || !this.playing) return;

          const mp4Idx = await sharedMp4Cache.getIndex(url);
          if (gen !== this.playGeneration || !this.playing) return;

          if (mp4Idx && mp4Idx.audio) {
            const src0 = clip.in + (winStartT - clip.start) * clip.speed;
            const src1 = Math.min(clip.out, clip.in + (sliceEndT - clip.start) * clip.speed);
            if (src1 <= src0 + 0.005) {
              cursor.nextTimelineSec = sliceEndT;
              continue;
            }
            const { buffer, actualEndSrcSec } = await decodeAacSampleSlice(
              url,
              mp4Idx.audio,
              src0,
              src1
            );
            if (gen !== this.playGeneration || !this.playing) return;
            if (buffer && buffer.duration > 0.002) {
              this.enqueueBufferNode(track.id, clip, buffer, winStartT, trackGain);
              const coveredT = clip.start + (actualEndSrcSec - clip.in) / clip.speed;
              cursor.nextTimelineSec = Math.max(sliceEndT, Math.min(clipEnd, coveredT));
            } else {
              cursor.nextTimelineSec = sliceEndT;
            }
          } else if (asset.type === "video") {
            // Non-MP4 video (e.g. WebM Opus/Vorbis before or without proxy):
            // stream via HTMLAudioElement + MediaElementAudioSourceNode in ~2 MB RAM (<50ms start)
            // instead of fetching all 130+ MB into AudioContext.decodeAudioData!
            const srcOffset = Math.max(0, clip.in + (winStartT - clip.start) * clip.speed);
            if (!this.activeStreams.has(clipKey)) {
              const entry = this.getOrCreateStreamEntry(clipKey, url, track.id, trackGain);
              if (entry) {
                const effRate = Math.max(0.25, Math.min(4, clip.speed * this.playbackRate));
                entry.el.playbackRate = effRate;
                (entry.el as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
                const vol = Math.max(0, evaluateAnimatedVolume(clip, winStartT)) * computeClipFadeFactor(clip, winStartT);
                entry.clipGain.gain.setValueAtTime(vol, this.ensureContext().currentTime);
                if (Math.abs(entry.el.currentTime - srcOffset) > 0.18) {
                  try {
                    entry.el.currentTime = srcOffset;
                  } catch {
                    // ignore seek while loading
                  }
                }
                void entry.el.play().catch(() => {});
                this.activeStreams.set(clipKey, {
                  clipKey,
                  trackId: track.id,
                  clip,
                  entry,
                  endTimelineSec: clipEnd,
                });
              }
            }
            cursor.nextTimelineSec = clipEnd;
          } else {
            // Audio-only file (.mp3, .wav, .ogg, .flac): schedule bounded AudioBuffer once
            if (cursor.nextTimelineSec > winStartT + 0.01) continue;
            const fullBuf = await this.getFullDecodedAudioBuffer(url);
            if (gen !== this.playGeneration || !this.playing) return;
            if (fullBuf) {
              const srcOffset = Math.max(0, clip.in + (winStartT - clip.start) * clip.speed);
              const maxSrcDur = Math.min(clip.out - srcOffset, fullBuf.duration - srcOffset);
              if (maxSrcDur > 0.01) {
                this.enqueueFullClipBufferNode(
                  track.id,
                  clip,
                  fullBuf,
                  winStartT,
                  srcOffset,
                  maxSrcDur,
                  trackGain
                );
              }
            }
            cursor.nextTimelineSec = clipEnd;
          }
        }
      }
    } finally {
      this.schedulingBusy = false;
    }
  }

  private scheduleClipEnvelope(
    clipGain: GainNode,
    clip: Clip,
    sliceStartTimeline: number,
    sliceEndTimeline: number,
    startWhenCtx: number
  ): void {
    const rate = Math.max(0.1, this.playbackRate);
    const volAt = (t: number) =>
      Math.max(0, evaluateAnimatedVolume(clip, t)) * computeClipFadeFactor(clip, t);
    const clipEnd = clip.start + getClipTimelineDuration(clip);
    const vStart = volAt(sliceStartTimeline);
    const vEnd = volAt(sliceEndTimeline);
    const wallDur = Math.max(0.005, (sliceEndTimeline - sliceStartTimeline) / rate);

    clipGain.gain.setValueAtTime(vStart, startWhenCtx);

    const hasVolKeys = (clip.keyframes ?? []).some((k) => k.prop === "volume");
    if (hasVolKeys) {
      const steps = Math.max(2, Math.min(24, Math.ceil((sliceEndTimeline - sliceStartTimeline) / 0.1)));
      for (let i = 1; i <= steps; i++) {
        const u = i / steps;
        const t = sliceStartTimeline + (sliceEndTimeline - sliceStartTimeline) * u;
        clipGain.gain.linearRampToValueAtTime(volAt(t), startWhenCtx + wallDur * u);
      }
      return;
    }

    const fadeInEnd = clip.start + Math.max(0, clip.fadeIn ?? 0);
    if (fadeInEnd > sliceStartTimeline && fadeInEnd < sliceEndTimeline) {
      const tWall = startWhenCtx + (fadeInEnd - sliceStartTimeline) / rate;
      clipGain.gain.linearRampToValueAtTime(volAt(fadeInEnd), tWall);
    }

    const fadeOutStart = clipEnd - Math.max(0, clip.fadeOut ?? 0);
    if (fadeOutStart > sliceStartTimeline && fadeOutStart < sliceEndTimeline) {
      const tWall = startWhenCtx + (fadeOutStart - sliceStartTimeline) / rate;
      clipGain.gain.setValueAtTime(volAt(fadeOutStart), tWall);
    }

    clipGain.gain.linearRampToValueAtTime(vEnd, startWhenCtx + wallDur);
  }

  private enqueueBufferNode(
    trackId: string,
    clip: Clip,
    buffer: AudioBuffer,
    timelineStartSec: number,
    trackGain: GainNode
  ): void {
    const ctx = this.ensureContext();
    const rate = clip.speed * this.playbackRate;
    const rawWhen =
      this.anchorAudioCtxTime + (timelineStartSec - this.anchorTimelineSec) / this.playbackRate;
    let offsetSec = 0;
    let startWhen = rawWhen;
    let effectiveStartTimeline = timelineStartSec;
    if (rawWhen < ctx.currentTime) {
      const lateWall = ctx.currentTime - rawWhen;
      offsetSec = lateWall * rate;
      startWhen = ctx.currentTime;
      effectiveStartTimeline += lateWall * this.playbackRate;
    }
    if (offsetSec >= buffer.duration - 0.002) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = Math.max(0.1, Math.min(8, rate));

    const clipGain = ctx.createGain();
    const sliceTimelineDur = (buffer.duration - offsetSec) / Math.max(0.1, clip.speed);
    this.scheduleClipEnvelope(
      clipGain,
      clip,
      effectiveStartTimeline,
      effectiveStartTimeline + sliceTimelineDur,
      startWhen
    );
    source.connect(clipGain);
    clipGain.connect(trackGain);

    const entry: ScheduledAudioNode = {
      trackId,
      clipId: clip.id,
      source,
      clipGain,
    };
    this.activeNodes.add(entry);
    source.onended = () => {
      this.activeNodes.delete(entry);
      try {
        source.disconnect();
        clipGain.disconnect();
      } catch {
        // ignore
      }
    };
    source.start(startWhen, offsetSec);
  }

  private enqueueFullClipBufferNode(
    trackId: string,
    clip: Clip,
    buffer: AudioBuffer,
    timelineStartSec: number,
    srcOffsetSec: number,
    srcDurSec: number,
    trackGain: GainNode,
    clipRateScale = clip.speed
  ): void {
    const ctx = this.ensureContext();
    const rate = clipRateScale * this.playbackRate;
    const rawWhen =
      this.anchorAudioCtxTime + (timelineStartSec - this.anchorTimelineSec) / this.playbackRate;
    let offset = srcOffsetSec;
    let dur = srcDurSec;
    let startWhen = rawWhen;
    let effectiveStartTimeline = timelineStartSec;
    if (rawWhen < ctx.currentTime) {
      const deltaSrc = (ctx.currentTime - rawWhen) * rate;
      offset += deltaSrc;
      dur -= deltaSrc;
      startWhen = ctx.currentTime;
      effectiveStartTimeline += (ctx.currentTime - rawWhen) * this.playbackRate;
    }
    if (dur <= 0.005) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = Math.max(0.1, Math.min(8, rate));

    const clipGain = ctx.createGain();
    const sliceTimelineDur = dur / Math.max(0.1, clipRateScale);
    this.scheduleClipEnvelope(
      clipGain,
      clip,
      effectiveStartTimeline,
      effectiveStartTimeline + sliceTimelineDur,
      startWhen
    );
    source.connect(clipGain);
    clipGain.connect(trackGain);

    const entry: ScheduledAudioNode = {
      trackId,
      clipId: clip.id,
      source,
      clipGain,
    };
    this.activeNodes.add(entry);
    source.onended = () => {
      this.activeNodes.delete(entry);
      try {
        source.disconnect();
        clipGain.disconnect();
      } catch {
        // ignore
      }
    };
    source.start(startWhen, offset, dur);
  }

  private getOrCreateStreamEntry(
    clipKey: string,
    url: string,
    trackId: string,
    trackGain: GainNode
  ): StreamAudioEntry | null {
    if (typeof Audio === "undefined") return null;
    const poolKey = `${clipKey}::${url}`;
    const ctx = this.ensureContext();
    let entry = this.streamPool.get(poolKey);
    if (!entry) {
      const el = new Audio();
      el.crossOrigin = "anonymous";
      el.preload = "auto";
      el.src = url;
      const source = ctx.createMediaElementSource(el);
      const clipGain = ctx.createGain();
      source.connect(clipGain);
      entry = { url, el, source, clipGain, connectedTrackId: null };
      this.streamPool.set(poolKey, entry);
      while (this.streamPool.size > 4) {
        const oldestKey = this.streamPool.keys().next().value;
        if (!oldestKey) break;
        const old = this.streamPool.get(oldestKey);
        this.streamPool.delete(oldestKey);
        if (old) {
          try {
            old.el.pause();
            old.el.removeAttribute("src");
            old.el.load();
            old.source.disconnect();
            old.clipGain.disconnect();
          } catch {
            // ignore
          }
        }
      }
    } else {
      this.streamPool.delete(poolKey);
      this.streamPool.set(poolKey, entry);
    }

    if (entry.connectedTrackId !== trackId) {
      try {
        entry.clipGain.disconnect();
      } catch {
        // ignore
      }
      entry.clipGain.connect(trackGain);
      entry.connectedTrackId = trackId;
    }
    return entry;
  }

  public dispose(): void {
    this.pause();
    this.audioBufferCache.clear();
    for (const s of this.streamPool.values()) {
      try {
        s.el.pause();
        s.el.removeAttribute("src");
        s.el.load();
        s.source.disconnect();
        s.clipGain.disconnect();
      } catch {
        // ignore
      }
    }
    this.streamPool.clear();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
