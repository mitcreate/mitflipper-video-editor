import {
  AudioMixSettings,
  CanvasPresetId,
  CaptionStyle,
  Clip,
  ClipTransform,
  ColorFilterSettings,
  defaultAudioMixSettings,
  defaultCaptionStyle,
  defaultClipTransform,
  defaultColorFilterSettings,
  defaultTextOverlayData,
  generateId,
  ProjectDocument,
  TextOverlayData,
  TransitionType,
} from "./project";

export interface ReelTemplateSlot {
  trackId: "v1" | "v2" | "a1" | "a2";
  role: "main-video" | "b-roll" | "title-text" | "music";
  start: number;
  duration: number;
  transform?: Partial<ClipTransform>;
  color?: Partial<ColorFilterSettings>;
  transitionIn?: { type: TransitionType; duration: number };
  textData?: Partial<TextOverlayData>;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  fill916?: boolean;
}

export interface ReelTemplate {
  id: string;
  name: string;
  description: string;
  preset: CanvasPresetId;
  fps: 24 | 30 | 60;
  captionStyle?: Partial<CaptionStyle>;
  audioMix?: Partial<AudioMixSettings>;
  slots: ReelTemplateSlot[];
}

export const BUNDLED_REELS_TEMPLATES: ReelTemplate[] = [
  {
    id: "tpl_hook_916",
    name: "Viral Hook + B-Roll (9:16)",
    description: "Full-bleed 9:16 opener with zoom-in, vivid pop filter, Hindi hook title & auto-ducked music bed",
    preset: "9:16",
    fps: 30,
    captionStyle: {
      fontFamily: "Hind",
      fontSize: 54,
      positionY: 0.74,
      bgColor: "rgba(0,0,0,0.72)",
      bold: true,
    },
    audioMix: { limiterEnabled: true, duckingEnabled: true, duckAmountDb: -12 },
    slots: [
      {
        trackId: "v1",
        role: "main-video",
        start: 0,
        duration: 8,
        fill916: true,
        color: {
          preset: "vivid",
          brightness: 0.04,
          contrast: 1.15,
          saturation: 1.32,
          temperature: 0.08,
          vignette: 0.1,
        },
        transitionIn: { type: "fade-black", duration: 0.35 },
      },
      {
        trackId: "v2",
        role: "title-text",
        start: 0.2,
        duration: 3.2,
        fadeIn: 0.2,
        fadeOut: 0.25,
        transform: { y: -420 },
        textData: {
          text: "देखिए यह कमाल ट्रिक! 🔥",
          fontFamily: "Hind",
          fontSize: 66,
          color: "#facc15",
          outlineColor: "#000000",
          outlineWidth: 5,
          bgColor: "rgba(0,0,0,0.65)",
          bold: true,
        },
      },
      {
        trackId: "v2",
        role: "b-roll",
        start: 3.8,
        duration: 4.0,
        transform: { x: 0, y: -220, scaleX: 0.65, scaleY: 0.65, opacity: 0.95 },
        transitionIn: { type: "slide-left", duration: 0.4 },
      },
      {
        trackId: "a1",
        role: "music",
        start: 0,
        duration: 8,
        volume: 0.45,
        fadeIn: 0.5,
        fadeOut: 0.8,
      },
    ],
  },
  {
    id: "tpl_cinematic_quote",
    name: "Cinematic Quote Reel (9:16)",
    description: "Moody cinematic teal look, vignette, clean centered typography & smooth dissolve",
    preset: "9:16",
    fps: 30,
    captionStyle: { fontFamily: "Poppins", fontSize: 48, positionY: 0.78 },
    audioMix: { limiterEnabled: true, duckingEnabled: false, duckAmountDb: -10 },
    slots: [
      {
        trackId: "v1",
        role: "main-video",
        start: 0,
        duration: 10,
        fill916: true,
        color: {
          preset: "cinematic",
          brightness: -0.04,
          contrast: 1.22,
          saturation: 0.9,
          temperature: -0.14,
          vignette: 0.35,
        },
        transitionIn: { type: "zoom-in", duration: 0.5 },
      },
      {
        trackId: "v2",
        role: "title-text",
        start: 0.5,
        duration: 9.0,
        fadeIn: 0.4,
        fadeOut: 0.5,
        transform: { y: 0 },
        textData: {
          text: "मेहनत कभी बेकार नहीं जाती ✨",
          fontFamily: "Noto Sans Devanagari",
          fontSize: 62,
          color: "#ffffff",
          outlineColor: "#000000",
          outlineWidth: 4,
          bgColor: "rgba(9,9,11,0.55)",
          bold: true,
        },
      },
      {
        trackId: "a1",
        role: "music",
        start: 0,
        duration: 10,
        volume: 0.6,
        fadeIn: 0.8,
        fadeOut: 1.0,
      },
    ],
  },
  {
    id: "tpl_youtube_intro",
    name: "YouTube Vlog Intro (16:9)",
    description: "Warm color grading, slide-in banner headline & smooth crossfade audio bed",
    preset: "16:9",
    fps: 30,
    captionStyle: { fontFamily: "Noto Sans", fontSize: 44, positionY: 0.86 },
    audioMix: { limiterEnabled: true, duckingEnabled: true, duckAmountDb: -10 },
    slots: [
      {
        trackId: "v1",
        role: "main-video",
        start: 0,
        duration: 8,
        color: {
          preset: "warm-vlog",
          brightness: 0.05,
          contrast: 1.08,
          saturation: 1.12,
          temperature: 0.28,
          vignette: 0.12,
        },
        transitionIn: { type: "cross-dissolve", duration: 0.4 },
      },
      {
        trackId: "v2",
        role: "title-text",
        start: 0.4,
        duration: 3.5,
        fadeIn: 0.3,
        fadeOut: 0.3,
        transform: { y: -260 },
        textData: {
          text: "नया वीडियो एपिसोड • Episode 1",
          fontFamily: "Poppins",
          fontSize: 58,
          color: "#ffffff",
          bgColor: "rgba(37,99,235,0.85)",
          bold: true,
        },
      },
      {
        trackId: "a1",
        role: "music",
        start: 0,
        duration: 8,
        volume: 0.4,
        fadeIn: 0.4,
        fadeOut: 0.6,
      },
    ],
  },
];

