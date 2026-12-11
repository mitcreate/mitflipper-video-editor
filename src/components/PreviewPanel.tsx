import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Monitor,
  Pause,
  Play,
  Rewind,
  Shield,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { parseTimecodeInput } from "../model/timelineOps";
import { AudioPlaybackEngine } from "../engine/audioEngine";
import {
  DraftModeSetting,
  PreviewQualityMode,
  resolveActiveVideoLayers,
} from "../engine/timelinePlayback";
import {
  CompositorTelemetry,
  VideoCompositorEngine,
} from "../engine/videoCompositor";
import {
  Asset,
  createNewProject,
  defaultClipTransform,
  ProjectDocument,
} from "../model/project";
import { SystemMetrics } from "../services/tauriBridge";
import { PerformanceOverlay } from "./PerformanceOverlay";

interface PreviewPanelProps {
  project: ProjectDocument;
  selectedAsset: Asset | null;
  audioEngine: AudioPlaybackEngine;
  playheadSec: number;
  projectDurationSec: number;
  isPlaying: boolean;
  shuttleRate: number;
  missingAssetIds: Set<string>;
  hasTimelineClips: boolean;
  metrics: SystemMetrics | null;
  masterVolume: number;
  onMasterVolumeChange: (vol: number) => void;
  quality: PreviewQualityMode;
  onQualityChange: (q: PreviewQualityMode) => void;
  draftMode: DraftModeSetting;
  onDraftModeChange: (d: DraftModeSetting) => void;
  showPerfOverlay: boolean;
  onTogglePerfOverlay: () => void;
  onTogglePlay: () => void;
  onStepFrame: (deltaFrames: number) => void;
  onSeekTimeline: (sec: number) => void;
  onSeekBySeconds?: (deltaSec: number) => void;
  onJumpEditPoint?: (dir: -1 | 1) => void;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00.0";
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

export function PreviewPanel({
  project,
  selectedAsset,
  audioEngine,
  playheadSec,
  projectDurationSec,
  isPlaying,
  shuttleRate,
  missingAssetIds,
  hasTimelineClips,
  metrics,
  masterVolume,
  onMasterVolumeChange,
  quality,
  onQualityChange,
  draftMode,
  onDraftModeChange,
  showPerfOverlay,
  onTogglePerfOverlay,
  onTogglePlay,
  onStepFrame,
  onSeekTimeline,
  onSeekBySeconds,
  onJumpEditPoint,
}: PreviewPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositorRef = useRef<VideoCompositorEngine | null>(null);

  if (!compositorRef.current) {
    compositorRef.current = new VideoCompositorEngine();
  }

  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({
    w: 320,
    h: 180,
  });
  const [safeAreaOn, setSafeAreaOn] = useState(true);
  const [audioLevel, setAudioLevel] = useState(0);
  const [editingTimecode, setEditingTimecode] = useState(false);
  const [timecodeDraft, setTimecodeDraft] = useState("");
  const [telemetry, setTelemetry] = useState<CompositorTelemetry>({
    fps: 0,
    targetFps: project.settings.fps,
    droppedFrames: 0,
    activeDecoders: 0,
    draftScale: 1,
    quality,
    draftSetting: draftMode,
    decodeMode: "idle",
    seekLatencyMs: 0,
    sliceCacheMb: 0,
  });

  useEffect(() => {
    const comp = compositorRef.current;
    return () => {
      comp?.dispose();
    };
  }, []);

  useEffect(() => {
    compositorRef.current?.setQuality(quality);
  }, [quality]);

  useEffect(() => {
    compositorRef.current?.setDraftSetting(draftMode);
  }, [draftMode]);

  useEffect(() => {
    if (isPlaying) {
      compositorRef.current?.resetPlaybackStats();
    }
  }, [isPlaying]);

  // Responsive canvas preview stage fit preserving project aspect ratio
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const updateSize = () => {
      const availW = Math.max(120, el.clientWidth - 24);
      const availH = Math.max(100, el.clientHeight - 24);
      const targetRatio = project.settings.width / project.settings.height;
      let w = availW;
      let h = w / targetRatio;
      if (h > availH) {
        h = availH;
        w = h * targetRatio;
      }
      setBoxSize({ w: Math.floor(w), h: Math.floor(h) });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.settings.width, project.settings.height]);

