export const CURRENT_PROJECT_VERSION = 3;

export type CanvasPresetId = "9:16" | "16:9" | "1:1";
export type FrameRate = 24 | 30 | 60;

export const CANVAS_PRESETS: Record<
  CanvasPresetId,
  { label: string; width: number; height: number }
> = {
  "9:16": { label: "9:16 Reels / Shorts (1080x1920)", width: 1080, height: 1920 },
  "16:9": { label: "16:9 YouTube (1920x1080)", width: 1920, height: 1080 },
  "1:1": { label: "1:1 Square (1080x1080)", width: 1080, height: 1080 },
};

export const SUPPORTED_FRAME_RATES: readonly FrameRate[] = [24, 30, 60];

export const BUNDLED_FONT_FAMILIES = [
  "Noto Sans Devanagari",
  "Noto Sans",
  "Hind",
  "Poppins",
] as const;

export type TextAlign = "left" | "center" | "right";

export type TransitionType =
  | "none"
  | "cross-dissolve"
  | "fade-black"
  | "slide-left"
  | "slide-right"
  | "zoom-in";

export interface ClipTransition {
  type: TransitionType;
  duration: number;
}

export type ColorPresetId =
  | "none"
  | "vivid"
  | "cinematic"
  | "warm-vlog"
  | "bw"
  | "vintage";

export interface ColorFilterSettings {
  preset: ColorPresetId;
  brightness: number; // -0.5 .. 0.5
  contrast: number; // 0.5 .. 2.0
  saturation: number; // 0.0 .. 2.5
  temperature: number; // -1.0 .. 1.0
  vignette: number; // 0.0 .. 1.0
}

export type EasingType = "linear" | "ease-in" | "ease-out" | "ease-in-out";
export type KeyframeProp =
  | "x"
  | "y"
  | "scaleX"
  | "scaleY"
  | "rotation"
  | "opacity"
  | "volume";

export interface ClipKeyframe {
  id: string;
  prop: KeyframeProp;
  time: number; // seconds relative to clip start
  value: number;
  easing: EasingType;
}

export interface TextOverlayData {
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  outlineColor: string;
  outlineWidth: number;
  shadowColor: string;
  shadowBlur: number;
  bgColor: string;
  bgPadding: number;
  align: TextAlign;
  bold: boolean;
}

export interface CaptionCue {
  id: string;
  start: number;
  end: number;
  text: string;
  originalText?: string;
}

export interface CaptionStyle {
  fontFamily: string;
  fontSize: number;
  color: string;
  outlineColor: string;
  outlineWidth: number;
  bgColor: string;
  positionY: number;
  align: TextAlign;
  bold: boolean;
}

export interface AudioMixSettings {
  limiterEnabled: boolean;
  duckingEnabled: boolean;
  duckAmountDb: number;
}

export interface ProjectSettings {
  name: string;
  preset: CanvasPresetId;
  width: number;
  height: number;
  fps: FrameRate;
}

export type AssetType = "video" | "audio" | "image";
export type ProxyStatus = "pending" | "generating" | "ready" | "error" | "skipped";

export interface Asset {
  id: string;
  name: string;
  path: string;
  type: AssetType;
  duration: number;
  width: number;
  height: number;
  fps: number;
  isVfr: boolean;
  hasAudio: boolean;
  proxyPath: string | null;
  proxyStatus: ProxyStatus;
  hash: string;
}

export interface ClipTransform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  cropTop?: number;
  cropRight?: number;
  cropBottom?: number;
  cropLeft?: number;
  flipH?: boolean;
  flipV?: boolean;
}

export interface ClipEffect {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, number | string | boolean>;
}

export interface Clip {
  id: string;
  assetId: string;
  clipType?: "media" | "text";
  textData?: TextOverlayData;
  fadeIn?: number;
  fadeOut?: number;
  transitionIn?: ClipTransition;
  color?: ColorFilterSettings;
  reversed?: boolean;
  audioPitchMode?: "keep" | "mute";
  denoise?: boolean;
  keyframes?: ClipKeyframe[];
  in: number;
  out: number;
  start: number;
  speed: number;
  volume: number;
  transform: ClipTransform;
  effects: ClipEffect[];
}

export type TrackKind = "video" | "audio";

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  muted: boolean;
  locked: boolean;
  volume: number;
  clips: Clip[];
}

export interface TimelineMarker {
  id: string;
  time: number;
  label: string;
  color: string;
}

export interface ProjectDocument {
  version: number;
  id: string;
  createdAt: string;
  updatedAt: string;
  settings: ProjectSettings;
  assets: Asset[];
  tracks: Track[];
  markers: TimelineMarker[];
  captions?: CaptionCue[];
  captionStyle?: CaptionStyle;
  audioMix?: AudioMixSettings;
}

