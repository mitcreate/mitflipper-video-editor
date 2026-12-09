import {
  AlertTriangle,
  Cpu,
  Download,
  FilePlus2,
  FolderOpen,
  History,
  Redo2,
  Save,
  SaveAll,
  Settings,
  Undo2,
} from "lucide-react";
import { t, UiLanguage } from "../model/i18n";
import { EncoderProbeInfo, SystemMetrics } from "../services/tauriBridge";

interface TopBarProps {
  projectName: string;
  projectFilePath: string | null;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  historyCount: number;
  missingCount: number;
  autosaveLabel: string;
  encoderInfo: EncoderProbeInfo | null;
  metrics: SystemMetrics | null;
  language: UiLanguage;
  onNewProject: () => void;
  onOpenProject: () => void;
  onSaveProject: () => void;
  onSaveProjectAs: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenHistory: () => void;
  onOpenRelink: () => void;
  onOpenSettings: () => void;
  onOpenExport: () => void;
}

export function TopBar({
  projectName,
  projectFilePath,
  isDirty,
  canUndo,
  canRedo,
  historyCount,
  missingCount,
  autosaveLabel,
  encoderInfo,
  metrics,
  language,
  onNewProject,
  onOpenProject,
  onSaveProject,
  onSaveProjectAs,
  onUndo,
  onRedo,
  onOpenHistory,
  onOpenRelink,
  onOpenSettings,
  onOpenExport,
}: TopBarProps) {
  return (
    <header className="h-11 bg-zinc-900 border-b border-zinc-800 px-3 flex items-center justify-between gap-3 select-none shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-zinc-100 px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700">
          <img
            src="/logo.png"
            alt="MitFlipper Logo"
            className="w-4 h-4 rounded-sm object-cover shrink-0"
          />
          {t(language, "appTitle")}
        </span>
        <div className="h-4 w-px bg-zinc-800" />
        <button
          onClick={onNewProject}
          title={t(language, "newProject")}
          className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          {t(language, "newProject")}
        </button>
        <button
          onClick={onOpenProject}
          title="Open .vproj"
          className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          {t(language, "openProject")}
        </button>
        <button
          onClick={onSaveProject}
          title="Save Project (Ctrl+S)"
          className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-zinc-200 bg-zinc-800/80 hover:bg-zinc-700 border border-zinc-700/80"
        >
          <Save className="w-3.5 h-3.5" />
          {t(language, "saveProject")}
        </button>
        <button
          onClick={onSaveProjectAs}
          title="Save As..."
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <SaveAll className="w-3.5 h-3.5" />
        </button>

        <div className="h-4 w-px bg-zinc-800" />

        <button
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
          className="p-1.5 rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-35 disabled:pointer-events-none"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (Ctrl+Y)"
          className="p-1.5 rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-35 disabled:pointer-events-none"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onOpenHistory}
          title="View Command History"
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <History className="w-3.5 h-3.5" />
          <span>{historyCount}</span>
        </button>
      </div>

      <div className="flex items-center gap-2 min-w-0">
        <span className="text-xs font-medium text-zinc-200 truncate max-w-56">
          {projectName}
          {isDirty ? " *" : ""}
        </span>
        {projectFilePath && (
          <span
            className="text-[11px] text-zinc-500 truncate max-w-44 hidden xl:inline"
            title={projectFilePath}
          >
            {projectFilePath}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0 text-[11px]">
        {missingCount > 0 && (
          <button
            onClick={onOpenRelink}
            className="flex items-center gap-1 px-2 py-1 rounded bg-amber-950/80 border border-amber-700/80 text-amber-200 hover:bg-amber-900"
          >
            <AlertTriangle className="w-3 h-3" />
            {t(language, "relinkMissing")} ({missingCount})
          </button>
        )}

        <span className="text-zinc-400 px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800">
          {autosaveLabel}
        </span>

        {encoderInfo && (
          <span
            title={`Working encoders: ${encoderInfo.workingEncoders.join(", ")} | LGPL: ${encoderInfo.isLgplCompliant ? "Yes" : "No"}`}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-300 font-mono"
          >
            <Cpu className="w-3 h-3 text-blue-400" />
            {encoderInfo.activeEncoder}
          </span>
        )}

        {metrics && (
          <span
            title={`System Available RAM: ${metrics.sysAvailRamMb} MB / ${metrics.totalRamMb} MB | CPU: ${metrics.totalAppCpuPct}%`}
            className={`px-2 py-0.5 rounded border font-mono ${
              metrics.totalAppRamMb > 1400
                ? "bg-red-950/70 border-red-800 text-red-200"
                : "bg-zinc-950 border-zinc-800 text-zinc-300"
            }`}
          >
            RAM {Math.round(metrics.totalAppRamMb)} MB
          </span>
        )}

        <button
          onClick={onOpenSettings}
          title={t(language, "settings")}
          className="p-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
          aria-label="Settings"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={onOpenExport}
          title="Export Final MP4 (Originals, Zero Watermark)"
          className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shadow-sm"
        >
          <Download className="w-3.5 h-3.5" />
          {t(language, "exportVideo")}
        </button>
      </div>
    </header>
  );
}