export function instantiateTemplateOnProject(
  project: ProjectDocument,
  template: ReelTemplate
): ProjectDocument {
  const videoAssets = project.assets.filter((a) => a.type === "video" || a.type === "image");
  const audioAssets = project.assets.filter(
    (a) => a.type === "audio" || (a.type === "video" && a.hasAudio)
  );
  const nextTracks = project.tracks.map((tr) => ({ ...tr, clips: [] as Clip[] }));

  for (const slot of template.slots) {
    const tr = nextTracks.find((t) => t.id === slot.trackId);
    if (!tr) continue;

    if (slot.role === "title-text") {
      tr.clips.push({
        id: generateId("txt"),
        assetId: "__text__",
        clipType: "text",
        textData: { ...defaultTextOverlayData(), ...slot.textData },
        fadeIn: slot.fadeIn ?? 0,
        fadeOut: slot.fadeOut ?? 0,
        in: 0,
        out: slot.duration,
        start: slot.start,
        speed: 1,
        volume: 1,
        transform: { ...defaultClipTransform(), ...slot.transform },
        effects: [],
      });
      continue;
    }

    const asset =
      slot.role === "music"
        ? audioAssets[0]
        : slot.role === "b-roll"
          ? videoAssets[1] ?? videoAssets[0]
          : videoAssets[0];
    if (!asset) continue;

    const span = Math.min(slot.duration, Math.max(0.2, asset.duration || slot.duration));
    tr.clips.push({
      id: generateId("clip"),
      assetId: asset.id,
      clipType: "media",
      fadeIn: slot.fadeIn ?? 0,
      fadeOut: slot.fadeOut ?? 0,
      in: 0,
      out: span,
      start: slot.start,
      speed: 1,
      volume: slot.volume ?? 1,
      transform: { ...defaultClipTransform(), ...slot.transform },
      color: slot.color ? { ...defaultColorFilterSettings(), ...slot.color } : undefined,
      transitionIn: slot.transitionIn,
      effects: [],
    });
  }

  return {
    ...project,
    settings: {
      ...project.settings,
      preset: template.preset,
      width: template.preset === "9:16" ? 1080 : template.preset === "16:9" ? 1920 : 1080,
      height: template.preset === "9:16" ? 1920 : 1080,
      fps: template.fps,
    },
    tracks: nextTracks,
    captionStyle: template.captionStyle
      ? { ...(project.captionStyle ?? defaultCaptionStyle()), ...template.captionStyle }
      : project.captionStyle,
    audioMix: template.audioMix
      ? { ...(project.audioMix ?? defaultAudioMixSettings()), ...template.audioMix }
      : project.audioMix,
  };
}
