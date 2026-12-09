import { useEffect, useState } from "react";
import {
  AudioWaveform,
  Captions,
  Cpu,
  Download,
  Loader2,
  ScanFace,
  ShieldCheck,
  Trash2,
  VolumeX,
  X,
} from "lucide-react";
import {
  Asset,
  CaptionCue,
  Clip,
  ClipKeyframe,
  generateId,
  ProjectDocument,
} from "../model/project";
import {
  containsDevanagari,
  transliterateDevanagariToHinglish,
} from "../model/transliterate";
import {
  AiDownloadProgressEvent,
  AiJobProgressEvent,
  AiModelSpec,
  aiAutoReframeClip,
  aiDetectBeats,
  aiTranscribeClip,
  cancelAiDownload,
  cancelAiJob,
  deleteAiModel,
  downloadAiModel,
  listAiModels,
  listenAiDownloadProgress,
  listenAiJobProgress,
} from "../services/tauriBridge";

interface AiPanelProps {
  project: ProjectDocument;
  selectedClip: Clip | null;
  onImportCaptions: (cues: CaptionCue[], replaceExisting: boolean) => void;
  onUpdateClip: (clipId: string, patch: Partial<Clip>, label?: string) => void;
  onApplyAutoReframe: (clipId: string, keyframes: ClipKeyframe[]) => void;
  onApplyBeatMarkers: (timesSec: number[], replaceExisting: boolean) => void;
  onError: (msg: string) => void;
}

