import { CompositorTelemetry } from "../engine/videoCompositor";
import { SystemMetrics } from "../services/tauriBridge";

interface PerformanceOverlayProps {
  visible: boolean;
  telemetry: CompositorTelemetry;
  metrics: SystemMetrics | null;
}

export function PerformanceOverlay({
  visible,
  telemetry,
  metrics,
}: PerformanceOverlayProps) {
  if (!visible) return null;

  const fpsHealthy =
    telemetry.fps === 0 || telemetry.fps >= telemetry.targetFps * 0.85;
  const ramMb = metrics ? Math.round(metrics.totalAppRamMb) : 0;
  const ramHealthy = ramMb <= 1450;

  return (
    <div
      className="pointer-events-none absolute top-2 left-2 z-20 rounded bg-zinc-950/85 border border-zinc-700/80 px-2.5 py-1.5 text-[10px] font-mono text-zinc-200 shadow-lg space-y-0.5 leading-tight"
      data-testid="performance-overlay"
    >
      <div className="flex items-center gap-3">
        <span className={fpsHealthy ? "text-emerald-400" : "text-amber-400"}>
          FPS: {telemetry.fps}/{telemetry.targetFps}
        </span>
        <span className={telemetry.droppedFrames > 0 ? "text-amber-300" : "text-zinc-300"}>
          Drop: {telemetry.droppedFrames}
        </span>
        <span className="text-sky-300">
          Decoders: {telemetry.activeDecoders}/2
        </span>
      </div>
      <div className="flex items-center gap-3">
        <span className={ramHealthy ? "text-zinc-200" : "text-rose-400"}>
          RAM: {ramMb} MB
        </span>
        {metrics && (
          <span className="text-zinc-400">
            Free: {Math.round(metrics.sysAvailRamMb)} MB · CPU: {metrics.totalAppCpuPct.toFixed(0)}%
          </span>
        )}
      </div>
      <div className="flex items-center gap-3 text-zinc-400">
        <span>
          Res: {Math.round(telemetry.draftScale * 100)}% ({telemetry.draftSetting})
        </span>
        <span>Quality: {telemetry.quality}</span>
        <span>Seek: {telemetry.seekLatencyMs}ms</span>
      </div>
      <div className="text-zinc-500">
        Mode: {telemetry.decodeMode} · GOP Cache: {telemetry.sliceCacheMb} MB
      </div>
    </div>
  );
}
