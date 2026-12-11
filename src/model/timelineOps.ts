import {
  Asset,
  Clip,
  generateId,
  getClipTimelineDuration,
  ProjectDocument,
  Track,
} from "./project";

export const MIN_CLIP_TIMELINE_SEC = 1 / 60;
const EPS = 1e-6;

export interface SnapResult {
  time: number;
  snappedTo: number | null;
}

export function collectSnapPoints(
  project: ProjectDocument,
  playheadSec: number,
  excludeClipIds: Set<string> = new Set()
): number[] {
  const points = new Set<number>([0, Math.max(0, playheadSec)]);
  for (const m of project.markers ?? []) {
    if (m.time >= 0) points.add(m.time);
  }
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (excludeClipIds.has(clip.id)) continue;
      points.add(clip.start);
      points.add(clip.start + getClipTimelineDuration(clip));
    }
  }
  return Array.from(points).sort((a, b) => a - b);
}

export function findSnapTarget(
  rawTimeSec: number,
  snapPoints: number[],
  pxPerSec: number,
  enabled: boolean,
  thresholdPx = 8
): SnapResult {
  const clamped = Math.max(0, rawTimeSec);
  if (!enabled || snapPoints.length === 0 || pxPerSec <= 0) {
    return { time: clamped, snappedTo: null };
  }
  const maxDeltaSec = thresholdPx / pxPerSec;
  let bestDist = maxDeltaSec;
  let bestPoint: number | null = null;
  for (const p of snapPoints) {
    const d = Math.abs(clamped - p);
    if (d <= bestDist) {
      bestDist = d;
      bestPoint = p;
    }
  }
  return bestPoint !== null
    ? { time: bestPoint, snappedTo: bestPoint }
    : { time: clamped, snappedTo: null };
}

export function computeTrimmedClip(
  clip: Clip,
  edge: "left" | "right",
  targetTimeSec: number,
  asset?: Asset
): Clip {
  const speed = clip.speed > 0 ? clip.speed : 1;
  const oldTimelineDur = getClipTimelineDuration(clip);
  const oldEndSec = clip.start + oldTimelineDur;
  const maxSourceOut =
    asset && asset.type !== "image" && asset.duration > 0
      ? asset.duration
      : Number.POSITIVE_INFINITY;

  if (edge === "left") {
    // Anchor right edge (oldEndSec). Earliest allowed start is when clip.in == 0.
    const earliestStart = Math.max(0, clip.start - clip.in / speed);
    const latestStart = oldEndSec - MIN_CLIP_TIMELINE_SEC;
    const clampedStart = Math.min(latestStart, Math.max(earliestStart, targetTimeSec));
    const deltaTimeline = clampedStart - clip.start;
    const nextIn = Math.max(0, clip.in + deltaTimeline * speed);
    // Keep out locked to avoid floating point drift unless clamping hits zero
    const nextOut = Math.max(nextIn + MIN_CLIP_TIMELINE_SEC * speed, clip.out);
    return {
      ...clip,
      start: Number(clampedStart.toFixed(6)),
      in: Number(nextIn.toFixed(6)),
      out: Number(nextOut.toFixed(6)),
    };
  }

  // Right edge: anchor clip.start & clip.in.
  const minEnd = clip.start + MIN_CLIP_TIMELINE_SEC;
  const maxEnd = Number.isFinite(maxSourceOut)
    ? clip.start + Math.max(MIN_CLIP_TIMELINE_SEC, (maxSourceOut - clip.in) / speed)
    : Number.POSITIVE_INFINITY;
  const clampedEnd = Math.min(maxEnd, Math.max(minEnd, targetTimeSec));
  const nextOut = Math.min(
    maxSourceOut,
    Math.max(clip.in + MIN_CLIP_TIMELINE_SEC * speed, clip.in + (clampedEnd - clip.start) * speed)
  );
  return {
    ...clip,
    out: Number(nextOut.toFixed(6)),
  };
}

