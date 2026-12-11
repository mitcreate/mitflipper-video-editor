import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FolderOutput,
  X,
  XCircle,
} from "lucide-react";
import {
  CANVAS_PRESETS,
  CanvasPresetId,
  FrameRate,
  getProjectDuration,
  ProjectDocument,
} from "../model/project";
import { prepareExportOverlays } from "../engine/exportOverlays";
import {
  cancelProjectExport,
  EncoderProbeInfo,
  ExportOutcome,
  ExportProgressEvent,
  listenExportProgress,
  pickExportOutputPath,
  prepareExportWorkdir,
  startProjectExport,
} from "../services/tauriBridge";

interface ExportDialogProps {
  project: ProjectDocument;
  encoderInfo: EncoderProbeInfo | null;
  defaultEncoder?: string;
  onClose: () => void;
}

function formatEta(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "--";
  const rounded = Math.round(sec);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function ExportDialog({
  project,
  encoderInfo,
  defaultEncoder,
  onClose,
}: ExportDialogProps) {
  const [preset, setPreset] = useState<CanvasPresetId>(project.settings.preset);
  const [fps, setFps] = useState<FrameRate>(project.settings.fps);
  const [quality, setQuality] = useState<"high" | "standard" | "compact">("high");
  const [preferredEncoder, setPreferredEncoder] = useState<string>(defaultEncoder || "auto");
  const [outputPath, setOutputPath] = useState<string>("");

  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listenExportProgress((ev) => {
      setProgress(ev);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const dims = CANVAS_PRESETS[preset];
  const timelineDur = getProjectDuration(project);
  const safeStem =
    (project.settings.name || "export")
      .trim()
      .replace(/[<>:"/\\|?*]/g, "_")
      .replace(/\.+$/, "") || "export";

  const trimmedOutput = outputPath.trim().replace(/^["']|["']$/g, "");
  const needsAutoFilename =
    trimmedOutput.length > 0 && !/\.mp4$/i.test(trimmedOutput);

  const handleBrowse = async () => {
    const chosen = await pickExportOutputPath(safeStem);
    if (chosen) {
      setOutputPath(chosen);
    }
  };

  const handleStartExport = async () => {
    if (isExporting) return;
    if (timelineDur <= 0.05) {
      setExportError("Timeline is empty. Add clips or captions before exporting.");
      return;
    }

    let dest = outputPath.trim().replace(/^["']|["']$/g, "");
    if (!dest) {
      const chosen = await pickExportOutputPath(safeStem);
      if (!chosen) return;
      dest = chosen;
      setOutputPath(chosen);
    }

    setExportError(null);
    setOutcome(null);
    setIsExporting(true);
    setProgress({
      status: "preparing",
      progressPct: 0,
      speed: "",
      etaSec: null,
      encoder:
        preferredEncoder === "auto"
          ? encoderInfo?.activeEncoder ?? "detecting"
          : preferredEncoder,
      message: "Preparing text & caption layers from originals...",
    });

    try {
      const tempDir = await prepareExportWorkdir();
      const overlays = await prepareExportOverlays(
        project,
        dims.width,
        dims.height,
        tempDir
      );

      const res = await startProjectExport({
        project,
        width: dims.width,
        height: dims.height,
        fps,
        quality,
        outputPath: dest,
        preferredEncoder: preferredEncoder === "auto" ? null : preferredEncoder,
        tempDir,
        textOverlays: overlays.textOverlays,
        captionSegments: overlays.captionSegments,
        blankPngPath: overlays.blankPngPath,
      });

      setOutcome(res);
      if (res.outputPath) {
        setOutputPath(res.outputPath);
      }
    } catch (e) {
      setExportError(String(e));
    } finally {
      setIsExporting(false);
    }
  };

  const handleCancel = async () => {
    await cancelProjectExport().catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-lg bg-zinc-900 border border-zinc-700 shadow-2xl overflow-hidden text-xs">
        <div className="px-4 py-3 bg-zinc-950 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm text-zinc-100">
            <Download className="w-4 h-4 text-blue-400" />
            Export MP4 (Original Quality · Zero Watermark)
          </div>
          <button
            onClick={onClose}
            disabled={isExporting}
            className="text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
            title={isExporting ? "Cancel export before closing" : "Close"}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="space-y-1.5">
            <span className="text-zinc-400 block font-medium">Canvas & Resolution</span>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(CANVAS_PRESETS) as CanvasPresetId[]).map((key) => (
                <button
                  key={key}
                  disabled={isExporting}
                  onClick={() => setPreset(key)}
                  className={`py-2 px-2 rounded border text-center ${
                    preset === key
                      ? "bg-blue-600/20 border-blue-500 text-blue-200 font-semibold"
                      : "bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700"
                  }`}
                >
                  <div>{key}</div>
                  <div className="text-[10px] font-mono text-zinc-400">
                    {CANVAS_PRESETS[key].width}×{CANVAS_PRESETS[key].height}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <span className="text-zinc-400 block font-medium">Frame Rate</span>
              <div className="grid grid-cols-3 gap-1.5">
                {([30, 60, 24] as FrameRate[]).map((rate) => (
                  <button
                    key={rate}
                    disabled={isExporting}
                    onClick={() => setFps(rate)}
                    className={`py-1.5 rounded border font-mono ${
                      fps === rate
                        ? "bg-blue-600 border-blue-500 text-white"
                        : "bg-zinc-950 border-zinc-800 text-zinc-300"
                    }`}
                  >
                    {rate} fps
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-zinc-400 block font-medium">Bitrate / Quality</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["high", "High"],
                    ["standard", "Standard"],
                    ["compact", "Compact"],
                  ] as const
                ).map(([q, label]) => (
                  <button
                    key={q}
                    disabled={isExporting}
                    onClick={() => setQuality(q)}
                    className={`py-1.5 rounded border ${
                      quality === q
                        ? "bg-emerald-600/25 border-emerald-500 text-emerald-200 font-semibold"
                        : "bg-zinc-950 border-zinc-800 text-zinc-300"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-zinc-400 font-medium flex items-center gap-1">
                <Cpu className="w-3.5 h-3.5 text-blue-400" />
                Hardware / LGPL Encoder
              </span>
              <select
                disabled={isExporting}
                value={preferredEncoder}
                onChange={(e) => setPreferredEncoder(e.target.value)}
                className="w-full rounded bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-zinc-100"
              >
                <option value="auto">
                  Auto ({encoderInfo?.activeEncoder ?? "best available"})
                </option>
                {(encoderInfo?.workingEncoders ?? []).map((enc) => (
                  <option key={enc} value={enc}>
                    {enc}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1">
              <span className="text-zinc-400 font-medium block">Format & Timeline</span>
              <div className="rounded bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 font-mono text-[11px] text-zinc-300">
                MP4 (H.264 + AAC) · {timelineDur.toFixed(1)}s
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-zinc-400 font-medium block">Output File</span>
            <div className="flex gap-2">
              <input
                type="text"
                disabled={isExporting}
                value={outputPath}
                onChange={(e) => setOutputPath(e.target.value)}
                placeholder="Choose destination .mp4 path..."
                className="flex-1 rounded bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-zinc-100 font-mono text-[11px]"
              />
              <button
                disabled={isExporting}
                onClick={() => void handleBrowse()}
                className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1.5 shrink-0"
              >
                <FolderOutput className="w-3.5 h-3.5" />
                Browse
              </button>
            </div>
            {needsAutoFilename && (
              <div className="text-[10px] text-amber-300/90 font-mono">
                Folder / missing .mp4 detected — will auto-save as an .mp4 file ({safeStem}.mp4 inside folder if directory).
              </div>
            )}
          </div>

          {progress && (
            <div className="p-3 rounded bg-zinc-950 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-zinc-200 flex items-center gap-1.5">
                  <span className="px-1.5 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-800 font-mono">
                    {progress.encoder || "init"}
                  </span>
                  {progress.message ?? (isExporting ? "Rendering from original files..." : progress.status)}
                </span>
                <span className="font-mono text-zinc-300">
                  {progress.progressPct.toFixed(1)}%
                </span>
              </div>
              <div className="w-full h-2.5 bg-zinc-900 rounded overflow-hidden border border-zinc-800">
                <div
                  className={`h-full transition-all duration-150 ${
                    progress.status === "error"
                      ? "bg-red-500"
                      : progress.status === "completed"
                        ? "bg-emerald-500"
                        : "bg-blue-500"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, progress.progressPct))}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
                <span>Speed: {progress.speed || "--"}</span>
                <span>Time left: {formatEta(progress.etaSec)}</span>
              </div>
            </div>
          )}

          {outcome && (
            <div className="p-3 rounded bg-emerald-950/50 border border-emerald-700/70 space-y-1 text-emerald-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                Export Complete ({outcome.elapsedSec.toFixed(1)}s · Encoder: {outcome.encoderUsed})
              </div>
              <div className="font-mono text-[10px] text-emerald-300/90 break-all">
                Saved to: {outcome.outputPath}
              </div>
              {outcome.fallbackNotes.length > 0 && (
                <div className="text-[10px] text-amber-300 pt-1">
                  Notes: {outcome.fallbackNotes.join(" ")}
                </div>
              )}
            </div>
          )}

          {exportError && (
            <div className="p-3 rounded bg-red-950/70 border border-red-700/80 text-red-200 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="w-4 h-4 text-red-400" />
                Export Failed
              </div>
              <div className="text-[11px] break-words">{exportError}</div>
            </div>
          )}
        </div>

        <div className="px-4 py-3 bg-zinc-950 border-t border-zinc-800 flex items-center justify-between">
          <span className="text-[10px] text-zinc-500">
            Background encode keeps editor responsive · Never watermarked
          </span>
          <div className="flex items-center gap-2">
            {isExporting ? (
              <button
                onClick={() => void handleCancel()}
                className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white font-medium flex items-center gap-1.5"
              >
                <XCircle className="w-3.5 h-3.5" />
                Cancel Export
              </button>
            ) : (
              <>
                <button
                  onClick={onClose}
                  className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
                >
                  Close
                </button>
                <button
                  onClick={() => void handleStartExport()}
                  className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export MP4
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