  // If timeline is empty but an asset is selected in MediaBin, build a transient preview doc
  const effectiveDoc = useMemo(() => {
    if (hasTimelineClips || !selectedAsset || selectedAsset.type === "audio") {
      return project;
    }
    const temp = createNewProject(
      project.settings.name,
      project.settings.preset,
      project.settings.fps
    );
    temp.assets = [selectedAsset];
    const v1 = temp.tracks.find((t) => t.id === "v1")!;
    v1.clips = [
      {
        id: "__bin_preview__",
        assetId: selectedAsset.id,
        in: 0,
        out: Math.max(0.5, selectedAsset.duration || 5),
        start: 0,
        speed: 1,
        volume: 1,
        transform: defaultClipTransform(),
        effects: [],
      },
    ];
    return temp;
  }, [project, hasTimelineClips, selectedAsset]);

  // Keep latest render context refs for direct master-clock rAF playback loop
  const renderCtxRef = useRef({
    effectiveDoc,
    canScrubPreview: hasTimelineClips || Boolean(selectedAsset && selectedAsset.type !== "audio"),
    missingAssetIds,
    safeAreaOn,
    shuttleRate,
  });
  renderCtxRef.current = {
    effectiveDoc,
    canScrubPreview: hasTimelineClips || Boolean(selectedAsset && selectedAsset.type !== "audio"),
    missingAssetIds,
    safeAreaOn,
    shuttleRate,
  };

  // Synchronous quality / draft sync before any effect runs
  compositorRef.current.setQuality(quality);
  compositorRef.current.setDraftSetting(draftMode);