export function defaultClipTransform(): ClipTransform {
  return {
    x: 0,
    y: 0,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 1,
    cropTop: 0,
    cropRight: 0,
    cropBottom: 0,
    cropLeft: 0,
    flipH: false,
    flipV: false,
  };
}

export function defaultColorFilterSettings(): ColorFilterSettings {
  return {
    preset: "none",
    brightness: 0,
    contrast: 1,
    saturation: 1,
    temperature: 0,
    vignette: 0,
  };
}

export function defaultTextOverlayData(text = "नमस्ते / Title"): TextOverlayData {
  return {
    text,
    fontFamily: "Noto Sans Devanagari",
    fontSize: 64,
    color: "#ffffff",
    outlineColor: "#000000",
    outlineWidth: 4,
    shadowColor: "rgba(0,0,0,0.65)",
    shadowBlur: 8,
    bgColor: "",
    bgPadding: 14,
    align: "center",
    bold: true,
  };
}

export function defaultCaptionStyle(): CaptionStyle {
  return {
    fontFamily: "Noto Sans Devanagari",
    fontSize: 48,
    color: "#ffffff",
    outlineColor: "#000000",
    outlineWidth: 4,
    bgColor: "rgba(0,0,0,0.65)",
    positionY: 0.74,
    align: "center",
    bold: true,
  };
}

export function defaultAudioMixSettings(): AudioMixSettings {
  return {
    limiterEnabled: true,
    duckingEnabled: false,
    duckAmountDb: -10,
  };
}

export function createDefaultTracks(): Track[] {
  return [
    { id: "v2", name: "Video 2", kind: "video", muted: false, locked: false, volume: 1, clips: [] },
    { id: "v1", name: "Video 1", kind: "video", muted: false, locked: false, volume: 1, clips: [] },
    { id: "a1", name: "Audio 1", kind: "audio", muted: false, locked: false, volume: 1, clips: [] },
    { id: "a2", name: "Audio 2", kind: "audio", muted: false, locked: false, volume: 1, clips: [] },
    { id: "a3", name: "Audio 3", kind: "audio", muted: false, locked: false, volume: 1, clips: [] },
    { id: "a4", name: "Audio 4", kind: "audio", muted: false, locked: false, volume: 1, clips: [] },
  ];
}

export function createNewProject(
  name = "Untitled Project",
  preset: CanvasPresetId = "9:16",
  fps: FrameRate = 30
): ProjectDocument {
  const now = new Date().toISOString();
  const dims = CANVAS_PRESETS[preset];
  return {
    version: CURRENT_PROJECT_VERSION,
    id: generateId("proj"),
    createdAt: now,
    updatedAt: now,
    settings: {
      name: name.trim() || "Untitled Project",
      preset,
      width: dims.width,
      height: dims.height,
      fps,
    },
    assets: [],
    tracks: createDefaultTracks(),
    markers: [],
    captions: [],
    captionStyle: defaultCaptionStyle(),
    audioMix: defaultAudioMixSettings(),
  };
}

