import {
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Crosshair,
  List,
  Magnet,
  Mic,
  Scissors,
  Trash2,
  Type,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { TimelineMarker } from "../model/project";
import { MarkerManagerPopover } from "./MarkerManagerPopover";

interface TimelineToolbarProps {
  playheadSec: number;
  projectDurationSec: number;
  fps: number;
  selectedCount: number;
  hasClipboard: boolean;
  snapEnabled: boolean;
  followPlayhead: boolean;
  pxPerSec: number;
  shuttleRate: number;
  isPlaying: boolean;
  markers: TimelineMarker[];
  showMarkerManager: boolean;
  focusMarkerId?: string | null;
  markInSec: number | null;
  markOutSec: number | null;
  onSplit: () => void;
  onDelete: () => void;
  onRippleDelete: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onToggleSnap: () => void;
  onToggleFollow: () => void;
  onAddMarker: () => void;
  onToggleMarkerManager: () => void;
  onCloseMarkerManager: () => void;
  onAddCustomMarker: (label: string, color: string) => void;
  onUpdateMarker: (
    markerId: string,
    patch: { time?: number; label?: string; color?: string }
  ) => void;
  onRemoveMarker: (markerId: string) => void;
  onClearMarkers: () => void;
  onJumpPrevMarker: () => void;
  onJumpNextMarker: () => void;
  onSeek: (sec: number) => void;
  onSetMarkIn: () => void;
  onSetMarkOut: () => void;
  onClearMarks: () => void;
  onRippleCutRange: () => void;
  onAddText: () => void;
  onOpenVoiceOver: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomFit: () => void;
}

function formatTimecode(sec: number, fps: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const frames = Math.floor((safe % 1) * fps);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

export function TimelineToolbar({
  playheadSec,
  projectDurationSec,
  fps,
  selectedCount,
  hasClipboard,
  snapEnabled,
  followPlayhead,
  pxPerSec,
  shuttleRate,
  isPlaying,
  markers,
  showMarkerManager,
  focusMarkerId,
  markInSec,
  markOutSec,
  onSplit,
  onDelete,
  onRippleDelete,
  onCopy,
  onPaste,
  onToggleSnap,
  onToggleFollow,
  onAddMarker,
  onToggleMarkerManager,
  onCloseMarkerManager,
  onAddCustomMarker,
  onUpdateMarker,
  onRemoveMarker,
  onClearMarkers,
  onJumpPrevMarker,
  onJumpNextMarker,
  onSeek,
  onSetMarkIn,
  onSetMarkOut,
  onClearMarks,
  onRippleCutRange,
  onAddText,
  onOpenVoiceOver,
  onZoomIn,
  onZoomOut,
  onZoomFit,
}: TimelineToolbarProps) {
  const hasCutRange =
    markInSec !== null &&
    markOutSec !== null &&
    Math.abs(markOutSec - markInSec) > 0.05;

  return (
    <div className="relative px-3 py-1.5 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 select-none">
      <MarkerManagerPopover
        visible={showMarkerManager}
        onClose={onCloseMarkerManager}
        markers={markers}
        playheadSec={playheadSec}
        fps={fps}
        focusMarkerId={focusMarkerId}
        onAddMarker={onAddCustomMarker}
        onUpdateMarker={onUpdateMarker}
        onRemoveMarker={onRemoveMarker}
        onClearAll={onClearMarkers}
        onJumpPrev={onJumpPrevMarker}
        onJumpNext={onJumpNextMarker}
        onSeek={onSeek}
      />
      <div className="flex items-center gap-1.5">
        <button
          onClick={onSplit}
          title="Split at Playhead (S)"
          className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700/80"
        >
          <Scissors className="w-3.5 h-3.5 text-blue-400" />
          Split
        </button>

        <button
          onClick={onDelete}
          disabled={selectedCount === 0}
          title="Delete Selected (Del)"
          className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Delete
        </button>

        <button
          onClick={onRippleDelete}
          disabled={selectedCount === 0}
          title="Ripple Delete Selected (Shift+Del)"
          className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-red-900/60 disabled:opacity-40 text-zinc-200 border border-zinc-700/60"
        >
          <Trash2 className="w-3.5 h-3.5 text-amber-400" />
          Ripple Del
        </button>

        <div className="h-4 w-px bg-zinc-800 mx-0.5" />

        <button
          onClick={onCopy}
          disabled={selectedCount === 0}
          title="Copy Selected (Ctrl+C)"
          className="p-1.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200"
        >
          <ClipboardCopy className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={onPaste}
          disabled={!hasClipboard}
          title="Paste at Playhead (Ctrl+V)"
          className="p-1.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200"
        >
          <ClipboardPaste className="w-3.5 h-3.5" />
        </button>

        <div className="h-4 w-px bg-zinc-800 mx-0.5" />

        <button
          onClick={onToggleSnap}
          title="Toggle Snapping (N)"
          className={`flex items-center gap-1 px-2 py-1 rounded border ${
            snapEnabled
              ? "bg-blue-950/70 border-blue-700 text-blue-200"
              : "bg-zinc-800 border-zinc-700 text-zinc-400"
          }`}
        >
          <Magnet className="w-3.5 h-3.5" />
          Snap
        </button>

        <button
          onClick={onToggleFollow}
          title="Auto-Follow Playhead (F)"
          className={`flex items-center gap-1 px-2 py-1 rounded border ${
            followPlayhead
              ? "bg-cyan-950/70 border-cyan-700 text-cyan-200"
              : "bg-zinc-800 border-zinc-700 text-zinc-400"
          }`}
        >
          <Crosshair className="w-3.5 h-3.5" />
          Follow
        </button>

        <div className="flex items-center gap-0.5 rounded bg-zinc-800/80 border border-zinc-700/70 p-0.5">
          <button
            onClick={onAddMarker}
            title="Add Marker at Playhead (M)"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-zinc-700 text-zinc-200"
          >
            <BookmarkPlus className="w-3.5 h-3.5 text-amber-400" />
            Mark
          </button>
          <button
            onClick={onJumpPrevMarker}
            disabled={markers.length === 0}
            title="Previous Marker (Alt+Left)"
            className="p-0.5 rounded hover:bg-zinc-700 disabled:opacity-35 text-zinc-300"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onToggleMarkerManager}
            title="Manage Timeline Markers (double-click marker on ruler)"
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium ${
              showMarkerManager
                ? "bg-amber-600/30 text-amber-200 border border-amber-500/60"
                : "hover:bg-zinc-700 text-zinc-300"
            }`}
          >
            <List className="w-3 h-3 text-amber-400" />
            <span>{markers.length}</span>
          </button>
          <button
            onClick={onJumpNextMarker}
            disabled={markers.length === 0}
            title="Next Marker (Alt+Right)"
            className="p-0.5 rounded hover:bg-zinc-700 disabled:opacity-35 text-zinc-300"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-0.5 rounded bg-zinc-800/80 border border-zinc-700/70 p-0.5">
          <button
            onClick={onSetMarkIn}
            title="Set Range In (I)"
            className={`px-1.5 py-0.5 rounded font-mono text-[11px] ${
              markInSec !== null
                ? "bg-emerald-950/90 text-emerald-300 border border-emerald-600/70"
                : "hover:bg-zinc-700 text-zinc-300"
            }`}
          >
            [ In
          </button>
          <button
            onClick={onSetMarkOut}
            title="Set Range Out (O)"
            className={`px-1.5 py-0.5 rounded font-mono text-[11px] ${
              markOutSec !== null
                ? "bg-amber-950/90 text-amber-300 border border-amber-600/70"
                : "hover:bg-zinc-700 text-zinc-300"
            }`}
          >
            Out ]
          </button>
          {hasCutRange && (
            <button
              onClick={onRippleCutRange}
              title="Ripple Delete Marked In/Out Range"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-950/80 hover:bg-red-900/80 text-red-200 border border-red-700/70 font-medium"
            >
              <Scissors className="w-3 h-3" />
              Cut Range
            </button>
          )}
          {(markInSec !== null || markOutSec !== null) && (
            <button
              onClick={onClearMarks}
              title="Clear In/Out Marks (Alt+X)"
              className="p-0.5 rounded hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <button
          onClick={onAddText}
          title="Add Title / Hindi Text Clip at Playhead (V2)"
          className="flex items-center gap-1 px-2 py-1 rounded bg-purple-950/70 hover:bg-purple-900/70 text-purple-200 border border-purple-700/60"
        >
          <Type className="w-3.5 h-3.5 text-purple-300" />
          + Text
        </button>

        <button
          onClick={onOpenVoiceOver}
          title="Record Voice-Over / Audio Mix"
          className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-950/70 hover:bg-emerald-900/70 text-emerald-200 border border-emerald-700/60"
        >
          <Mic className="w-3.5 h-3.5 text-emerald-300" />
          Voice
        </button>
      </div>

      <div className="flex items-center gap-3 font-mono text-[11px]">
        <span className="text-blue-300 font-semibold">
          {formatTimecode(playheadSec, fps)}
        </span>
        <span className="text-zinc-500">
          / {formatTimecode(projectDurationSec, fps)} ({fps}fps)
        </span>
        {isPlaying && (
          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-emerald-300">
            {shuttleRate}x
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <button
          onClick={onZoomFit}
          title="Fit Timeline"
          className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px]"
        >
          Fit
        </button>
        <button
          onClick={onZoomOut}
          title="Zoom Out (Ctrl+Wheel)"
          className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="font-mono text-[11px] text-zinc-400 w-14 text-center">
          {pxPerSec >= 10 ? Math.round(pxPerSec) : pxPerSec.toFixed(1)}px/s
        </span>
        <button
          onClick={onZoomIn}
          title="Zoom In (Ctrl+Wheel)"
          className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