  // Direct AudioContext-clock driven rAF video playback loop (zero React re-render lag)
  useEffect(() => {
    if (!isPlaying) return;
    const canvas = canvasRef.current;
    const comp = compositorRef.current;
    if (!canvas || !comp) return;

    let stopped = false;
    let rafId = 0;
    let lastBucket = -1;
    let lastTelemetryPushMs = 0;

    const tick = () => {
      if (stopped) return;
      const {
        effectiveDoc: doc,
        canScrubPreview,
        missingAssetIds: missing,
        safeAreaOn: safe,
        shuttleRate: rate,
      } = renderCtxRef.current;
      const t = canScrubPreview ? audioEngine.getMasterTimelineTime() : 0;
      const fps = Math.max(1, doc.settings.fps);
      const bucket = Math.floor(t * fps);

      if (bucket !== lastBucket) {
        lastBucket = bucket;
        void comp.renderFrame(canvas, doc, t, true, missing, safe, rate).then((telem) => {
          if (stopped) return;
          const now = performance.now();
          if (now - lastTelemetryPushMs >= 350) {
            lastTelemetryPushMs = now;
            setTelemetry(telem);
          }
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
    };
  }, [isPlaying, audioEngine, quality, draftMode]);

  // Immediate exact-frame render when paused, scrubbing, stepping, or editing properties
  useEffect(() => {
    if (isPlaying) return;
    const canvas = canvasRef.current;
    const comp = compositorRef.current;
    if (!canvas || !comp) return;

    let cancelled = false;
    const renderTime =
      hasTimelineClips || (selectedAsset && selectedAsset.type !== "audio")
        ? playheadSec
        : 0;

    void comp
      .renderFrame(
        canvas,
        effectiveDoc,
        renderTime,
        false,
        missingAssetIds,
        safeAreaOn
      )
      .then((t) => {
        if (!cancelled) {
          setTelemetry(t);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    effectiveDoc,
    hasTimelineClips,
    selectedAsset,
    playheadSec,
    isPlaying,
    missingAssetIds,
    safeAreaOn,
    quality,
    draftMode,
  ]);

  // Poll live Web Audio master analyser level for VU meter
  useEffect(() => {
    if (!isPlaying || shuttleRate <= 0) {
      setAudioLevel(0);
      return;
    }
    let raf = 0;
    const sample = () => {
      setAudioLevel(audioEngine.getMeterLevel());
      raf = requestAnimationFrame(sample);
    };
    raf = requestAnimationFrame(sample);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, shuttleRate, audioEngine]);

  const activeLayers = useMemo(
    () => resolveActiveVideoLayers(project, playheadSec),
    [project, playheadSec]
  );
  const inGap = hasTimelineClips && activeLayers.length === 0;
  const anyMissing = activeLayers.some((l) => missingAssetIds.has(l.asset.id));
  const maxDur = Math.max(projectDurationSec, selectedAsset?.duration ?? 0, 0.1);

  return (
    <section className="flex flex-col h-full min-h-0 overflow-hidden bg-zinc-950 min-w-0">
      <div className="px-3 py-1.5 border-b border-zinc-800 bg-zinc-900/60 flex items-center justify-between gap-2 text-xs shrink-0 flex-wrap">
        <div className="flex items-center gap-2 text-zinc-300 font-medium">
          <Monitor className="w-3.5 h-3.5 text-blue-400" />
          <span>Preview</span>

          <div
            className="flex items-center rounded border border-zinc-700 overflow-hidden text-[10px]"
            title="Preview Quality (Edit on Proxy, check frame on Original)"
          >
            <button
              data-testid="quality-proxy"
              onClick={() => onQualityChange("proxy")}
              className={`px-2 py-0.5 ${
                quality === "proxy"
                  ? "bg-emerald-600 text-white font-semibold"
                  : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Proxy 540p
            </button>
            <button
              data-testid="quality-original"
              onClick={() => onQualityChange("original")}
              className={`px-2 py-0.5 ${
                quality === "original"
                  ? "bg-amber-600 text-white font-semibold"
                  : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Original
            </button>
          </div>

          <select
            value={draftMode}
            onChange={(e) => onDraftModeChange(e.target.value as DraftModeSetting)}
            title="Draft Preview Resolution Scaling"
            className="rounded bg-zinc-900 border border-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-200 focus:outline-none"
          >
            <option value="auto">Draft: Auto ({Math.round(telemetry.draftScale * 100)}%)</option>
            <option value="full">Draft: Full 100%</option>
            <option value="draft">Draft: 50% Fast</option>
          </select>

          {project.settings.preset === "9:16" && (
            <button
              onClick={() => setSafeAreaOn((s) => !s)}
              title="Toggle 9:16 Reels / Shorts Safe Area Guides"
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${
                safeAreaOn
                  ? "bg-sky-950/70 border-sky-700 text-sky-300"
                  : "bg-zinc-900 border-zinc-700 text-zinc-400"
              }`}
            >
              <Shield className="w-3 h-3" />
              Safe
            </button>
          )}

          <button
            onClick={onTogglePerfOverlay}
            title="Toggle Performance Overlay (Ctrl+Shift+P)"
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${
              showPerfOverlay
                ? "bg-blue-950/80 border-blue-600 text-blue-300"
                : "bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Activity className="w-3 h-3" />
            Stats
          </button>
        </div>

        <div className="font-mono text-[11px] text-zinc-400">
          {project.settings.preset} · {project.settings.width}×{project.settings.height} ·{" "}
          {project.settings.fps} fps CFR
        </div>
      </div>

      <div ref={hostRef} className="flex-1 relative overflow-hidden min-h-0">
        <PerformanceOverlay
          visible={showPerfOverlay}
          telemetry={telemetry}
          metrics={metrics}
        />

        <div className="absolute inset-0 flex items-center justify-center p-3">
          <div
            onClick={onTogglePlay}
            style={{ width: `${boxSize.w}px`, height: `${boxSize.h}px` }}
            className="relative bg-black border border-zinc-800 rounded overflow-hidden flex items-center justify-center shrink-0 cursor-pointer"
          >
            <canvas
              ref={canvasRef}
              className="w-full h-full block"
              data-testid="preview-canvas"
            />

            {(!hasTimelineClips && (!selectedAsset || selectedAsset.type === "audio")) ||
            inGap ||
            anyMissing ? (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="text-center px-3 py-2 rounded bg-black/65 border border-zinc-800/80">
                  <div className="text-xs font-mono text-zinc-400">
                    {anyMissing
                      ? "Missing Asset"
                      : inGap
                        ? "Timeline Gap (Black / Silence)"
                        : `${project.settings.width} × ${project.settings.height}`}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">
                    {anyMissing
                      ? "Relink missing media file to preview"
                      : inGap
                        ? "Black frame & silent audio in gap"
                        : "Drag media onto a timeline track or click + V1"}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <div className="px-3 py-1.5 border-t border-zinc-800 bg-zinc-900/90 flex items-center gap-1.5 text-xs shrink-0">
        <button
          onClick={() => (onJumpEditPoint ? onJumpEditPoint(-1) : onSeekTimeline(0))}
          title="Jump to Previous Cut / Start (Ctrl+Left)"
          className="p-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
        >
          <SkipBack className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={(e) => {
            const step = e.shiftKey ? -1 : e.altKey ? -15 : -5;
            if (onSeekBySeconds) onSeekBySeconds(step);
            else onSeekTimeline(Math.max(0, playheadSec + step));
          }}
          title="Back 5s (Shift+Left · Shift+Click -1s · Alt+Click -15s)"
          className="px-1.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-0.5 text-[10px] font-mono"
        >
          <Rewind className="w-3 h-3 text-cyan-300" />
          <span>5s</span>
        </button>

        <button
          onClick={() => onStepFrame(-1)}
          title="Previous Frame (Left Arrow)"
          className="px-1 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center text-[10px] font-mono"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          <span className="pr-0.5">1f</span>
        </button>

        <button
          onClick={onTogglePlay}
          title="Play / Pause (Space / K)"
          className="flex items-center gap-1.5 px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          {isPlaying
            ? shuttleRate !== 1
              ? `${shuttleRate}x`
              : "Pause"
            : "Play"}
        </button>

        <button
          onClick={() => onStepFrame(1)}
          title="Next Frame (Right Arrow)"
          className="px-1 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center text-[10px] font-mono"
        >
          <span className="pl-0.5">1f</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={(e) => {
            const step = e.shiftKey ? 1 : e.altKey ? 15 : 5;
            if (onSeekBySeconds) onSeekBySeconds(step);
            else onSeekTimeline(Math.min(maxDur, playheadSec + step));
          }}
          title="Forward 5s (Shift+Right · Shift+Click +1s · Alt+Click +15s)"
          className="px-1.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-0.5 text-[10px] font-mono"
        >
          <span>5s</span>
          <FastForward className="w-3 h-3 text-cyan-300" />
        </button>

        <button
          onClick={() => (onJumpEditPoint ? onJumpEditPoint(1) : onSeekTimeline(maxDur))}
          title="Jump to Next Cut / End (Ctrl+Right)"
          className="p-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
        >
          <SkipForward className="w-3.5 h-3.5" />
        </button>

        <input
          type="range"
          min={0}
          max={maxDur}
          step={1 / project.settings.fps}
          value={Math.min(maxDur, playheadSec)}
          onChange={(e) => onSeekTimeline(Number(e.target.value))}
          className="flex-1 accent-blue-500 min-w-[60px]"
        />

        <div className="flex items-center gap-1.5 shrink-0" title="Master Output Volume">
          <button
            onClick={() => onMasterVolumeChange(masterVolume > 0 ? 0 : 1)}
            className="text-zinc-400 hover:text-zinc-200"
          >
            {masterVolume === 0 ? (
              <VolumeX className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            value={masterVolume}
            onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
            className="w-16 accent-emerald-500"
          />
        </div>

        <div
          className="w-16 h-2.5 bg-zinc-950 border border-zinc-800 rounded overflow-hidden shrink-0"
          title="Live Audio Level"
        >
          <div
            className={`h-full transition-all duration-75 ${
              audioLevel > 0.85
                ? "bg-red-500"
                : audioLevel > 0.55
                  ? "bg-amber-400"
                  : "bg-emerald-400"
            }`}
            style={{ width: `${Math.round(audioLevel * 100)}%` }}
          />
        </div>

        {editingTimecode ? (
          <input
            autoFocus
            value={timecodeDraft}
            onChange={(e) => setTimecodeDraft(e.target.value)}
            onBlur={() => setEditingTimecode(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setEditingTimecode(false);
              } else if (e.key === "Enter") {
                const parsed = parseTimecodeInput(timecodeDraft);
                if (parsed !== null) {
                  onSeekTimeline(Math.min(maxDur, parsed));
                }
                setEditingTimecode(false);
              }
            }}
            placeholder="m:ss"
            title="Enter time (e.g. 1:30 or 90) and press Enter"
            className="w-24 px-1.5 py-0.5 rounded bg-zinc-950 border border-blue-500 font-mono text-[11px] text-zinc-100 text-right focus:outline-none"
          />
        ) : (
          <button
            onClick={() => {
              setTimecodeDraft(formatClock(playheadSec));
              setEditingTimecode(true);
            }}
            title="Click to jump directly to a timestamp (e.g. 1:30)"
            className="font-mono text-[11px] text-zinc-300 hover:text-blue-300 px-1 py-0.5 rounded hover:bg-zinc-800 shrink-0 text-right"
          >
            {formatClock(playheadSec)} / {formatClock(projectDurationSec > 0 ? projectDurationSec : maxDur)}
          </button>
        )}
      </div>
    </section>
  );
}
