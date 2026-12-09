import {
  Asset,
  Clip,
  getClipTimelineDuration,
  ProjectDocument,
  Track,
} from "../model/project";

export interface ActiveTrackClip {
  track: Track;
  clip: Clip;
  asset: Asset;
  sourceTimeSec: number;
}

/**
 * Resolves up to 2 unmuted video clips (V1 bottom -> V2 top) visible at `timelineSec`.
 * Guarantees strictly <= 2 video streams are decoded simultaneously.
 */
export function resolveActiveVideoLayers(
  project: ProjectDocument,
  timelineSec: number
): ActiveTrackClip[] {
  const assetsById = new Map(project.assets.map((a) => [a.id, a]));
  const videoTracks = project.tracks.filter((t) => t.kind === "video");
  // Order bottom-to-top: v1 first, then v2 (so v2 paints on top of v1)
  const bottomToTop = [...videoTracks].sort((a, b) => {
    if (a.id === "v1" && b.id === "v2") return -1;
    if (a.id === "v2" && b.id === "v1") return 1;
    return 0;
  });

  const layers: ActiveTrackClip[] = [];
  for (const track of bottomToTop) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (clip.clipType === "text") continue;
      const end = clip.start + getClipTimelineDuration(clip);
      if (timelineSec >= clip.start - 1e-6 && timelineSec < end - 1e-6) {
        const asset = assetsById.get(clip.assetId);
        if (!asset) continue;
        const offsetSrc = (timelineSec - clip.start) * clip.speed;
        const rawSource = clip.reversed ? clip.out - offsetSrc : clip.in + offsetSrc;
        const sourceTimeSec = Math.max(clip.in, Math.min(clip.out, rawSource));
        layers.push({ track, clip, asset, sourceTimeSec });
        break;
      }
    }
    if (layers.length >= 2) break;
  }
  return layers;
}

export interface ActiveTextLayer {
  track: Track;
  clip: Clip;
}

/**
 * Resolves unmuted text overlay clips visible at `timelineSec` bottom-to-top (v1 then v2).
 */
export function resolveActiveTextLayers(
  project: ProjectDocument,
  timelineSec: number
): ActiveTextLayer[] {
  const videoTracks = project.tracks.filter((t) => t.kind === "video");
  const bottomToTop = [...videoTracks].sort((a, b) => {
    if (a.id === "v1" && b.id === "v2") return -1;
    if (a.id === "v2" && b.id === "v1") return 1;
    return 0;
  });

  const out: ActiveTextLayer[] = [];
  for (const track of bottomToTop) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (clip.clipType !== "text") continue;
      const end = clip.start + getClipTimelineDuration(clip);
      if (timelineSec >= clip.start - 1e-6 && timelineSec < end - 1e-6) {
        out.push({ track, clip });
      }
    }
  }
  return out;
}

/**
 * Returns linear ducking attenuation factor [0..1] for trackId at `timelineSec`.
 * Lowers music track ("a1") while voiceover track ("a2") is active and unmuted.
 */
export function computeTrackDuckingMultiplier(
  project: ProjectDocument,
  trackId: string,
  timelineSec: number
): number {
  const mix = project.audioMix;
  if (!mix?.duckingEnabled || trackId !== "a1") return 1;
  const voiceTrack = project.tracks.find((t) => t.id === "a2");
  if (!voiceTrack || voiceTrack.muted) return 1;

  const voiceActive = voiceTrack.clips.some((c) => {
    const end = c.start + getClipTimelineDuration(c);
    return timelineSec >= c.start - 0.12 && timelineSec < end + 0.12;
  });
  if (!voiceActive) return 1;
  const db = Math.min(0, Math.max(-36, mix.duckAmountDb ?? -10));
  return Math.pow(10, db / 20);
}

/**
 * Resolves all unmuted audio-bearing clips (on Audio tracks or unmuted Video tracks with audio)
 * active at `timelineSec`.
 */
export function resolveActiveAudioClips(
  project: ProjectDocument,
  timelineSec: number
): ActiveTrackClip[] {
  const assetsById = new Map(project.assets.map((a) => [a.id, a]));
  const out: ActiveTrackClip[] = [];

  for (const track of project.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (clip.clipType === "text" || clip.audioPitchMode === "mute") continue;
      const end = clip.start + getClipTimelineDuration(clip);
      if (timelineSec >= clip.start - 1e-6 && timelineSec < end - 1e-6) {
        const asset = assetsById.get(clip.assetId);
        if (!asset || (!asset.hasAudio && asset.type !== "audio")) continue;
        const offsetSrc = (timelineSec - clip.start) * clip.speed;
        const rawSource = clip.reversed ? clip.out - offsetSrc : clip.in + offsetSrc;
        const sourceTimeSec = Math.max(clip.in, Math.min(clip.out, rawSource));
        out.push({ track, clip, asset, sourceTimeSec });
      }
    }
  }
  return out;
}

export type PreviewQualityMode = "proxy" | "original";
export type DraftModeSetting = "auto" | "full" | "draft";

export class AdaptiveDraftController {
  private scale = 1.0;
  private consecutiveSlowWindows = 0;
  private consecutiveHealthyWindows = 0;

  public getScale(setting: DraftModeSetting): number {
    if (setting === "full") return 1.0;
    if (setting === "draft") return 0.5;
    return this.scale;
  }

  public recordWindow(
    setting: DraftModeSetting,
    measuredFps: number,
    targetFps: number,
    droppedInWindow: number
  ): number {
    if (setting !== "auto") {
      return this.getScale(setting);
    }
    const behind = droppedInWindow >= 4 || (measuredFps > 0 && measuredFps < targetFps * 0.78);
    if (behind) {
      this.consecutiveSlowWindows++;
      this.consecutiveHealthyWindows = 0;
      if (this.consecutiveSlowWindows >= 1) {
        this.scale = this.scale > 0.5 ? 0.5 : 0.35;
      }
    } else {
      this.consecutiveHealthyWindows++;
      this.consecutiveSlowWindows = 0;
      if (this.consecutiveHealthyWindows >= 4 && this.scale < 1.0) {
        this.scale = this.scale < 0.5 ? 0.5 : 1.0;
        this.consecutiveHealthyWindows = 0;
      }
    }
    return this.scale;
  }

  public reset(): void {
    this.scale = 1.0;
    this.consecutiveSlowWindows = 0;
    this.consecutiveHealthyWindows = 0;
  }
}

export function computeAspectFitRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): { x: number; y: number; w: number; h: number } {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
    return { x: 0, y: 0, w: dstW, h: dstH };
  }
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;
  let w = dstW;
  let h = dstH;
  if (srcRatio > dstRatio) {
    h = w / srcRatio;
  } else {
    w = h * srcRatio;
  }
  return {
    x: (dstW - w) / 2,
    y: (dstH - h) / 2,
    w,
    h,
  };
}
