import {
  Clip,
  ClipTransform,
  ColorFilterSettings,
  defaultClipTransform,
  defaultColorFilterSettings,
  EasingType,
  getClipTimelineDuration,
  KeyframeProp,
} from "./project";

export const COLOR_PRESETS: Record<
  ColorFilterSettings["preset"],
  { label: string; values: Omit<ColorFilterSettings, "preset"> }
> = {
  none: {
    label: "Normal",
    values: { brightness: 0, contrast: 1, saturation: 1, temperature: 0, vignette: 0 },
  },
  vivid: {
    label: "Vivid Pop",
    values: { brightness: 0.04, contrast: 1.15, saturation: 1.32, temperature: 0.08, vignette: 0.1 },
  },
  cinematic: {
    label: "Cinematic Teal/Warm",
    values: { brightness: -0.04, contrast: 1.22, saturation: 0.9, temperature: -0.14, vignette: 0.35 },
  },
  "warm-vlog": {
    label: "Warm Vlog",
    values: { brightness: 0.05, contrast: 1.08, saturation: 1.12, temperature: 0.28, vignette: 0.12 },
  },
  bw: {
    label: "B&W High Contrast",
    values: { brightness: 0.02, contrast: 1.28, saturation: 0, temperature: 0, vignette: 0.25 },
  },
  vintage: {
    label: "Vintage Film",
    values: { brightness: 0.03, contrast: 0.92, saturation: 0.78, temperature: 0.22, vignette: 0.42 },
  },
};

export function applyEasing(t: number, easing: EasingType): number {
  const x = Math.max(0, Math.min(1, t));
  switch (easing) {
    case "ease-in":
      return x * x;
    case "ease-out":
      return 1 - (1 - x) * (1 - x);
    case "ease-in-out":
      return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    default:
      return x;
  }
}

export function evaluateClipKeyframeProp(
  clip: Clip,
  prop: KeyframeProp,
  localTimeSec: number,
  fallback: number
): number {
  const keys = (clip.keyframes ?? [])
    .filter((k) => k.prop === prop)
    .sort((a, b) => a.time - b.time);
  if (keys.length === 0) return fallback;
  if (localTimeSec <= keys[0].time) return keys[0].value;
  const last = keys[keys.length - 1];
  if (localTimeSec >= last.time) return last.value;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (localTimeSec >= a.time && localTimeSec <= b.time) {
      const span = b.time - a.time;
      if (span <= 1e-6) return b.value;
      const u = applyEasing((localTimeSec - a.time) / span, b.easing ?? "linear");
      return a.value + (b.value - a.value) * u;
    }
  }
  return fallback;
}

export function evaluateAnimatedTransform(clip: Clip, timelineSec: number): ClipTransform {
  const base = clip.transform ?? defaultClipTransform();
  if (!clip.keyframes || clip.keyframes.length === 0) {
    return base;
  }
  const local = Math.max(0, Math.min(getClipTimelineDuration(clip), timelineSec - clip.start));
  return {
    ...base,
    x: evaluateClipKeyframeProp(clip, "x", local, base.x),
    y: evaluateClipKeyframeProp(clip, "y", local, base.y),
    scaleX: evaluateClipKeyframeProp(clip, "scaleX", local, base.scaleX),
    scaleY: evaluateClipKeyframeProp(clip, "scaleY", local, base.scaleY),
    rotation: evaluateClipKeyframeProp(clip, "rotation", local, base.rotation),
    opacity: Math.max(
      0,
      Math.min(1, evaluateClipKeyframeProp(clip, "opacity", local, base.opacity))
    ),
  };
}

export function evaluateAnimatedVolume(clip: Clip, timelineSec: number): number {
  const keys = clip.keyframes;
  if (!keys || keys.length === 0) return clip.volume;
  const local = Math.max(0, Math.min(getClipTimelineDuration(clip), timelineSec - clip.start));
  return Math.max(0, evaluateClipKeyframeProp(clip, "volume", local, clip.volume));
}

/**
 * Computes uniform transform scale factor so `srcW x srcH` fills `canvasW x canvasH`
 * edge-to-edge without black bars (ideal for placing 16:9 video cleanly into 9:16 Reels).
 */
export function computeFillFrameTransform(
  current: ClipTransform,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number
): ClipTransform {
  if (srcW <= 0 || srcH <= 0 || canvasW <= 0 || canvasH <= 0) {
    return { ...current, x: 0, y: 0, scaleX: 1, scaleY: 1 };
  }
  const cropW = Math.max(0.05, 1 - (current.cropLeft ?? 0) - (current.cropRight ?? 0));
  const cropH = Math.max(0.05, 1 - (current.cropTop ?? 0) - (current.cropBottom ?? 0));
  const effW = srcW * cropW;
  const effH = srcH * cropH;

  const srcRatio = effW / effH;
  const dstRatio = canvasW / canvasH;
  // Compare cover vs contain factor
  const uniformScale =
    srcRatio > dstRatio ? srcRatio / dstRatio : dstRatio / srcRatio;

  return {
    ...current,
    x: 0,
    y: 0,
    scaleX: Number(uniformScale.toFixed(3)),
    scaleY: Number(uniformScale.toFixed(3)),
  };
}

export function effectiveColorSettings(clip: Clip): ColorFilterSettings {
  return clip.color ?? defaultColorFilterSettings();
}