export function canSplitClipAt(clip: Clip, playheadSec: number): boolean {
  const dur = getClipTimelineDuration(clip);
  const end = clip.start + dur;
  return (
    playheadSec - clip.start >= MIN_CLIP_TIMELINE_SEC - EPS &&
    end - playheadSec >= MIN_CLIP_TIMELINE_SEC - EPS
  );
}

export function splitClipAt(clip: Clip, playheadSec: number): [Clip, Clip] | null {
  if (!canSplitClipAt(clip, playheadSec)) {
    return null;
  }
  const speed = clip.speed > 0 ? clip.speed : 1;
  const sourceSplit = clip.in + (playheadSec - clip.start) * speed;
  if (sourceSplit <= clip.in + EPS || sourceSplit >= clip.out - EPS) {
    return null;
  }

  const leftOut = Number(sourceSplit.toFixed(6));
  const rightStart = Number(
    (clip.start + (leftOut - clip.in) / speed).toFixed(6)
  );
  const left: Clip = {
    ...structuredClone(clip),
    out: leftOut,
  };
  const right: Clip = {
    ...structuredClone(clip),
    id: generateId("clip"),
    in: leftOut,
    start: rightStart,
  };
  return [left, right];
}

/**
 * Ensures no two clips on the same track automatically overlap each other by
 * preserving start order and shifting any colliding later clip flush to the end
 * of the preceding clip.
 */
export function resolveTrackClipsNonOverlapping(
  clips: Clip[],
  priorityIds?: Set<string>
): Clip[] {
  const sorted = [...clips].sort((a, b) => {
    const diff = a.start - b.start;
    if (Math.abs(diff) <= EPS && priorityIds) {
      const aPri = priorityIds.has(a.id) ? 0 : 1;
      const bPri = priorityIds.has(b.id) ? 0 : 1;
      if (aPri !== bPri) return aPri - bPri;
    }
    return diff;
  });

  let cursorEnd = 0;
  return sorted.map((clip) => {
    const dur = getClipTimelineDuration(clip);
    const nextStart =
      clip.start < cursorEnd - EPS
        ? Number(cursorEnd.toFixed(6))
        : Math.max(0, clip.start);
    cursorEnd = nextStart + dur;
    if (Math.abs(nextStart - clip.start) > EPS) {
      return { ...clip, start: nextStart };
    }
    return clip;
  });
}

function getFreeTrackIntervals(
  staticClips: Clip[],
  minWidth: number
): Array<{ start: number; end: number }> {
  const sorted = [...staticClips].sort((a, b) => a.start - b.start);
  const free: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const c of sorted) {
    const cEnd = c.start + getClipTimelineDuration(c);
    if (c.start - cursor >= minWidth - EPS) {
      free.push({ start: cursor, end: c.start });
    }
    cursor = Math.max(cursor, cEnd);
  }
  free.push({ start: cursor, end: Number.POSITIVE_INFINITY });
  return free;
}

/**
 * Finds the nearest non-overlapping start >= desiredStart for newly inserted/pasted clips.
 */
export function findNonOverlappingInsertStart(
  clips: Clip[],
  desiredStart: number,
  dur: number,
  excludeIds: Set<string> = new Set()
): number {
  const safeDesired = Math.max(0, desiredStart);
  const safeDur = Math.max(MIN_CLIP_TIMELINE_SEC, dur);
  const sorted = clips
    .filter((c) => !excludeIds.has(c.id))
    .sort((a, b) => a.start - b.start);

  let candidate = safeDesired;
  for (const c of sorted) {
    const cEnd = c.start + getClipTimelineDuration(c);
    if (cEnd <= candidate + EPS) continue;
    if (candidate + safeDur <= c.start + EPS) break;
    candidate = cEnd;
  }
  return Number(candidate.toFixed(6));
}