export function AiPanel({
  project,
  selectedClip,
  onImportCaptions,
  onUpdateClip,
  onApplyAutoReframe,
  onApplyBeatMarkers,
  onError,
}: AiPanelProps) {
  const [models, setModels] = useState<AiModelSpec[]>([]);
  const [dlProgress, setDlProgress] = useState<AiDownloadProgressEvent | null>(null);
  const [jobProgress, setJobProgress] = useState<AiJobProgressEvent | null>(null);

  const [whisperModelId, setWhisperModelId] = useState("whisper-base-q5");
  const [language, setLanguage] = useState<"hi" | "en" | "auto">("auto");
  const [scriptMode, setScriptMode] = useState<"devanagari" | "hinglish">("devanagari");
  const [useVad, setUseVad] = useState(true);
  const [replaceCaptions, setReplaceCaptions] = useState(true);
  const [lastStats, setLastStats] = useState<string | null>(null);

  const refreshModels = async () => {
    try {
      const list = await listAiModels();
      setModels(list);
      const firstInstalled = list.find((m) => m.category === "whisper" && m.installed);
      if (firstInstalled) {
        setWhisperModelId((prev) =>
          list.some((m) => m.id === prev && m.installed) ? prev : firstInstalled.id
        );
      }
    } catch (e) {
      onError(String(e));
    }
  };

  useEffect(() => {
    void refreshModels();
    const p1 = listenAiDownloadProgress((ev) => {
      setDlProgress(ev);
      if (ev.status === "completed" || ev.status === "cancelled" || ev.status === "error") {
        void refreshModels();
      }
    });
    const p2 = listenAiJobProgress((ev) => {
      setJobProgress(ev);
    });
    return () => {
      void p1.then((u) => u());
      void p2.then((u) => u());
    };
  }, []);

  const assetsById = new Map(project.assets.map((a) => [a.id, a]));
  const selectedAsset: Asset | null =
    selectedClip && selectedClip.clipType !== "text"
      ? assetsById.get(selectedClip.assetId) ?? null
      : null;

  // Find candidate clip for audio/video operations cleanly
  const firstAudioSourceClip =
    selectedClip && selectedAsset && (selectedAsset.hasAudio || selectedAsset.type === "audio")
      ? selectedClip
      : project.tracks
          .flatMap((t) => t.clips)
          .find((c) => {
            const a = assetsById.get(c.assetId);
            return a && (a.hasAudio || a.type === "audio");
          }) ?? null;

  const firstVideoClip =
    selectedClip && selectedAsset?.type === "video"
      ? selectedClip
      : project.tracks
          .filter((t) => t.kind === "video")
          .flatMap((t) => t.clips)
          .find((c) => assetsById.get(c.assetId)?.type === "video") ?? null;

  const isBusy =
    dlProgress?.status === "downloading" || jobProgress?.status === "running";

  const handleDownload = async (modelId: string) => {
    try {
      setLastStats(null);
      await downloadAiModel(modelId);
      await refreshModels();
    } catch (e) {
      const msg = String(e);
      if (!msg.includes("cancelled")) onError(msg);
    }
  };

  const handleTranscribe = async () => {
    const clip = firstAudioSourceClip;
    const asset = clip ? assetsById.get(clip.assetId) : null;
    if (!clip || !asset) {
      onError("Import a video/audio clip onto the timeline first.");
      return;
    }
    const spec = models.find((m) => m.id === whisperModelId);
    if (!spec?.installed) {
      onError(`Download ${spec?.name ?? whisperModelId} first using the Model Manager below.`);
      return;
    }

    try {
      setJobProgress({
        job: "captions",
        pct: 5,
        status: "running",
        message: "Preparing 16 kHz audio for Whisper...",
      });
      const res = await aiTranscribeClip({
        sourcePath: asset.path,
        inSec: clip.in,
        outSec: clip.out,
        clipStartSec: clip.start,
        clipSpeed: clip.speed,
        modelId: whisperModelId,
        language,
        useVad,
      });

      const cues: CaptionCue[] = res.segments.map((seg) => {
        const raw = seg.text;
        const formatted =
          scriptMode === "hinglish" && containsDevanagari(raw)
            ? transliterateDevanagariToHinglish(raw)
            : raw;
        return {
          id: generateId("cap"),
          start: seg.startSec,
          end: seg.endSec,
          text: formatted,
          originalText: raw,
        };
      });

      if (cues.length > 0) {
        onImportCaptions(cues, replaceCaptions);
      }
      setLastStats(
        `Whisper (${res.modelId}): ${res.segments.length} lines in ${(res.elapsedMs / 1000).toFixed(1)}s · ${res.realtimeFactor}x RT · VAD: ${res.vadMode}` +
          (res.skippedPureSilence ? " (silent clip skipped)" : "")
      );
    } catch (e) {
      const msg = String(e);
      if (!msg.includes("Cancelled")) onError(msg);
    }
  };

  const handleSwitchExistingCaptionScript = (mode: "devanagari" | "hinglish") => {
    setScriptMode(mode);
    const existing = project.captions ?? [];
    if (existing.length === 0) return;
    const converted: CaptionCue[] = existing.map((c) => {
      const orig = c.originalText ?? c.text;
      return {
        ...c,
        originalText: orig,
        text:
          mode === "hinglish"
            ? transliterateDevanagariToHinglish(orig)
            : orig,
      };
    });
    onImportCaptions(converted, true);
  };

  const handleAutoReframe = async () => {
    const clip = firstVideoClip;
    const asset = clip ? assetsById.get(clip.assetId) : null;
    if (!clip || !asset || asset.type !== "video") {
      onError("Select a video clip on the timeline first.");
      return;
    }

    try {
      setJobProgress({
        job: "reframe",
        pct: 10,
        status: "running",
        message: "Scanning frames for faces/subject...",
      });
      const res = await aiAutoReframeClip({
        sourcePath: asset.path,
        srcW: asset.width || 1920,
        srcH: asset.height || 1080,
        targetW: project.settings.width,
        targetH: project.settings.height,
        inSec: clip.in,
        outSec: clip.out,
        clipSpeed: clip.speed,
      });

      const kfs: ClipKeyframe[] = [];
      for (const pt of res.points) {
        kfs.push({
          id: generateId("kf"),
          prop: "x",
          time: pt.timeSec,
          value: pt.x,
          easing: "ease-in-out",
        });
      }
      if (res.points.length > 0) {
        kfs.push({
          id: generateId("kf"),
          prop: "scaleX",
          time: 0,
          value: res.points[0].scaleX,
          easing: "linear",
        });
        kfs.push({
          id: generateId("kf"),
          prop: "scaleY",
          time: 0,
          value: res.points[0].scaleY,
          easing: "linear",
        });
      }
      onApplyAutoReframe(clip.id, kfs);
      setLastStats(
        `Auto Reframe (${res.method}): ${res.points.length} pan keyframes from ${res.framesAnalyzed} frames (${res.facesDetected} face detections) in ${res.elapsedMs}ms.`
      );
    } catch (e) {
      const msg = String(e);
      if (!msg.includes("Cancelled")) onError(msg);
    }
  };

  const handleDetectBeats = async () => {
    const clip = firstAudioSourceClip;
    const asset = clip ? assetsById.get(clip.assetId) : null;
    if (!clip || !asset) {
      onError("Select a music or video clip with audio first.");
      return;
    }

    try {
      setJobProgress({
        job: "beats",
        pct: 10,
        status: "running",
        message: "Detecting rhythmic transients...",
      });
      const res = await aiDetectBeats({
        sourcePath: asset.path,
        inSec: clip.in,
        outSec: clip.out,
        clipStartSec: clip.start,
        clipSpeed: clip.speed,
      });
      onApplyBeatMarkers(res.beatTimesSec, true);
      setLastStats(
        `Beats: ${res.beatTimesSec.length} markers (~${res.estimatedBpm} BPM) placed in ${res.elapsedMs}ms.`
      );
    } catch (e) {
      const msg = String(e);
      if (!msg.includes("Cancelled")) onError(msg);
    }
  };

  const rnnoiseModel = models.find((m) => m.id === "rnnoise-bd");
  const haarModel = models.find((m) => m.id === "haar-face-alt2");
  const selectedWhisper = models.find((m) => m.id === whisperModelId);

  return (
    <div className="space-y-4 text-xs">
      <div className="p-2 rounded bg-zinc-950 border border-zinc-800 flex items-start gap-2">
        <Cpu className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <div className="font-semibold text-zinc-200">
            100% Offline AI Tools (8 GB Laptop Tuned)
          </div>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Runs locally at low CPU priority with 2 threads after optional on-demand model downloads.
          </p>
        </div>
      </div>

      {/* Progress / Status Banner */}
      {dlProgress && dlProgress.status === "downloading" && (
        <div className="p-2.5 rounded bg-blue-950/40 border border-blue-800/70 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-blue-200">
            <span className="flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Downloading {dlProgress.modelId}... {dlProgress.pct.toFixed(0)}%
            </span>
            <button
              onClick={() => void cancelAiDownload()}
              className="px-1.5 py-0.5 rounded bg-rose-900/70 hover:bg-rose-800 text-rose-100 text-[10px]"
            >
              Cancel
            </button>
          </div>
          <div className="h-1.5 bg-zinc-900 rounded overflow-hidden">
            <div
              className="h-full bg-blue-500 transition-all"
              style={{ width: `${dlProgress.pct}%` }}
            />
          </div>
        </div>
      )}

      {jobProgress && jobProgress.status === "running" && (
        <div className="p-2.5 rounded bg-amber-950/40 border border-amber-800/70 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-amber-200">
            <span className="flex items-center gap-1.5 truncate">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">{jobProgress.message}</span>
            </span>
            <button
              onClick={() => void cancelAiJob()}
              className="p-1 rounded bg-rose-900/70 hover:bg-rose-800 text-rose-100 shrink-0"
              title="Cancel AI Task"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          <div className="h-1.5 bg-zinc-900 rounded overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all"
              style={{ width: `${jobProgress.pct}%` }}
            />
          </div>
        </div>
      )}

      {lastStats && (
        <div className="p-2 rounded bg-emerald-950/40 border border-emerald-800/60 text-[11px] text-emerald-200">
          {lastStats}
        </div>
      )}

      {/* 1. Auto Captions */}
      <section className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
            <Captions className="w-3.5 h-3.5 text-sky-400" />
            1. Auto Captions (whisper.cpp)
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-zinc-400 text-[11px]">Whisper Model</span>
            <select
              value={whisperModelId}
              onChange={(e) => setWhisperModelId(e.target.value)}
              className="w-full rounded bg-zinc-900 border border-zinc-700 px-1.5 py-1 text-[11px]"
            >
              {models
                .filter((m) => m.category === "whisper")
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.sizeLabel}){m.installed ? " ✓" : ""}
                  </option>
                ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-zinc-400 text-[11px]">Spoken Language</span>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as "hi" | "en" | "auto")}
              className="w-full rounded bg-zinc-900 border border-zinc-700 px-1.5 py-1 text-[11px]"
            >
              <option value="hi">Hindi (हिन्दी)</option>
              <option value="en">English</option>
              <option value="auto">Auto-Detect (Hinglish)</option>
            </select>
          </label>
        </div>

        <div className="space-y-1">
          <span className="text-zinc-400 text-[11px] block">Output Caption Script</span>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              onClick={() => handleSwitchExistingCaptionScript("devanagari")}
              className={`py-1 px-2 rounded border text-[11px] ${
                scriptMode === "devanagari"
                  ? "bg-sky-600/30 border-sky-500 text-sky-100 font-medium"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}
            >
              Devanagari (हिन्दी)
            </button>
            <button
              onClick={() => handleSwitchExistingCaptionScript("hinglish")}
              className={`py-1 px-2 rounded border text-[11px] ${
                scriptMode === "hinglish"
                  ? "bg-sky-600/30 border-sky-500 text-sky-100 font-medium"
                  : "bg-zinc-900 border-zinc-800 text-zinc-400"
              }`}
            >
              Roman (Hinglish)
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] text-zinc-300">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={useVad}
              onChange={(e) => setUseVad(e.target.checked)}
              className="accent-sky-500"
            />
            VAD Skip Silence
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={replaceCaptions}
              onChange={(e) => setReplaceCaptions(e.target.checked)}
              className="accent-sky-500"
            />
            Replace Track
          </label>
        </div>

        <button
          disabled={isBusy || !firstAudioSourceClip || !selectedWhisper?.installed}
          onClick={() => void handleTranscribe()}
          className="w-full py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-45 text-white font-medium"
        >
          {selectedWhisper?.installed
            ? "Generate Editable Captions"
            : `Download ${selectedWhisper?.name ?? "Model"} Below First`}
        </button>
      </section>

      {/* 2. Voice Noise Reduction (RNNoise) */}
      <section className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
            <VolumeX className="w-3.5 h-3.5 text-emerald-400" />
            2. Voice Noise Reduction (RNNoise)
          </span>
          {rnnoiseModel && !rnnoiseModel.installed && (
            <button
              disabled={isBusy}
              onClick={() => void handleDownload(rnnoiseModel.id)}
              className="px-2 py-0.5 rounded bg-emerald-700 hover:bg-emerald-600 text-[10px] text-white"
            >
              Get {rnnoiseModel.sizeLabel}
            </button>
          )}
        </div>
        {firstAudioSourceClip ? (
          <label className="flex items-center justify-between p-2 rounded bg-zinc-900 border border-zinc-800 cursor-pointer">
            <span className="text-zinc-300">
              Denoise Selected/Voice Clip (Preview & Export)
            </span>
            <input
              type="checkbox"
              checked={Boolean((selectedClip ?? firstAudioSourceClip).denoise)}
              onChange={(e) =>
                onUpdateClip(
                  (selectedClip ?? firstAudioSourceClip).id,
                  { denoise: e.target.checked },
                  e.target.checked ? "Enable RNNoise denoise" : "Disable RNNoise denoise"
                )
              }
              className="accent-emerald-500"
            />
          </label>
        ) : (
          <div className="text-[11px] text-zinc-500">Select an audio/video clip to toggle denoise.</div>
        )}
      </section>

      {/* 3. Auto Reframe + Beat Detection */}
      <div className="grid grid-cols-1 gap-2.5">
        <section className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
              <ScanFace className="w-3.5 h-3.5 text-amber-400" />
              3. Auto Reframe 16:9 → 9:16
            </span>
            {haarModel && !haarModel.installed && (
              <button
                disabled={isBusy}
                onClick={() => void handleDownload(haarModel.id)}
                className="px-2 py-0.5 rounded bg-amber-700 hover:bg-amber-600 text-[10px] text-white"
              >
                Get {haarModel.sizeLabel}
              </button>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            Tracks speaker face across wide clips and creates editable pan X keyframes.
          </p>
          <button
            disabled={isBusy || !firstVideoClip}
            onClick={() => void handleAutoReframe()}
            className="w-full py-1.5 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-45 text-white font-medium"
          >
            Auto Reframe to {project.settings.preset} Keyframes
          </button>
        </section>

        <section className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
              <AudioWaveform className="w-3.5 h-3.5 text-purple-400" />
              4. Beat Detection Markers
            </span>
          </div>
          <button
            disabled={isBusy || !firstAudioSourceClip}
            onClick={() => void handleDetectBeats()}
            className="w-full py-1.5 rounded bg-purple-600 hover:bg-purple-500 disabled:opacity-45 text-white font-medium"
          >
            Detect Music Beats → Timeline Markers
          </button>
        </section>
      </div>

      {/* Explicit Roadmap Exclusion Note */}
      <div className="p-2 rounded bg-zinc-950/60 border border-zinc-800 text-[11px] text-zinc-500">
        Note: AI Background Removal is intentionally reserved for a future release to stay strictly within 8 GB RAM headroom.
      </div>

      {/* Model Manager (Shows exact sizes BEFORE downloading!) */}
      <section className="pt-2 border-t border-zinc-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            On-Demand Offline Models
          </span>
        </div>
        <div className="space-y-1.5">
          {models.map((m) => (
            <div
              key={m.id}
              className="p-2 rounded bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-zinc-200 font-medium">
                  <span className="truncate">{m.name}</span>
                  <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                    {m.sizeLabel}
                  </span>
                  {m.recommended8gb && (
                    <span title="8 GB RAM Friendly" className="shrink-0">
                      <ShieldCheck className="w-3 h-3 text-emerald-400" />
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-zinc-500 truncate">{m.description}</div>
              </div>
              {m.installed ? (
                <button
                  disabled={isBusy}
                  onClick={() => void deleteAiModel(m.id).then(refreshModels)}
                  className="p-1.5 rounded bg-zinc-900 hover:bg-rose-950/70 text-zinc-400 hover:text-rose-300 border border-zinc-800 shrink-0"
                  title="Delete downloaded model"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  disabled={isBusy}
                  onClick={() => void handleDownload(m.id)}
                  className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-[10px] font-medium flex items-center gap-1 shrink-0"
                >
                  <Download className="w-3 h-3" />
                  {m.sizeLabel}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