export function generateId(prefix = "id"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function cloneProject(project: ProjectDocument): ProjectDocument {
  return structuredClone(project);
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateProject(project: ProjectDocument): ValidationResult {
  const errors: string[] = [];

  if (!Number.isInteger(project.version) || project.version < 1 || project.version > CURRENT_PROJECT_VERSION) {
    errors.push(`Unsupported project version: ${project.version}`);
  }
  if (!project.id || typeof project.id !== "string") {
    errors.push("Project id is required");
  }
  if (!project.settings.name || project.settings.name.trim().length === 0) {
    errors.push("Project name cannot be empty");
  }
  if (!(project.settings.preset in CANVAS_PRESETS)) {
    errors.push(`Invalid canvas preset: ${String(project.settings.preset)}`);
  }
  if (!Number.isFinite(project.settings.width) || project.settings.width <= 0) {
    errors.push("Project width must be > 0");
  }
  if (!Number.isFinite(project.settings.height) || project.settings.height <= 0) {
    errors.push("Project height must be > 0");
  }
  if (!SUPPORTED_FRAME_RATES.includes(project.settings.fps)) {
    errors.push(`Unsupported frame rate: ${String(project.settings.fps)}`);
  }

  const assetIds = new Set<string>();
  for (const asset of project.assets) {
    if (!asset.id) {
      errors.push("Asset missing id");
      continue;
    }
    if (assetIds.has(asset.id)) {
      errors.push(`Duplicate asset id: ${asset.id}`);
    }
    assetIds.add(asset.id);
    if (!asset.path || asset.path.trim().length === 0) {
      errors.push(`Asset ${asset.id} has empty path`);
    }
    if (!["video", "audio", "image"].includes(asset.type)) {
      errors.push(`Asset ${asset.id} has invalid type: ${String(asset.type)}`);
    }
    if (!Number.isFinite(asset.duration) || asset.duration < 0) {
      errors.push(`Asset ${asset.id} has invalid duration: ${asset.duration}`);
    }
    if (!Number.isFinite(asset.width) || asset.width < 0 || !Number.isFinite(asset.height) || asset.height < 0) {
      errors.push(`Asset ${asset.id} has invalid dimensions`);
    }
    if (!Number.isFinite(asset.fps) || asset.fps < 0) {
      errors.push(`Asset ${asset.id} has invalid fps: ${asset.fps}`);
    }
  }

  const videoTrackCount = project.tracks.filter((t) => t.kind === "video").length;
  const audioTrackCount = project.tracks.filter((t) => t.kind === "audio").length;
  if (videoTrackCount !== 2 || audioTrackCount < 2 || audioTrackCount > 4) {
    errors.push(`Expected 2 video and 2..4 audio tracks, got ${videoTrackCount}V/${audioTrackCount}A`);
  }

  const trackIds = new Set<string>();
  const clipIds = new Set<string>();
  for (const track of project.tracks) {
    if (!track.id) {
      errors.push("Track missing id");
      continue;
    }
    if (trackIds.has(track.id)) {
      errors.push(`Duplicate track id: ${track.id}`);
    }
    trackIds.add(track.id);
    if (!Number.isFinite(track.volume) || track.volume < 0) {
      errors.push(`Track ${track.id} has invalid volume`);
    }

    for (const clip of track.clips) {
      if (!clip.id) {
        errors.push(`Clip on track ${track.id} missing id`);
        continue;
      }
      if (clipIds.has(clip.id)) {
        errors.push(`Duplicate clip id: ${clip.id}`);
      }
      clipIds.add(clip.id);
      const isText = clip.clipType === "text";
      if (!isText && !assetIds.has(clip.assetId)) {
        errors.push(`Clip ${clip.id} references unknown assetId ${clip.assetId}`);
      }
      if (isText && !clip.textData) {
        errors.push(`Text clip ${clip.id} missing textData`);
      }
      if (!Number.isFinite(clip.in) || clip.in < 0) {
        errors.push(`Clip ${clip.id} has negative in-point`);
      }
      if (!Number.isFinite(clip.out) || clip.out <= clip.in) {
        errors.push(`Clip ${clip.id} out (${clip.out}) must be > in (${clip.in})`);
      }
      if (!Number.isFinite(clip.start) || clip.start < 0) {
        errors.push(`Clip ${clip.id} has negative timeline start`);
      }
      if (!Number.isFinite(clip.speed) || clip.speed <= 0) {
        errors.push(`Clip ${clip.id} speed must be > 0`);
      }
      if (!Number.isFinite(clip.volume) || clip.volume < 0) {
        errors.push(`Clip ${clip.id} volume must be >= 0`);
      }
      if (clip.fadeIn !== undefined && (!Number.isFinite(clip.fadeIn) || clip.fadeIn < 0)) {
        errors.push(`Clip ${clip.id} fadeIn must be >= 0`);
      }
      if (clip.fadeOut !== undefined && (!Number.isFinite(clip.fadeOut) || clip.fadeOut < 0)) {
        errors.push(`Clip ${clip.id} fadeOut must be >= 0`);
      }
      const tr = clip.transform;
      if (
        !Number.isFinite(tr.x) ||
        !Number.isFinite(tr.y) ||
        !Number.isFinite(tr.scaleX) ||
        !Number.isFinite(tr.scaleY) ||
        !Number.isFinite(tr.rotation) ||
        !Number.isFinite(tr.opacity) ||
        tr.opacity < 0 ||
        tr.opacity > 1
      ) {
        errors.push(`Clip ${clip.id} has invalid transform`);
      }
    }
  }

  for (const marker of project.markers ?? []) {
    if (!marker.id) {
      errors.push("Marker missing id");
    }
    if (!Number.isFinite(marker.time) || marker.time < 0) {
      errors.push(`Marker ${marker.id} has negative time`);
    }
  }

  for (const cap of project.captions ?? []) {
    if (!cap.id) {
      errors.push("Caption cue missing id");
    }
    if (!Number.isFinite(cap.start) || cap.start < 0 || !Number.isFinite(cap.end) || cap.end <= cap.start) {
      errors.push(`Caption ${cap.id} has invalid start/end range`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function getClipTimelineDuration(clip: Clip): number {
  return (clip.out - clip.in) / clip.speed;
}

export function getProjectDuration(project: ProjectDocument): number {
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const end = clip.start + getClipTimelineDuration(clip);
      if (end > maxEnd) maxEnd = end;
    }
  }
  for (const cap of project.captions ?? []) {
    if (cap.end > maxEnd) maxEnd = cap.end;
  }
  return maxEnd;
}