/**
 * Clamps a moved clip start to the nearest non-overlapping slot on a track.
 * Clips stop flush against neighbors rather than overlapping unless overridden with Alt.
 */
export function clampNonOverlappingClipStart(
  staticClips: Clip[],
  desiredStart: number,
  dur: number
): number {
  const safeDesired = Math.max(0, desiredStart);
  const safeDur = Math.max(MIN_CLIP_TIMELINE_SEC, dur);
  const free = getFreeTrackIntervals(staticClips, safeDur);

  let bestStart = safeDesired;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const gap of free) {
    const maxStart = Number.isFinite(gap.end)
      ? Math.max(gap.start, gap.end - safeDur)
      : Number.POSITIVE_INFINITY;
    const clamped = Math.min(maxStart, Math.max(gap.start, safeDesired));
    const dist = Math.abs(clamped - safeDesired);
    if (dist < bestDist - EPS) {
      bestDist = dist;
      bestStart = clamped;
    }
  }
  return Number(Math.max(0, bestStart).toFixed(6));
}

/**
 * Clamps trim edge time against immediate neighbors on the same track unless
 * manual overlap override (Alt key) is active.
 */
export function clampTrimTimeToNeighbors(
  clips: Clip[],
  clipId: string,
  edge: "left" | "right",
  targetTimeSec: number
): number {
  const target = clips.find((c) => c.id === clipId);
  if (!target) return targetTimeSec;
  const targetStart = target.start;
  const targetEnd = target.start + getClipTimelineDuration(target);

  if (edge === "left") {
    let prevEnd = 0;
    for (const c of clips) {
      if (c.id === clipId) continue;
      const cEnd = c.start + getClipTimelineDuration(c);
      if (cEnd <= targetStart + EPS && cEnd > prevEnd) {
        prevEnd = cEnd;
      }
    }
    return Math.max(prevEnd, targetTimeSec);
  }

  let nextStart = Number.POSITIVE_INFINITY;
  for (const c of clips) {
    if (c.id === clipId) continue;
    if (c.start >= targetEnd - EPS && c.start < nextStart) {
      nextStart = c.start;
    }
  }
  return Math.min(nextStart, targetTimeSec);
}

/**
 * Computes a collision-free horizontal deltaSec when dragging clips on a track.
 */
export function clampMoveDeltaForClips(
  targetTrackClips: Clip[],
  movingClips: Array<{ clipId: string; origStart: number; dur: number }>,
  rawDeltaSec: number
): number {
  if (movingClips.length === 0) return rawDeltaSec;
  const movingIds = new Set(movingClips.map((m) => m.clipId));
  const staticClips = targetTrackClips.filter((c) => !movingIds.has(c.id));
  const minOrig = Math.min(...movingClips.map((m) => m.origStart));
  const maxOrigEnd = Math.max(...movingClips.map((m) => m.origStart + m.dur));
  const groupSpan = Math.max(MIN_CLIP_TIMELINE_SEC, maxOrigEnd - minOrig);

  const desiredGroupStart = Math.max(0, minOrig + rawDeltaSec);
  const clampedGroupStart = clampNonOverlappingClipStart(
    staticClips,
    desiredGroupStart,
    groupSpan
  );
  return Number((clampedGroupStart - minOrig).toFixed(6));
}

/**
 * Deletes specified clip IDs on a single unlocked track and ripples subsequent clips
 * leftwards without producing negative timestamps or corrupting overlapping clips.
 */
