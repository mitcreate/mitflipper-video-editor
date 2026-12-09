import { Download, Sparkles, Upload } from "lucide-react";
import { ProjectDocument } from "../model/project";
import { BUNDLED_REELS_TEMPLATES, ReelTemplate } from "../model/templates";
import { save } from "@tauri-apps/plugin-dialog";
import { open } from "@tauri-apps/plugin-dialog";
import { readUtf8TextFile, writeUtf8TextFile } from "../services/tauriBridge";

interface TemplatesPanelProps {
  project: ProjectDocument;
  onApplyTemplate: (template: ReelTemplate) => void;
  onError: (msg: string) => void;
}

export function TemplatesPanel({
  project,
  onApplyTemplate,
  onError,
}: TemplatesPanelProps) {
  const handleExportCurrentTemplate = async () => {
    try {
      const path = await save({
        title: "Save Project Layout as Reels Template JSON",
        defaultPath: `${project.settings.name || "template"}.json`,
        filters: [{ name: "Template JSON", extensions: ["json"] }],
      });
      if (!path) return;

      const tpl: ReelTemplate = {
        id: `tpl_${Date.now()}`,
        name: project.settings.name || "Custom Template",
        description: "Saved user template layout",
        preset: project.settings.preset,
        fps: project.settings.fps,
        captionStyle: project.captionStyle,
        audioMix: project.audioMix,
        slots: project.tracks.flatMap((tr) =>
          tr.clips.map((c) => {
            const role =
              c.clipType === "text"
                ? ("title-text" as const)
                : tr.kind === "audio"
                  ? ("music" as const)
                  : tr.id === "v2"
                    ? ("b-roll" as const)
                    : ("main-video" as const);
            return {
              trackId: (tr.id === "v1" || tr.id === "v2" || tr.id === "a1" || tr.id === "a2"
                ? tr.id
                : "a1") as "v1" | "v2" | "a1" | "a2",
              role,
              start: c.start,
              duration: Number(((c.out - c.in) / Math.max(0.05, c.speed)).toFixed(2)),
              transform: c.transform,
              color: c.color,
              transitionIn: c.transitionIn,
              textData: c.textData,
              volume: c.volume,
              fadeIn: c.fadeIn,
              fadeOut: c.fadeOut,
            };
          })
        ),
      };
      await writeUtf8TextFile(path, JSON.stringify(tpl, null, 2));
    } catch (e) {
      onError(String(e));
    }
  };

  const handleImportTemplate = async () => {
    try {
      const path = await open({
        multiple: false,
        title: "Import Reels Template JSON",
        filters: [{ name: "Template JSON", extensions: ["json"] }],
      });
      if (typeof path !== "string") return;
      const raw = await readUtf8TextFile(path);
      const parsed = JSON.parse(raw) as ReelTemplate;
      if (!parsed || !Array.isArray(parsed.slots) || !parsed.preset) {
        onError("Invalid template JSON format.");
        return;
      }
      onApplyTemplate(parsed);
    } catch (e) {
      onError(String(e));
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-1.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
          1-Click Reels & Video Templates
        </h3>
        <p className="text-[11px] text-zinc-400 leading-relaxed">
          Applies layout, color grade, animated transitions, Hindi hook text, and audio mix to your imported media in one click (fully undoable).
        </p>
      </div>

      <div className="space-y-2.5">
        {BUNDLED_REELS_TEMPLATES.map((tpl) => (
          <div
            key={tpl.id}
            className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-2 hover:border-zinc-700"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-zinc-100">{tpl.name}</div>
              <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[10px] font-mono text-zinc-300 shrink-0">
                {tpl.preset} · {tpl.fps}fps
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">{tpl.description}</p>
            <div className="flex items-center justify-between pt-0.5">
              <span className="text-[10px] text-zinc-500 font-mono">
                {tpl.slots.length} slots (V1/V2/Text/Audio)
              </span>
              <button
                onClick={() => onApplyTemplate(tpl)}
                className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium text-[11px]"
              >
                Apply Template
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="pt-3 border-t border-zinc-800 grid grid-cols-2 gap-2">
        <button
          onClick={() => void handleImportTemplate()}
          className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
        >
          <Upload className="w-3.5 h-3.5 text-sky-400" />
          Import JSON
        </button>
        <button
          onClick={() => void handleExportCurrentTemplate()}
          className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
        >
          <Download className="w-3.5 h-3.5 text-emerald-400" />
          Save as JSON
        </button>
      </div>
    </div>
  );
}
