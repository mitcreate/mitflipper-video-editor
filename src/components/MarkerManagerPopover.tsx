import { useEffect, useState } from "react";
import {
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Trash2,
  X,
} from "lucide-react";
import { TimelineMarker } from "../model/project";

export const MARKER_COLOR_PRESETS = [
  { name: "Cut", color: "#f59e0b" },
  { name: "Hook", color: "#06b6d4" },
  { name: "Beat", color: "#10b981" },
  { name: "Fix", color: "#f43f5e" },
  { name: "Note", color: "#a855f7" },
] as const;

function formatMarkerClock(sec: number, fps: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const frames = Math.floor((safe % 1) * fps);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

interface MarkerManagerPopoverProps {
  visible: boolean;
  onClose: () => void;
  markers: TimelineMarker[];
  playheadSec: number;
  fps: number;
  focusMarkerId?: string | null;
  onAddMarker: (label: string, color: string) => void;
  onUpdateMarker: (
    markerId: string,
    patch: { time?: number; label?: string; color?: string }
  ) => void;
  onRemoveMarker: (markerId: string) => void;
  onClearAll: () => void;
  onJumpPrev: () => void;
  onJumpNext: () => void;
  onSeek: (sec: number) => void;
}

export function MarkerManagerPopover({
  visible,
  onClose,
  markers,
  playheadSec,
  fps,
  focusMarkerId,
  onAddMarker,
  onUpdateMarker,
  onRemoveMarker,
  onClearAll,
  onJumpPrev,
  onJumpNext,
  onSeek,
}: MarkerManagerPopoverProps) {
  const [newLabel, setNewLabel] = useState("Marker");
  const [newColor, setNewColor] = useState<string>(MARKER_COLOR_PRESETS[0].color);
  const [editingDrafts, setEditingDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const m of markers) {
      next[m.id] = m.label;
    }
    setEditingDrafts(next);
  }, [markers]);

  if (!visible) return null;

  const sorted = [...markers].sort((a, b) => a.time - b.time);

  return (
    <div
      className="absolute bottom-full left-4 mb-2 z-50 w-96 rounded-xl bg-zinc-900 border border-zinc-700 shadow-2xl overflow-hidden text-xs"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="px-3 py-2 border-b border-zinc-800 bg-zinc-950/80 flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold text-zinc-100">
          <BookmarkPlus className="w-3.5 h-3.5 text-amber-400" />
          <span>Timeline Markers ({sorted.length})</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onJumpPrev}
            disabled={sorted.length === 0}
            title="Previous Marker (Alt+Left)"
            className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onJumpNext}
            disabled={sorted.length === 0}
            title="Next Marker (Alt+Right)"
            className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Add new named/colored marker */}
      <div className="p-2.5 border-b border-zinc-800 space-y-2 bg-zinc-900/90">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onAddMarker(newLabel.trim() || "Marker", newColor);
              }
            }}
            placeholder="Label (Hook, Cut, B-Roll...)"
            className="flex-1 rounded bg-zinc-950 border border-zinc-700 px-2 py-1 text-zinc-100 focus:outline-none focus:border-amber-500"
          />
          <button
            onClick={() => onAddMarker(newLabel.trim() || "Marker", newColor)}
            className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium shrink-0"
          >
            + Add @ {formatMarkerClock(playheadSec, fps).slice(0, 5)}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {MARKER_COLOR_PRESETS.map((p) => (
              <button
                key={p.color}
                type="button"
                onClick={() => {
                  setNewColor(p.color);
                  if (newLabel === "Marker" || MARKER_COLOR_PRESETS.some((x) => x.name === newLabel)) {
                    setNewLabel(p.name);
                  }
                }}
                title={`${p.name} tag`}
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${
                  newColor === p.color
                    ? "border-zinc-300 bg-zinc-800 text-white"
                    : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: p.color }}
                />
                {p.name}
              </button>
            ))}
          </div>
          {sorted.length > 0 && (
            <button
              onClick={onClearAll}
              className="text-[10px] text-rose-400 hover:text-rose-300"
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      {/* Existing Markers List */}
      <div className="max-h-56 overflow-y-auto divide-y divide-zinc-800/70">
        {sorted.length === 0 ? (
          <div className="p-4 text-center text-zinc-500 text-[11px]">
            No markers yet. Press <kbd className="px-1 py-0.5 rounded bg-zinc-800 text-zinc-300">M</kbd> or click <strong>+ Add</strong> at the playhead.
          </div>
        ) : (
          sorted.map((m) => (
            <div
              key={m.id}
              className={`px-2.5 py-1.5 flex items-center gap-2 hover:bg-zinc-800/50 ${
                focusMarkerId === m.id ? "bg-amber-950/30" : ""
              }`}
            >
              <button
                onClick={() => onSeek(m.time)}
                title="Jump Playhead to Marker"
                className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-amber-300 hover:border-amber-500 shrink-0"
              >
                {formatMarkerClock(m.time, fps)}
              </button>

              <input
                type="text"
                value={editingDrafts[m.id] ?? m.label}
                autoFocus={focusMarkerId === m.id}
                onChange={(e) =>
                  setEditingDrafts((prev) => ({ ...prev, [m.id]: e.target.value }))
                }
                onBlur={() => {
                  const val = (editingDrafts[m.id] ?? m.label).trim() || "Marker";
                  if (val !== m.label) {
                    onUpdateMarker(m.id, { label: val });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
                className="flex-1 min-w-0 bg-transparent border border-transparent focus:border-zinc-700 focus:bg-zinc-950 rounded px-1.5 py-0.5 text-zinc-100 focus:outline-none"
              />

              <div className="flex items-center gap-1 shrink-0">
                {MARKER_COLOR_PRESETS.map((p) => (
                  <button
                    key={p.color}
                    type="button"
                    onClick={() => onUpdateMarker(m.id, { color: p.color })}
                    title={`Color: ${p.name}`}
                    className={`w-2.5 h-2.5 rounded-full transition-transform ${
                      m.color === p.color ? "ring-2 ring-white scale-110" : "opacity-60 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: p.color }}
                  />
                ))}
              </div>

              <button
                onClick={() => onRemoveMarker(m.id)}
                title="Remove Marker"
                className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 shrink-0"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