export function rippleDeleteOnTrack(track: Track, deleteIds: Set<string>): Track {
  if (track.locked) return track;

  const sorted = [...track.clips].sort((a, b) => a.start - b.start);
  const removedIntervals = sorted
    .filter((c) => deleteIds.has(c.id))
    .map((c) => ({
      start: c.start,
      end: c.start + getClipTimelineDuration(c),
    }));

  if (removedIntervals.length === 0) return track;

  // Merge overlapping removed intervals so double/overlapping removals shift cleanly
  const merged: Array<{ start: number; end: number }> = [];
  for (const iv of removedIntervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end + EPS) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }

  const remaining = sorted
    .filter((c) => !deleteIds.has(c.id))
    .map((c) => {
      const origStart = c.start;
      let shift = 0;
      let floorStart = 0;

      for (const iv of merged) {
        const ivDur = iv.end - iv.start;
        if (origStart >= iv.end - EPS) {
          shift += ivDur;
        } else if (origStart > iv.start + EPS && origStart < iv.end - EPS) {
          // Partially overlapping clip starts inside deleted span: clamp to deleted start
          const partial = origStart - iv.start;
          shift += partial;
          floorStart = Math.max(floorStart, iv.start - (shift - partial));
        }
      }

      const nextStart = Math.max(floorStart, Math.max(0, origStart - shift));
      return {
        ...c,
        start: Number(nextStart.toFixed(6)),
      };
    });

  return {
    ...track,
    clips: resolveTrackClipsNonOverlapping(remaining),
  };
}

export interface CopiedClipItem {
  trackId: string;
  trackKind: Track["kind"];
  offsetStart: number;
  clip: Clip;
}

export function buildClipboardFromSelection(
  project: ProjectDocument,
  selectedClipIds: Set<string>
): CopiedClipItem[] {
  const picked: Array<{ trackId: string; trackKind: Track["kind"]; clip: Clip }> = [];
  let minStart = Number.POSITIVE_INFINITY;

  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (selectedClipIds.has(clip.id)) {
        picked.push({ trackId: track.id, trackKind: track.kind, clip });
        if (clip.start < minStart) minStart = clip.start;
      }
    }
  }

  if (picked.length === 0) return [];
  return picked.map((item) => ({
    trackId: item.trackId,
    trackKind: item.trackKind,
    offsetStart: Number((item.clip.start - minStart).toFixed(6)),
    clip: structuredClone(item.clip),
  }));
}

export function findClipsAtPlayhead(
  project: ProjectDocument,
  playheadSec: number
): Array<{ trackId: string; clip: Clip }> {
  const hits: Array<{ trackId: string; clip: Clip }> = [];
  for (const track of project.tracks) {
    if (track.locked) continue;
    for (const clip of track.clips) {
      if (canSplitClipAt(clip, playheadSec)) {
        hits.push({ trackId: track.id, clip });
      }
    }
  }
  return hits;
}

export interface FollowScrollParams {
  playheadSec: number;
  pxPerSec: number;
  scrollLeft: number;
  viewportWidth: number;
  maxScrollLeft: number;
  isPlaying: boolean;
}

/**
 * Keeps the red timeline playhead visible within the canvas viewport.
 * During active playback it triggers early lookahead paging (~15% left anchor when
 * advancing past the right margin, or ~85% when shuttling backwards) so the cursor
 * never runs off-screen. When paused, it only scrolls if the cursor falls outside
 * the visible viewport (e.g. external seek, preview scrub, arrow step, or zoom).
 */
export function computeFollowScrollLeft({
  playheadSec,
  pxPerSec,
  scrollLeft,
  viewportWidth,
  maxScrollLeft,
  isPlaying,
}: FollowScrollParams): number {
  if (maxScrollLeft <= 0 || viewportWidth <= 0 || pxPerSec <= 0) {
    return 0;
  }

  const playheadPx = Math.max(0, playheadSec) * pxPerSec;
  const relX = playheadPx - scrollLeft;
  const rightThreshold = isPlaying
    ? viewportWidth - Math.min(48, Math.max(16, viewportWidth * 0.08))
    : viewportWidth - 6;
  const leftThreshold = isPlaying
    ? Math.min(24, Math.max(8, viewportWidth * 0.03))
    : 6;

  if (relX > rightThreshold) {
    const target = playheadPx - viewportWidth * 0.15;
    return Math.min(maxScrollLeft, Math.max(0, Math.round(target)));
  }

  if (relX < leftThreshold && scrollLeft > 0) {
    const isFarOffscreenLeft = relX < -viewportWidth * 0.15;
    const anchorRatio = isFarOffscreenLeft || !isPlaying ? 0.2 : 0.85;
    const target = playheadPx - viewportWidth * anchorRatio;
    return Math.min(maxScrollLeft, Math.max(0, Math.round(target)));
  }

  return scrollLeft;
}

