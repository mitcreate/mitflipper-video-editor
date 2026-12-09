import {
  CaptionCue,
  defaultCaptionStyle,
  getClipTimelineDuration,
  getProjectDuration,
  ProjectDocument,
} from "../model/project";
import { sortAndNormalizeCaptions } from "../model/srt";
import {
  ExportCaptionSegment,
  ExportOverlayAsset,
  saveExportPng,
} from "../services/tauriBridge";
import { drawCaptionCueOverlay, drawTextOverlayClip } from "./textRenderer";

export interface PlannedCaptionSlot {
  start: number;
  end: number;
  cueIndex: number | null;
}

/**
 * Splits 0..totalDuration into contiguous non-overlapping slots where null cueIndex
 * means blank transparent frame and integer cueIndex maps to a sorted CaptionCue.
 */
export function buildCaptionTimelineSegments(
  captions: CaptionCue[],
  totalDuration: number
): PlannedCaptionSlot[] {
  const ordered = sortAndNormalizeCaptions(captions);
  if (ordered.length === 0 || totalDuration <= 0.01) return [];

  const slots: PlannedCaptionSlot[] = [];
  let cursor = 0;

  ordered.forEach((cue, idx) => {
    const start = Math.max(cursor, cue.start);
    const end = Math.min(totalDuration, cue.end);
    if (end <= start + 0.01) return;

    if (start > cursor + 0.01) {
      slots.push({ start: cursor, end: start, cueIndex: null });
    }
    slots.push({ start, end, cueIndex: idx });
    cursor = end;
  });

  if (cursor < totalDuration - 0.01) {
    slots.push({ start: cursor, end: totalDuration, cueIndex: null });
  }
  return slots;
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Canvas PNG encoding failed"));
    }, "image/png");
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Renders transparent overlay PNGs via the exact same Canvas2D engine used in Preview
 * (ensuring pixel-identical Hindi Devanagari, Hind/Noto/Poppins fonts, outlines,
 * shadows, and rounded caption pills in exported MP4s).
 */
export async function prepareExportOverlays(
  project: ProjectDocument,
  exportWidth: number,
  exportHeight: number,
  tempDir: string
): Promise<{
  textOverlays: ExportOverlayAsset[];
  captionSegments: ExportCaptionSegment[];
  blankPngPath: string | null;
}> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const canvas = document.createElement("canvas");
  canvas.width = exportWidth;
  canvas.height = exportHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { textOverlays: [], captionSegments: [], blankPngPath: null };
  }

  const textOverlays: ExportOverlayAsset[] = [];
  for (const track of project.tracks) {
    if (track.kind !== "video" || track.muted) continue;
    for (const clip of track.clips) {
      if (clip.clipType !== "text" || !clip.textData?.text.trim()) continue;
      ctx.clearRect(0, 0, exportWidth, exportHeight);
      // Bake static text style + opacity cleanly without temporal fade; FFmpeg applies fadeIn/fadeOut
      const midSec = clip.start + getClipTimelineDuration(clip) * 0.5;
      const staticClip = { ...clip, fadeIn: 0, fadeOut: 0 };
      drawTextOverlayClip(
        ctx,
        exportWidth,
        exportHeight,
        project.settings.width,
        project.settings.height,
        staticClip,
        midSec
      );
      const bytes = await canvasToPngBytes(canvas);
      const pngPath = `${tempDir}\\txt_${clip.id}.png`;
      await saveExportPng(pngPath, bytes);
      textOverlays.push({ clipId: clip.id, pngPath });
    }
  }

  const orderedCaptions = sortAndNormalizeCaptions(project.captions ?? []);
  const totalDur = Math.max(0.1, getProjectDuration(project));
  const planned = buildCaptionTimelineSegments(orderedCaptions, totalDur);

  if (planned.length === 0) {
    return { textOverlays, captionSegments: [], blankPngPath: null };
  }

  ctx.clearRect(0, 0, exportWidth, exportHeight);
  const blankBytes = await canvasToPngBytes(canvas);
  const blankPngPath = `${tempDir}\\cap_blank.png`;
  await saveExportPng(blankPngPath, blankBytes);

  const style = project.captionStyle ?? defaultCaptionStyle();
  const cuePathMap = new Map<number, string>();
  for (let i = 0; i < orderedCaptions.length; i++) {
    ctx.clearRect(0, 0, exportWidth, exportHeight);
    drawCaptionCueOverlay(
      ctx,
      exportWidth,
      exportHeight,
      project.settings.width,
      orderedCaptions[i],
      style
    );
    const pngBytes = await canvasToPngBytes(canvas);
    const capPath = `${tempDir}\\cap_${i}.png`;
    await saveExportPng(capPath, pngBytes);
    cuePathMap.set(i, capPath);
  }

  const captionSegments: ExportCaptionSegment[] = planned.map((slot) => ({
    start: slot.start,
    end: slot.end,
    pngPath: slot.cueIndex === null ? blankPngPath : cuePathMap.get(slot.cueIndex) ?? blankPngPath,
  }));

  return { textOverlays, captionSegments, blankPngPath };
}
