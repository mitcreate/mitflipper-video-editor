import { evaluateAnimatedTransform } from "../model/keyframes";
import {
  CaptionCue,
  CaptionStyle,
  Clip,
  getClipTimelineDuration,
  TextOverlayData,
} from "../model/project";

/**
 * Shared linear fade factor [0..1] for video/text opacity and audio gain fades.
 */
export function computeClipFadeFactor(clip: Clip, timelineSec: number): number {
  const dur = getClipTimelineDuration(clip);
  if (dur <= 0) return 0;
  const elapsed = Math.max(0, Math.min(dur, timelineSec - clip.start));
  let factor = 1;
  const fadeIn = Math.max(0, clip.fadeIn ?? 0);
  const fadeOut = Math.max(0, clip.fadeOut ?? 0);

  if (fadeIn > 0 && elapsed < fadeIn) {
    factor = Math.min(factor, elapsed / fadeIn);
  }
  const rem = dur - elapsed;
  if (fadeOut > 0 && rem < fadeOut) {
    factor = Math.min(factor, rem / fadeOut);
  }
  return Math.max(0, Math.min(1, factor));
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  rawText: string,
  maxLineWidth: number
): string[] {
  const paragraphs = rawText.split(/\r?\n/);
  const out: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxLineWidth) {
        current = candidate;
      } else {
        out.push(current);
        current = words[i];
      }
    }
    out.push(current);
  }
  return out;
}

export function drawTextOverlayClip(
  ctx: CanvasRenderingContext2D,
  cw: number,
  ch: number,
  projectW: number,
  projectH: number,
  clip: Clip,
  timelineSec: number
): void {
  const data: TextOverlayData | undefined = clip.textData;
  if (!data || !data.text.trim()) return;

  const tr = evaluateAnimatedTransform(clip, timelineSec);
  const fade = computeClipFadeFactor(clip, timelineSec);
  const alpha = Math.max(0, Math.min(1, tr.opacity * fade));
  if (alpha <= 0.002) return;

  const scaleFactor = cw / Math.max(1, projectW);
  const fontSizePx = Math.max(10, Math.round(data.fontSize * scaleFactor));
  const weight = data.bold ? "700" : "400";
  const fontCss = `${weight} ${fontSizePx}px "${data.fontFamily}", "Noto Sans Devanagari", "Noto Sans", sans-serif`;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = fontCss;
  ctx.textBaseline = "middle";
  ctx.textAlign = data.align;

  const cx = cw / 2 + (tr.x / Math.max(1, projectW)) * cw;
  const cy = ch / 2 + (tr.y / Math.max(1, projectH)) * ch;

  ctx.translate(cx, cy);
  ctx.rotate((tr.rotation * Math.PI) / 180);
  ctx.scale(tr.scaleX * (tr.flipH ? -1 : 1), tr.scaleY * (tr.flipV ? -1 : 1));

  const maxLineWidth = Math.max(80, cw * 0.86);
  const lines = wrapTextLines(ctx, data.text, maxLineWidth);
  const lineHeight = fontSizePx * 1.28;
  const totalTextH = lines.length * lineHeight;

  let maxMeasuredW = 0;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    if (w > maxMeasuredW) maxMeasuredW = w;
  }

  const anchorX =
    data.align === "left"
      ? -maxMeasuredW / 2
      : data.align === "right"
        ? maxMeasuredW / 2
        : 0;

  if (data.bgColor && data.bgColor.trim().length > 0) {
    const pad = Math.max(4, data.bgPadding * scaleFactor);
    const boxX = -maxMeasuredW / 2 - pad;
    const boxY = -totalTextH / 2 - pad * 0.6;
    const boxW = maxMeasuredW + pad * 2;
    const boxH = totalTextH + pad * 1.2;
    const radius = Math.min(12 * scaleFactor, boxH * 0.25);

    ctx.fillStyle = data.bgColor;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, radius);
    ctx.fill();
  }

  const outlineW = Math.max(0, data.outlineWidth * scaleFactor);
  for (let i = 0; i < lines.length; i++) {
    const ly = -totalTextH / 2 + (i + 0.5) * lineHeight;
    if (data.shadowBlur > 0 && data.shadowColor) {
      ctx.shadowColor = data.shadowColor;
      ctx.shadowBlur = data.shadowBlur * scaleFactor;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 2 * scaleFactor;
    } else {
      ctx.shadowBlur = 0;
    }

    if (outlineW > 0 && data.outlineColor) {
      ctx.lineJoin = "round";
      ctx.strokeStyle = data.outlineColor;
      ctx.lineWidth = outlineW * 2;
      ctx.strokeText(lines[i], anchorX, ly);
    }

    ctx.fillStyle = data.color || "#ffffff";
    ctx.fillText(lines[i], anchorX, ly);
  }

  ctx.restore();
}

export function drawCaptionCueOverlay(
  ctx: CanvasRenderingContext2D,
  cw: number,
  ch: number,
  projectW: number,
  cue: CaptionCue,
  style: CaptionStyle
): void {
  if (!cue.text.trim()) return;
  const scaleFactor = cw / Math.max(1, projectW);
  const fontSizePx = Math.max(10, Math.round(style.fontSize * scaleFactor));
  const weight = style.bold ? "700" : "400";

  ctx.save();
  ctx.font = `${weight} ${fontSizePx}px "${style.fontFamily}", "Noto Sans Devanagari", "Noto Sans", sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = style.align;

  const maxLineWidth = Math.max(80, cw * 0.84);
  const lines = wrapTextLines(ctx, cue.text, maxLineWidth);
  const lineHeight = fontSizePx * 1.26;
  const totalH = lines.length * lineHeight;

  let maxMeasuredW = 0;
  for (const l of lines) {
    const w = ctx.measureText(l).width;
    if (w > maxMeasuredW) maxMeasuredW = w;
  }

  const yPos = Math.max(0.08, Math.min(0.95, style.positionY)) * ch;
  const centerX = cw / 2;
  const anchorX =
    style.align === "left"
      ? centerX - maxMeasuredW / 2
      : style.align === "right"
        ? centerX + maxMeasuredW / 2
        : centerX;

  if (style.bgColor && style.bgColor.trim().length > 0) {
    const padX = 14 * scaleFactor;
    const padY = 8 * scaleFactor;
    ctx.fillStyle = style.bgColor;
    ctx.beginPath();
    ctx.roundRect(
      centerX - maxMeasuredW / 2 - padX,
      yPos - totalH / 2 - padY,
      maxMeasuredW + padX * 2,
      totalH + padY * 2,
      8 * scaleFactor
    );
    ctx.fill();
  }

  const outlineW = Math.max(0, style.outlineWidth * scaleFactor);
  for (let i = 0; i < lines.length; i++) {
    const ly = yPos - totalH / 2 + (i + 0.5) * lineHeight;
    if (outlineW > 0 && style.outlineColor) {
      ctx.lineJoin = "round";
      ctx.strokeStyle = style.outlineColor;
      ctx.lineWidth = outlineW * 2;
      ctx.strokeText(lines[i], anchorX, ly);
    }
    ctx.fillStyle = style.color || "#ffffff";
    ctx.fillText(lines[i], anchorX, ly);
  }
  ctx.restore();
}