export type AutoProxyMode = "smart" | "always" | "manual";

/**
 * Determines whether a newly imported asset should automatically enqueue a
 * background 540p transcode. In "smart" mode (default for fast 1-click ready
 * imports), standard <=1080p browser-playable containers (.mp4/.webm/.mov/.m4v
 * up to 60fps) play natively right away via WebCodecs / HTMLVideoElement, while
 * heavy >1080p (2.7K/4K), >60fps, or unsupported formats (.mkv/.avi/.ts) get
 * automatic background proxies.
 */
export function shouldAutoGenerateProxy(
  asset: Pick<Asset, "type" | "width" | "height" | "fps" | "path">,
  mode: string | undefined = "smart"
): boolean {
  if (asset.type !== "video" || mode === "manual") {
    return false;
  }
  if (mode === "always") {
    return true;
  }
  const longEdge = Math.max(asset.width || 0, asset.height || 0);
  const shortEdge = Math.min(asset.width || 0, asset.height || 0);
  if (longEdge > 1920 || shortEdge > 1080) {
    return true;
  }
  if ((asset.fps || 0) > 60) {
    return true;
  }
  const ext = asset.path.split(".").pop()?.toLowerCase() ?? "";
  return !["mp4", "m4v", "mov", "webm"].includes(ext);
}

/**
 * Finds the nearest cut/clip edge, marker, start (0), or end boundary strictly
 * before (dir = -1) or after (dir = 1) `currentSec`.
 */
export function findAdjacentEditPoint(
  project: ProjectDocument,
  currentSec: number,
  dir: -1 | 1
): number {
  const pts = new Set<number>([0]);
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const end = clip.start + getClipTimelineDuration(clip);
      pts.add(Number(Math.max(0, clip.start).toFixed(4)));
      pts.add(Number(Math.max(0, end).toFixed(4)));
      if (end > maxEnd) maxEnd = end;
    }
  }
  for (const m of project.markers ?? []) {
    if (m.time >= 0) pts.add(Number(m.time.toFixed(4)));
    if (m.time > maxEnd) maxEnd = m.time;
  }
  for (const cap of project.captions ?? []) {
    pts.add(Number(Math.max(0, cap.start).toFixed(4)));
    pts.add(Number(Math.max(0, cap.end).toFixed(4)));
    if (cap.end > maxEnd) maxEnd = cap.end;
  }
  if (maxEnd > 0) pts.add(Number(maxEnd.toFixed(4)));

  const sorted = Array.from(pts).sort((a, b) => a - b);
  const tol = 0.025;
  if (dir < 0) {
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i] < currentSec - tol) return sorted[i];
    }
    return 0;
  }
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i] > currentSec + tol) return sorted[i];
  }
  return maxEnd > 0 ? Number(maxEnd.toFixed(4)) : Math.max(0, currentSec);
}

/**
 * Parses seconds ("95.5"), mm:ss ("1:35.5"), or hh:mm:ss ("0:01:35") strings.
 */
export function parseTimecodeInput(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    const val = Number(cleaned);
    return Number.isFinite(val) ? Math.max(0, val) : null;
  }
  const parts = cleaned.split(":").map((p) => p.trim());
  if (parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  if (parts.length === 2) {
    return Math.max(0, Number(parts[0]) * 60 + Number(parts[1]));
  }
  if (parts.length === 3) {
    return Math.max(
      0,
      Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])
    );
  }
  return null;
}
