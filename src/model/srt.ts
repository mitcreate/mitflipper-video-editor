import { CaptionCue, generateId } from "./project";

/**
 * Parses an SRT timestamp like "00:01:23,450" or "00:01:23.450" or "01:23,450" into seconds.
 */
export function parseSrtTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s) || h < 0 || m < 0 || s < 0) {
      throw new Error(`Invalid SRT timestamp: "${raw}"`);
    }
    return Number((h * 3600 + m * 60 + s).toFixed(3));
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s) || m < 0 || s < 0) {
      throw new Error(`Invalid SRT timestamp: "${raw}"`);
    }
    return Number((m * 60 + s).toFixed(3));
  }
  throw new Error(`Invalid SRT timestamp format: "${raw}"`);
}

/**
 * Formats seconds into standard SRT timestamp "HH:MM:SS,mmm".
 */
export function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return (
    String(h).padStart(2, "0") +
    ":" +
    String(m).padStart(2, "0") +
    ":" +
    String(s).padStart(2, "0") +
    "," +
    String(ms).padStart(3, "0")
  );
}

/**
 * Parses UTF-8 SRT subtitle content (supporting Hindi Devanagari Unicode, BOM, CRLF/LF,
 * multiline cues, optional cue index numbers, and strict time bounds).
 */
export function parseSrt(content: string): CaptionCue[] {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: CaptionCue[] = [];

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    if (lines.length === 0) continue;

    let timeLineIdx = 0;
    if (/^\d+$/.test(lines[0].trim()) && lines.length >= 2) {
      timeLineIdx = 1;
    }

    const timeLine = lines[timeLineIdx] ?? "";
    const arrowMatch = timeLine.match(
      /^(\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/
    );
    if (!arrowMatch) {
      throw new Error(`Malformed SRT timing line: "${timeLine}"`);
    }

    const start = parseSrtTimestamp(arrowMatch[1]);
    const end = parseSrtTimestamp(arrowMatch[2]);
    if (end <= start) {
      throw new Error(`SRT cue end (${end}s) must be greater than start (${start}s)`);
    }

    const textLines = lines
      .slice(timeLineIdx + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!textLines) continue;

    cues.push({
      id: generateId("cap"),
      start,
      end,
      text: textLines,
    });
  }

  return sortAndNormalizeCaptions(cues);
}

/**
 * Serializes captions into clean standard SRT string ordered chronologically.
 */
export function formatSrt(cues: CaptionCue[]): string {
  const ordered = sortAndNormalizeCaptions(cues);
  return ordered
    .map((c, idx) => {
      return `${idx + 1}\n${formatSrtTimestamp(c.start)} --> ${formatSrtTimestamp(c.end)}\n${c.text.trim()}`;
    })
    .join("\n\n")
    .concat(ordered.length > 0 ? "\n" : "");
}

/**
 * Ensures deterministic chronological order and valid minimum cue durations (>= 0.05s).
 */
export function sortAndNormalizeCaptions(cues: CaptionCue[]): CaptionCue[] {
  return [...cues]
    .map((c) => {
      const start = Math.max(0, Number(c.start.toFixed(3)));
      const end = Math.max(start + 0.05, Number(c.end.toFixed(3)));
      return { ...c, start, end };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Finds caption cue(s) visible at `timelineSec`.
 */
export function findActiveCaptions(cues: CaptionCue[], timelineSec: number): CaptionCue[] {
  return cues.filter((c) => timelineSec >= c.start - 1e-6 && timelineSec < c.end - 1e-6);
}
