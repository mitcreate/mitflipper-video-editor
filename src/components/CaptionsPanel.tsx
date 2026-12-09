import { useState } from "react";
import { Download, Plus, Trash2, Upload } from "lucide-react";
import {
  BUNDLED_FONT_FAMILIES,
  CaptionCue,
  CaptionStyle,
  defaultCaptionStyle,
  TextAlign,
} from "../model/project";
import { formatSrt, formatSrtTimestamp, parseSrt } from "../model/srt";
import {
  pickSrtExportFile,
  pickSrtImportFile,
  readUtf8TextFile,
  writeUtf8TextFile,
} from "../services/tauriBridge";

interface CaptionsPanelProps {
  captions: CaptionCue[];
  captionStyle?: CaptionStyle;
  playheadSec: number;
  projectName: string;
  onAddCaption: (start: number, end: number, text: string) => void;
  onUpdateCaption: (cueId: string, patch: Partial<CaptionCue>) => void;
  onDeleteCaption: (cueId: string) => void;
  onImportCaptions: (cues: CaptionCue[], replaceExisting: boolean) => void;
  onUpdateCaptionStyle: (patch: Partial<CaptionStyle>) => void;
  onSeek: (sec: number) => void;
  onError: (msg: string) => void;
}

export function CaptionsPanel({
  captions,
  captionStyle,
  playheadSec,
  projectName,
  onAddCaption,
  onUpdateCaption,
  onDeleteCaption,
  onImportCaptions,
  onUpdateCaptionStyle,
  onSeek,
  onError,
}: CaptionsPanelProps) {
  const style = captionStyle ?? defaultCaptionStyle();
  const [newText, setNewText] = useState("नमस्ते दोस्तों!");
  const [replaceOnImport, setReplaceOnImport] = useState(true);

  const handleImportSrt = async () => {
    try {
      const path = await pickSrtImportFile();
      if (!path) return;
      const raw = await readUtf8TextFile(path);
      const parsed = parseSrt(raw);
      if (parsed.length === 0) {
        onError("SRT file contained no valid captions.");
        return;
      }
      onImportCaptions(parsed, replaceOnImport);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleExportSrt = async () => {
    try {
      if (captions.length === 0) {
        onError("No captions to export.");
        return;
      }
      const path = await pickSrtExportFile(projectName || "captions");
      if (!path) return;
      const srtText = formatSrt(captions);
      await writeUtf8TextFile(path, srtText);
    } catch (e) {
      onError(String(e));
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Captions Track ({captions.length})
          </h3>
          <div className="flex items-center gap-1">
            <button
              onClick={() => void handleImportSrt()}
              title="Import UTF-8 .SRT file"
              className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
            >
              <Upload className="w-3 h-3 text-sky-400" />
              Import SRT
            </button>
            <button
              onClick={() => void handleExportSrt()}
              title="Export captions as .SRT"
              className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
            >
              <Download className="w-3 h-3 text-emerald-400" />
              Export SRT
            </button>
          </div>
        </div>

        <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
          <input
            type="checkbox"
            checked={replaceOnImport}
            onChange={(e) => setReplaceOnImport(e.target.checked)}
            className="accent-blue-500"
          />
          Replace existing captions on SRT import
        </label>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            placeholder="Type Hindi / English caption..."
            className="flex-1 rounded bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-zinc-100 focus:outline-none focus:border-blue-500"
            onKeyDown={(e) => {
              if (e.key === "Enter" && newText.trim()) {
                onAddCaption(playheadSec, playheadSec + 2.5, newText.trim());
                setNewText("");
              }
            }}
          />
          <button
            onClick={() => {
              const text = newText.trim() || "New caption";
              onAddCaption(playheadSec, playheadSec + 2.5, text);
              setNewText("");
            }}
            className="px-2.5 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium flex items-center gap-1 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add @ {playheadSec.toFixed(1)}s
          </button>
        </div>
      </div>

      <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
        {captions.length === 0 ? (
          <div className="text-[11px] text-zinc-500 py-3 text-center border border-dashed border-zinc-800 rounded">
            No captions yet. Type above or import an `.srt` file.
          </div>
        ) : (
          captions.map((cue) => {
            const active = playheadSec >= cue.start && playheadSec < cue.end;
            return (
              <div
                key={cue.id}
                className={`p-2 rounded border space-y-1.5 ${
                  active
                    ? "bg-blue-950/35 border-blue-700"
                    : "bg-zinc-950 border-zinc-800"
                }`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-mono">
                  <button
                    onClick={() => onSeek(cue.start)}
                    title="Jump playhead here"
                    className="text-sky-400 hover:underline shrink-0"
                  >
                    {formatSrtTimestamp(cue.start)}
                  </button>
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    value={cue.start}
                    onChange={(e) =>
                      onUpdateCaption(cue.id, {
                        start: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-16 rounded bg-zinc-900 border border-zinc-700 px-1 py-0.5 text-[10px]"
                  />
                  <span className="text-zinc-500">→</span>
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    value={cue.end}
                    onChange={(e) =>
                      onUpdateCaption(cue.id, {
                        end: Math.max(cue.start + 0.1, Number(e.target.value) || 0.1),
                      })
                    }
                    className="w-16 rounded bg-zinc-900 border border-zinc-700 px-1 py-0.5 text-[10px]"
                  />
                  <button
                    onClick={() => onDeleteCaption(cue.id)}
                    className="ml-auto text-zinc-500 hover:text-red-400 p-0.5"
                    title="Delete caption"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={cue.text}
                  onChange={(e) => onUpdateCaption(cue.id, { text: e.target.value })}
                  className="w-full rounded bg-zinc-900 border border-zinc-700 px-2 py-1 text-zinc-100 resize-none focus:outline-none focus:border-blue-500"
                />
              </div>
            );
          })
        )}
      </div>

      <div className="pt-3 border-t border-zinc-800 space-y-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          Global Caption Style (All Captions)
        </h3>

        <label className="block space-y-1">
          <span className="text-zinc-400">Bundled Font (OFL / Devanagari)</span>
          <select
            value={style.fontFamily}
            onChange={(e) => onUpdateCaptionStyle({ fontFamily: e.target.value })}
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
            <span className="text-zinc-400">Font Size</span>
            <input
              type="number"
              min={16}
              max={160}
              value={style.fontSize}
              onChange={(e) =>
                onUpdateCaptionStyle({
                  fontSize: Math.max(16, Math.min(160, Number(e.target.value) || 48)),
                })
              }
              className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">Vertical Pos ({Math.round(style.positionY * 100)}%)</span>
            <input
              type="range"
              min={0.12}
              max={0.92}
              step={0.02}
              value={style.positionY}
              onChange={(e) => onUpdateCaptionStyle({ positionY: Number(e.target.value) })}
              className="w-full accent-blue-500 mt-1.5"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">Text Color</span>
            <input
              type="color"
              value={style.color}
              onChange={(e) => onUpdateCaptionStyle({ color: e.target.value })}
              className="w-full h-7 rounded bg-zinc-950 border border-zinc-700 p-0.5"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">Outline Color</span>
            <input
              type="color"
              value={style.outlineColor}
              onChange={(e) => onUpdateCaptionStyle({ outlineColor: e.target.value })}
              className="w-full h-7 rounded bg-zinc-950 border border-zinc-700 p-0.5"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">Outline Width</span>
            <input
              type="number"
              min={0}
              max={16}
              value={style.outlineWidth}
              onChange={(e) =>
                onUpdateCaptionStyle({
                  outlineWidth: Math.max(0, Math.min(16, Number(e.target.value) || 0)),
                })
              }
              className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="text-zinc-400">Align</span>
            <select
              value={style.align}
              onChange={(e) => onUpdateCaptionStyle({ align: e.target.value as TextAlign })}
              className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1"
            >
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </label>
        </div>

        <div className="flex items-center justify-between pt-1">
          <label className="flex items-center gap-1.5 text-zinc-300">
            <input
              type="checkbox"
              checked={style.bold}
              onChange={(e) => onUpdateCaptionStyle({ bold: e.target.checked })}
              className="accent-blue-500"
            />
            Bold Text
          </label>
          <label className="flex items-center gap-1.5 text-zinc-300">
            <input
              type="checkbox"
              checked={Boolean(style.bgColor)}
              onChange={(e) =>
                onUpdateCaptionStyle({ bgColor: e.target.checked ? "rgba(0,0,0,0.65)" : "" })
              }
              className="accent-blue-500"
            />
            Background Box
          </label>
        </div>
      </div>
    </div>
  );
}
