import { useEffect, useState } from "react";
import {
  Captions,
  Diamond,
  FlipHorizontal2,
  FlipVertical2,
  History,
  Maximize2,
  Mic,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { HistoryEntryView } from "../model/commands";
import {
  COLOR_PRESETS,
  computeFillFrameTransform,
} from "../model/keyframes";
import {
  Asset,
  AudioMixSettings,
  BUNDLED_FONT_FAMILIES,
  CANVAS_PRESETS,
  CanvasPresetId,
  CaptionCue,
  CaptionStyle,
  Clip,
  ClipKeyframe,
  ColorFilterSettings,
  ColorPresetId,
  defaultClipTransform,
  defaultColorFilterSettings,
  defaultTextOverlayData,
  EasingType,
  FrameRate,
  getClipTimelineDuration,
  KeyframeProp,
  ProjectDocument,
  SUPPORTED_FRAME_RATES,
  TextAlign,
  TextOverlayData,
  TransitionType,
} from "../model/project";
import { ReelTemplate } from "../model/templates";
import { AiPanel } from "./AiPanel";
import { AudioPanel } from "./AudioPanel";
import { CaptionsPanel } from "./CaptionsPanel";
import { TemplatesPanel } from "./TemplatesPanel";

export type RightInspectorTab =
  | "properties"
  | "captions"
  | "templates"
  | "audio"
  | "ai"
  | "history";

interface PropertiesPanelProps {
  activeTab: RightInspectorTab;
  onTabChange: (tab: RightInspectorTab) => void;
  project: ProjectDocument;
  playheadSec: number;
  selectedAsset: Asset | null;
  selectedClip: Clip | null;
  historyEntries: HistoryEntryView[];
  onUpdateSettings: (
    patch: Partial<{ name: string; preset: CanvasPresetId; fps: FrameRate }>
  ) => void;
  onUpdateClip: (clipId: string, patch: Partial<Clip>, label?: string) => void;
  onJumpHistory: (index: number) => void;
  onAddCaption: (start: number, end: number, text: string) => void;
  onUpdateCaption: (cueId: string, patch: Partial<CaptionCue>) => void;
  onDeleteCaption: (cueId: string) => void;
  onImportCaptions: (cues: CaptionCue[], replaceExisting: boolean) => void;
  onUpdateCaptionStyle: (patch: Partial<CaptionStyle>) => void;
  onTrackVolumeChange: (trackId: string, volume: number) => void;
  onToggleTrackMute: (trackId: string) => void;
  onUpdateAudioMix: (patch: Partial<AudioMixSettings>) => void;
  onSaveVoiceover: (
    pcmFloat32: Float32Array,
    sampleRate: number,
    clipName: string,
    startAtSec: number
  ) => Promise<void>;
  onSetKeyframe: (
    clipId: string,
    prop: KeyframeProp,
    localTimeSec: number,
    value: number,
    easing: EasingType
  ) => void;
  onRemoveKeyframe: (clipId: string, keyframeId: string) => void;
  onApplyTemplate: (template: ReelTemplate) => void;
  onApplyAutoReframe: (clipId: string, keyframes: ClipKeyframe[]) => void;
  onApplyBeatMarkers: (timesSec: number[], replaceExisting: boolean) => void;
  onSeekTimeline: (sec: number) => void;
  onError: (msg: string) => void;
}

export function PropertiesPanel({
  activeTab,
  onTabChange,
  project,
  playheadSec,
  selectedAsset,
  selectedClip,
  historyEntries,
  onUpdateSettings,
  onUpdateClip,
  onJumpHistory,
  onAddCaption,
  onUpdateCaption,
  onDeleteCaption,
  onImportCaptions,
  onUpdateCaptionStyle,
  onTrackVolumeChange,
  onToggleTrackMute,
  onUpdateAudioMix,
  onSaveVoiceover,
  onSetKeyframe,
  onRemoveKeyframe,
  onApplyTemplate,
  onApplyAutoReframe,
  onApplyBeatMarkers,
  onSeekTimeline,
  onError,
}: PropertiesPanelProps) {
  const { settings } = project;
  const [nameDraft, setNameDraft] = useState(settings.name);
  const [kfEasing, setKfEasing] = useState<EasingType>("ease-in-out");

  useEffect(() => {
    setNameDraft(settings.name);
  }, [settings.name]);

  const commitName = () => {
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== settings.name) {
      onUpdateSettings({ name: trimmed });
    } else {
      setNameDraft(settings.name);
    }
  };

  const patchTextData = (patch: Partial<TextOverlayData>, label = "Edit text style") => {
    if (!selectedClip) return;
    const base = selectedClip.textData ?? defaultTextOverlayData();
    onUpdateClip(selectedClip.id, { textData: { ...base, ...patch } }, label);
  };

  const patchColor = (patch: Partial<ColorFilterSettings>, label = "Adjust color") => {
    if (!selectedClip) return;
    const base = selectedClip.color ?? defaultColorFilterSettings();
    onUpdateClip(selectedClip.id, { color: { ...base, ...patch } }, label);
  };

  const clipAsset = selectedClip
    ? project.assets.find((a) => a.id === selectedClip.assetId) ?? null
    : null;
  const td =
    selectedClip?.clipType === "text"
      ? selectedClip.textData ?? defaultTextOverlayData()
      : null;
  const col = selectedClip?.color ?? defaultColorFilterSettings();
  const tr = selectedClip?.transform ?? defaultClipTransform();
  const trans = selectedClip?.transitionIn ?? { type: "none" as TransitionType, duration: 0.4 };
  const clipLocalTime = selectedClip
    ? Math.max(0, Math.min(getClipTimelineDuration(selectedClip), playheadSec - selectedClip.start))
    : 0;

  const keyBtn = (prop: KeyframeProp, val: number) => {
    if (!selectedClip) return null;
    const hasNear = (selectedClip.keyframes ?? []).some(
      (k) => k.prop === prop && Math.abs(k.time - clipLocalTime) < 0.05
    );
    return (
      <button
        type="button"
        title={`Keyframe ${prop} @ ${clipLocalTime.toFixed(1)}s (${kfEasing})`}
        onClick={() => onSetKeyframe(selectedClip.id, prop, clipLocalTime, val, kfEasing)}
        className={`p-0.5 rounded ${
          hasNear ? "text-amber-400" : "text-zinc-500 hover:text-amber-300"
        }`}
      >
        <Diamond className="w-3 h-3" />
      </button>
    );
  };

  return (
    <aside className="flex flex-col h-full min-h-0 bg-zinc-900 border-l border-zinc-800">
      <div className="border-b border-zinc-800 grid grid-cols-6 text-[10px] shrink-0">
        <button
          onClick={() => onTabChange("properties")}
          className={`py-2 px-1 flex items-center justify-center gap-0.5 font-medium border-b-2 ${
            activeTab === "properties"
              ? "border-blue-500 text-zinc-100 bg-zinc-900"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <SlidersHorizontal className="w-3 h-3" />
          Props
        </button>
        <button
          onClick={() => onTabChange("captions")}
          className={`py-2 px-1 flex items-center justify-center gap-0.5 font-medium border-b-2 ${
            activeTab === "captions"
              ? "border-sky-500 text-zinc-100 bg-zinc-900"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Captions className="w-3 h-3" />
          Caps ({(project.captions ?? []).length})
        </button>
        <button
          onClick={() => onTabChange("templates")}
          className={`py-2 px-1 flex items-center justify-center gap-0.5 font-medium border-b-2 ${
            activeTab === "templates"
              ? "border-amber-500 text-zinc-100 bg-zinc-900"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Sparkles className="w-3 h-3" />
          Tpls
        </button>
        <button
          onClick={() => onTabChange("audio")}
          className={`py-2 px-1 flex items-center justify-center gap-0.5 font-medium border-b-2 ${
            activeTab === "audio"
              ? "border-emerald-500 text-zinc-100 bg-zinc-900"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Mic className="w-3 h-3" />
          Audio
        </button>
        <button
          onClick={() => onTabChange("ai")}
          className={`py-2 px-1 flex items-center justify-center gap-0.5 font-medium border-b-2 ${
            activeTab === "ai"
              ? "border-pink-500 text-zinc-100 bg-zinc-900"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Wand2 className="w-3 h-3" />
          AI
        </button>
        <button
          onClick={() => onTabChange("history")}
          className={`py-2 px-1 flex items-center justify-center gap-0.5 font-medium border-b-2 ${
            activeTab === "history"
              ? "border-purple-500 text-zinc-100 bg-zinc-900"
              : "border-transparent text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <History className="w-3 h-3" />
          ({historyEntries.length})
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs min-h-0">
        {activeTab === "properties" && (
          <>
            <div className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Project Settings
              </h3>
              <label className="block space-y-1">
                <span className="text-zinc-400">Project Name</span>
                <input
                  type="text"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={commitName}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitName();
                  }}
                  className="w-full rounded bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-zinc-100 focus:outline-none focus:border-blue-500"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-zinc-400">Canvas Preset</span>
                <select
                  value={settings.preset}
                  onChange={(e) =>
                    onUpdateSettings({ preset: e.target.value as CanvasPresetId })
                  }
                  className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-zinc-100 focus:outline-none focus:border-blue-500"
                >
                  {(Object.keys(CANVAS_PRESETS) as CanvasPresetId[]).map((key) => (
                    <option key={key} value={key}>
                      {CANVAS_PRESETS[key].label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1">
                <span className="text-zinc-400 block">Frame Rate (Constant CFR)</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {SUPPORTED_FRAME_RATES.map((fps) => (
                    <button
                      key={fps}
                      onClick={() => onUpdateSettings({ fps })}
                      className={`py-1.5 rounded border font-mono ${
                        settings.fps === fps
                          ? "bg-blue-600 border-blue-500 text-white"
                          : "bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700"
                      }`}
                    >
                      {fps} fps
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {selectedClip && (
              <div className="pt-3 border-t border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    {td ? "Text / Title Overlay" : "Selected Clip"}
                  </h3>
                  {!td && clipAsset && clipAsset.type !== "audio" && (
                    <button
                      onClick={() =>
                        onUpdateClip(
                          selectedClip.id,
                          {
                            transform: computeFillFrameTransform(
                              tr,
                              clipAsset.width,
                              clipAsset.height,
                              settings.width,
                              settings.height
                            ),
                          },
                          `Fill ${settings.preset} frame`
                        )
                      }
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-blue-950/70 hover:bg-blue-900/70 text-blue-200 border border-blue-700/60 text-[10px]"
                      title={`Scale clip seamlessly to fill the ${settings.preset} canvas with no black bars`}
                    >
                      <Maximize2 className="w-3 h-3" />
                      Fill {settings.preset}
                    </button>
                  )}
                </div>

                {td && (
                  <div className="space-y-2 pb-2 border-b border-zinc-800/80">
                    <label className="block space-y-1">
                      <span className="text-zinc-400">Text (Hindi / English Supported)</span>
                      <textarea
                        rows={3}
                        value={td.text}
                        onChange={(e) => patchTextData({ text: e.target.value }, "Edit text content")}
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-zinc-100 resize-none focus:outline-none focus:border-purple-500"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-zinc-400">Bundled Font (OFL)</span>
                      <select
                        value={td.fontFamily}
                        onChange={(e) => patchTextData({ fontFamily: e.target.value })}
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 text-zinc-100"
                      >
                        {BUNDLED_FONT_FAMILIES.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-zinc-400">Size (px)</span>
                        <input
                          type="number"
                          min={16}
                          max={240}
                          value={td.fontSize}
                          onChange={(e) =>
                            patchTextData({ fontSize: Math.max(16, Number(e.target.value) || 48) })
                          }
                          className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Align</span>
                        <select
                          value={td.align}
                          onChange={(e) => patchTextData({ align: e.target.value as TextAlign })}
                          className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1"
                        >
                          <option value="left">Left</option>
                          <option value="center">Center</option>
                          <option value="right">Right</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Color</span>
                        <input
                          type="color"
                          value={td.color}
                          onChange={(e) => patchTextData({ color: e.target.value })}
                          className="w-full h-7 rounded bg-zinc-950 border border-zinc-700 p-0.5"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Outline Color</span>
                        <input
                          type="color"
                          value={td.outlineColor}
                          onChange={(e) => patchTextData({ outlineColor: e.target.value })}
                          className="w-full h-7 rounded bg-zinc-950 border border-zinc-700 p-0.5"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Outline Width</span>
                        <input
                          type="number"
                          min={0}
                          max={20}
                          value={td.outlineWidth}
                          onChange={(e) =>
                            patchTextData({ outlineWidth: Math.max(0, Number(e.target.value) || 0) })
                          }
                          className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Shadow Blur</span>
                        <input
                          type="number"
                          min={0}
                          max={40}
                          value={td.shadowBlur}
                          onChange={(e) =>
                            patchTextData({ shadowBlur: Math.max(0, Number(e.target.value) || 0) })
                          }
                          className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                        />
                      </label>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <label className="flex items-center gap-1.5 text-zinc-300">
                        <input
                          type="checkbox"
                          checked={td.bold}
                          onChange={(e) => patchTextData({ bold: e.target.checked })}
                          className="accent-purple-500"
                        />
                        Bold
                      </label>
                      <label className="flex items-center gap-1.5 text-zinc-300">
                        <input
                          type="checkbox"
                          checked={Boolean(td.bgColor)}
                          onChange={(e) =>
                            patchTextData({
                              bgColor: e.target.checked ? "rgba(0,0,0,0.65)" : "",
                            })
                          }
                          className="accent-purple-500"
                        />
                        Background Box
                      </label>
                    </div>
                  </div>
                )}

                {/* Speed, Pitch & Reverse */}
                {!td && (
                  <div className="p-2 rounded bg-zinc-950/80 border border-zinc-800 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-zinc-400">Speed ({selectedClip.speed}x)</span>
                        <input
                          type="number"
                          step={0.25}
                          min={0.25}
                          max={4}
                          value={selectedClip.speed}
                          onChange={(e) =>
                            onUpdateClip(
                              selectedClip.id,
                              { speed: Math.max(0.25, Math.min(4, Number(e.target.value) || 1)) },
                              "Change clip speed"
                            )
                          }
                          className="w-full rounded bg-zinc-900 border border-zinc-700 px-2 py-1 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">Speed Audio</span>
                        <select
                          value={selectedClip.audioPitchMode ?? "keep"}
                          onChange={(e) =>
                            onUpdateClip(
                              selectedClip.id,
                              { audioPitchMode: e.target.value as "keep" | "mute" },
                              "Change speed audio mode"
                            )
                          }
                          className="w-full rounded bg-zinc-900 border border-zinc-700 px-1.5 py-1"
                        >
                          <option value="keep">Keep Pitch</option>
                          <option value="mute">Mute Audio</option>
                        </select>
                      </label>
                    </div>

                    <div className="flex items-center justify-between">
                      <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedClip.reversed)}
                          onChange={(e) =>
                            onUpdateClip(
                              selectedClip.id,
                              { reversed: e.target.checked },
                              e.target.checked ? "Reverse clip" : "Unreverse clip"
                            )
                          }
                          className="accent-blue-500"
                        />
                        Reverse Playback
                      </label>
                      <div className="flex items-center gap-1">
                        {keyBtn("volume", selectedClip.volume)}
                        <span className="text-zinc-400">Vol</span>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={2}
                          value={selectedClip.volume}
                          onChange={(e) =>
                            onUpdateClip(
                              selectedClip.id,
                              { volume: Math.max(0, Number(e.target.value) || 0) },
                              "Change clip volume"
                            )
                          }
                          className="w-14 rounded bg-zinc-900 border border-zinc-700 px-1.5 py-0.5 font-mono"
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedClip.denoise)}
                        onChange={(e) =>
                          onUpdateClip(
                            selectedClip.id,
                            { denoise: e.target.checked },
                            e.target.checked ? "Enable RNNoise denoise" : "Disable RNNoise denoise"
                          )
                        }
                        className="accent-emerald-500"
                      />
                      Denoise Voice (RNNoise)
                    </label>
                  </div>
                )}

                {/* Transform + Crop + Flip + Keyframes */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-zinc-400">Transform & Keyframes</span>
                    <select
                      value={kfEasing}
                      onChange={(e) => setKfEasing(e.target.value as EasingType)}
                      title="Easing curve for new keyframes"
                      className="rounded bg-zinc-950 border border-zinc-700 px-1.5 py-0.5 text-[10px] text-amber-300"
                    >
                      <option value="linear">Linear</option>
                      <option value="ease-in">Ease In</option>
                      <option value="ease-out">Ease Out</option>
                      <option value="ease-in-out">Ease In-Out</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-zinc-400 flex items-center justify-between">
                        Pos X {keyBtn("x", tr.x)}
                      </span>
                      <input
                        type="number"
                        step={10}
                        value={tr.x}
                        onChange={(e) =>
                          onUpdateClip(
                            selectedClip.id,
                            { transform: { ...tr, x: Number(e.target.value) || 0 } },
                            "Move clip X"
                          )
                        }
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-zinc-400 flex items-center justify-between">
                        Pos Y {keyBtn("y", tr.y)}
                      </span>
                      <input
                        type="number"
                        step={10}
                        value={tr.y}
                        onChange={(e) =>
                          onUpdateClip(
                            selectedClip.id,
                            { transform: { ...tr, y: Number(e.target.value) || 0 } },
                            "Move clip Y"
                          )
                        }
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-zinc-400 flex items-center justify-between">
                        Zoom {keyBtn("scaleX", tr.scaleX)}
                      </span>
                      <input
                        type="number"
                        step={0.05}
                        min={0.1}
                        max={5}
                        value={tr.scaleX}
                        onChange={(e) => {
                          const s = Math.max(0.1, Number(e.target.value) || 1);
                          onUpdateClip(
                            selectedClip.id,
                            { transform: { ...tr, scaleX: s, scaleY: s } },
                            "Zoom clip"
                          );
                        }}
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-zinc-400 flex items-center justify-between">
                        Rotation {keyBtn("rotation", tr.rotation)}
                      </span>
                      <input
                        type="number"
                        step={5}
                        value={tr.rotation}
                        onChange={(e) =>
                          onUpdateClip(
                            selectedClip.id,
                            { transform: { ...tr, rotation: Number(e.target.value) || 0 } },
                            "Rotate clip"
                          )
                        }
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-zinc-400 flex items-center justify-between">
                        Opacity {keyBtn("opacity", tr.opacity)}
                      </span>
                      <input
                        type="number"
                        step={0.1}
                        min={0}
                        max={1}
                        value={tr.opacity}
                        onChange={(e) =>
                          onUpdateClip(
                            selectedClip.id,
                            {
                              transform: {
                                ...tr,
                                opacity: Math.min(1, Math.max(0, Number(e.target.value) || 0)),
                              },
                            },
                            "Change clip opacity"
                          )
                        }
                        className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                      />
                    </label>
                    <div className="flex items-end gap-1 pb-0.5">
                      <button
                        onClick={() =>
                          onUpdateClip(
                            selectedClip.id,
                            { transform: { ...tr, flipH: !tr.flipH } },
                            "Flip Horizontal"
                          )
                        }
                        className={`flex-1 py-1 rounded border flex items-center justify-center gap-1 ${
                          tr.flipH
                            ? "bg-blue-600/30 border-blue-500 text-blue-200"
                            : "bg-zinc-950 border-zinc-700 text-zinc-300"
                        }`}
                      >
                        <FlipHorizontal2 className="w-3 h-3" /> Flip H
                      </button>
                      <button
                        onClick={() =>
                          onUpdateClip(
                            selectedClip.id,
                            { transform: { ...tr, flipV: !tr.flipV } },
                            "Flip Vertical"
                          )
                        }
                        className={`flex-1 py-1 rounded border flex items-center justify-center gap-1 ${
                          tr.flipV
                            ? "bg-blue-600/30 border-blue-500 text-blue-200"
                            : "bg-zinc-950 border-zinc-700 text-zinc-300"
                        }`}
                      >
                        <FlipVertical2 className="w-3 h-3" /> Flip V
                      </button>
                    </div>
                  </div>

                  {!td && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1 text-[10px]">
                      {(
                        [
                          ["cropLeft", "Crop L"],
                          ["cropRight", "Crop R"],
                          ["cropTop", "Crop T"],
                          ["cropBottom", "Crop B"],
                        ] as const
                      ).map(([key, label]) => (
                        <label key={key} className="space-y-0.5">
                          <span className="text-zinc-400">
                            {label}: {Math.round((tr[key] ?? 0) * 100)}%
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={0.45}
                            step={0.01}
                            value={tr[key] ?? 0}
                            onChange={(e) =>
                              onUpdateClip(
                                selectedClip.id,
                                { transform: { ...tr, [key]: Number(e.target.value) } },
                                `Adjust ${label}`
                              )
                            }
                            className="w-full accent-blue-500"
                          />
                        </label>
                      ))}
                    </div>
                  )}

                  {(selectedClip.keyframes ?? []).length > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="text-[10px] text-amber-300 font-medium">
                        Keyframes ({selectedClip.keyframes!.length})
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {selectedClip.keyframes!.map((kf) => (
                          <span
                            key={kf.id}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/70 text-[10px] font-mono text-amber-200"
                          >
                            <button
                              onClick={() => onSeekTimeline(selectedClip.start + kf.time)}
                              className="hover:underline"
                            >
                              ◆ {kf.prop}={kf.value.toFixed(1)} @{kf.time.toFixed(1)}s
                            </button>
                            <button
                              onClick={() => onRemoveKeyframe(selectedClip.id, kf.id)}
                              className="text-amber-400 hover:text-red-400"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Fades & Entrance Transitions */}
                <div className="pt-2 border-t border-zinc-800/80 grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-zinc-400">Transition In</span>
                    <select
                      value={trans.type}
                      onChange={(e) =>
                        onUpdateClip(
                          selectedClip.id,
                          {
                            transitionIn: {
                              type: e.target.value as TransitionType,
                              duration: trans.duration || 0.4,
                            },
                          },
                          "Change entrance transition"
                        )
                      }
                      className="w-full rounded bg-zinc-950 border border-zinc-700 px-1.5 py-1"
                    >
                      <option value="none">None</option>
                      <option value="cross-dissolve">Cross Dissolve</option>
                      <option value="fade-black">Fade Through Black</option>
                      <option value="slide-left">Slide Left</option>
                      <option value="slide-right">Slide Right</option>
                      <option value="zoom-in">Zoom In</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Trans Dur (s)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0.1}
                      max={3}
                      disabled={trans.type === "none"}
                      value={trans.duration}
                      onChange={(e) =>
                        onUpdateClip(
                          selectedClip.id,
                          {
                            transitionIn: {
                              type: trans.type,
                              duration: Math.max(0.1, Number(e.target.value) || 0.4),
                            },
                          },
                          "Change transition duration"
                        )
                      }
                      className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono disabled:opacity-40"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Fade In (s)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      max={10}
                      value={selectedClip.fadeIn ?? 0}
                      onChange={(e) =>
                        onUpdateClip(
                          selectedClip.id,
                          { fadeIn: Math.max(0, Number(e.target.value) || 0) },
                          "Change clip fade in"
                        )
                      }
                      className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Fade Out (s)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      max={10}
                      value={selectedClip.fadeOut ?? 0}
                      onChange={(e) =>
                        onUpdateClip(
                          selectedClip.id,
                          { fadeOut: Math.max(0, Number(e.target.value) || 0) },
                          "Change clip fade out"
                        )
                      }
                      className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
                    />
                  </label>
                </div>

                {/* Color & Filters (Video / Image) */}
                {!td && (
                  <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                    <span className="text-[11px] font-semibold text-zinc-400 block">
                      Color & Filter Presets
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {(Object.keys(COLOR_PRESETS) as ColorPresetId[]).map((pid) => (
                        <button
                          key={pid}
                          onClick={() =>
                            patchColor(
                              { preset: pid, ...COLOR_PRESETS[pid].values },
                              `Apply filter ${COLOR_PRESETS[pid].label}`
                            )
                          }
                          className={`px-2 py-0.5 rounded border text-[10px] ${
                            col.preset === pid
                              ? "bg-purple-600/30 border-purple-500 text-purple-200 font-semibold"
                              : "bg-zinc-950 border-zinc-800 text-zinc-300"
                          }`}
                        >
                          {COLOR_PRESETS[pid].label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                      <label className="space-y-0.5">
                        <span className="text-zinc-400">
                          Brightness: {col.brightness.toFixed(2)}
                        </span>
                        <input
                          type="range"
                          min={-0.4}
                          max={0.4}
                          step={0.02}
                          value={col.brightness}
                          onChange={(e) =>
                            patchColor({ brightness: Number(e.target.value), preset: "none" })
                          }
                          className="w-full accent-purple-500"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-zinc-400">Contrast: {col.contrast.toFixed(2)}</span>
                        <input
                          type="range"
                          min={0.5}
                          max={1.8}
                          step={0.02}
                          value={col.contrast}
                          onChange={(e) =>
                            patchColor({ contrast: Number(e.target.value), preset: "none" })
                          }
                          className="w-full accent-purple-500"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-zinc-400">Saturation: {col.saturation.toFixed(2)}</span>
                        <input
                          type="range"
                          min={0}
                          max={2.2}
                          step={0.05}
                          value={col.saturation}
                          onChange={(e) =>
                            patchColor({ saturation: Number(e.target.value), preset: "none" })
                          }
                          className="w-full accent-purple-500"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-zinc-400">Temp: {col.temperature.toFixed(2)}</span>
                        <input
                          type="range"
                          min={-0.8}
                          max={0.8}
                          step={0.04}
                          value={col.temperature}
                          onChange={(e) =>
                            patchColor({ temperature: Number(e.target.value), preset: "none" })
                          }
                          className="w-full accent-amber-500"
                        />
                      </label>
                      <label className="space-y-0.5 col-span-2">
                        <span className="text-zinc-400">
                          Vignette: {Math.round(col.vignette * 100)}%
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={col.vignette}
                          onChange={(e) =>
                            patchColor({ vignette: Number(e.target.value), preset: "none" })
                          }
                          className="w-full accent-purple-500"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>
            )}

            {selectedAsset && (
              <div className="pt-3 border-t border-zinc-800 space-y-1.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Selected Asset
                </h3>
                <div className="text-zinc-200 font-medium break-all">{selectedAsset.name}</div>
                <div className="text-[11px] text-zinc-400 break-all">{selectedAsset.path}</div>
                <div className="text-[11px] font-mono text-zinc-400 space-y-0.5 pt-1">
                  <div>Type: {selectedAsset.type}</div>
                  <div>Duration: {selectedAsset.duration.toFixed(2)}s</div>
                  {selectedAsset.type === "video" && (
                    <div>
                      Video: {selectedAsset.width}×{selectedAsset.height} @ {selectedAsset.fps}fps
                      {selectedAsset.isVfr ? " (VFR)" : " (CFR)"}
                    </div>
                  )}
                  <div className="break-all">
                    Proxy: {selectedAsset.proxyPath ?? selectedAsset.proxyStatus}
                  </div>
                  <div>Hash: {selectedAsset.hash}</div>
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === "captions" && (
          <CaptionsPanel
            captions={project.captions ?? []}
            captionStyle={project.captionStyle}
            playheadSec={playheadSec}
            projectName={settings.name}
            onAddCaption={onAddCaption}
            onUpdateCaption={onUpdateCaption}
            onDeleteCaption={onDeleteCaption}
            onImportCaptions={onImportCaptions}
            onUpdateCaptionStyle={onUpdateCaptionStyle}
            onSeek={onSeekTimeline}
            onError={onError}
          />
        )}

        {activeTab === "templates" && (
          <TemplatesPanel
            project={project}
            onApplyTemplate={onApplyTemplate}
            onError={onError}
          />
        )}

        {activeTab === "audio" && (
          <AudioPanel
            tracks={project.tracks}
            audioMix={project.audioMix}
            playheadSec={playheadSec}
            onTrackVolumeChange={onTrackVolumeChange}
            onToggleTrackMute={onToggleTrackMute}
            onUpdateAudioMix={onUpdateAudioMix}
            onSaveVoiceover={onSaveVoiceover}
            onError={onError}
          />
        )}

        {activeTab === "ai" && (
          <AiPanel
            project={project}
            selectedClip={selectedClip}
            onImportCaptions={onImportCaptions}
            onUpdateClip={onUpdateClip}
            onApplyAutoReframe={onApplyAutoReframe}
            onApplyBeatMarkers={onApplyBeatMarkers}
            onError={onError}
          />
        )}

        {activeTab === "history" && (
          <div className="space-y-1">
            <button
              onClick={() => onJumpHistory(-1)}
              className={`w-full text-left px-2.5 py-1.5 rounded text-xs ${
                historyEntries.every((e) => e.isUndone)
                  ? "bg-blue-950/60 text-blue-200 border border-blue-800/70"
                  : "text-zinc-400 hover:bg-zinc-800"
              }`}
            >
              Initial State
            </button>
            {historyEntries.map((entry, idx) => (
              <button
                key={entry.id}
                onClick={() => onJumpHistory(idx)}
                className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition-colors ${
                  entry.isCurrent
                    ? "bg-blue-950/70 text-blue-100 border border-blue-700"
                    : entry.isUndone
                      ? "text-zinc-500 hover:bg-zinc-800/50"
                      : "text-zinc-200 hover:bg-zinc-800"
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
