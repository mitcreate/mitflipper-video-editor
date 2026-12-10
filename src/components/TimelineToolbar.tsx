import {
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Crosshair,
  Magnet,
  Mic,
  Scissors,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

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
  onSplit: () => void;
  onDelete: () => void;
  onRippleDelete: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onToggleSnap: () => void;
  onToggleFollow: () => void;
  onAddMarker: () => void;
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
  onSplit,
  onDelete,
  onRippleDelete,
  onCopy,
  onPaste,
  onToggleSnap,
  onToggleFollow,
  onAddMarker,
  onAddText,
  onOpenVoiceOver,
  onZoomIn,
  onZoomOut,
  onZoomFit,
}: TimelineToolbarProps) {
  return (
    <div className="px-3 py-1.5 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 select-none">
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

        <button
          onClick={onAddMarker}
          title="Add Marker at Playhead (M)"
          className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
        >
          <BookmarkPlus className="w-3.5 h-3.5 text-amber-400" />
          Marker
        </button>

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
