import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Crosshair, Lock, Unlock, Volume2, VolumeX } from "lucide-react";
import {
  Asset,
  Clip,
  getClipTimelineDuration,
  getProjectDuration,
  ProjectDocument,
  Track,
} from "../model/project";
import {
  clampMoveDeltaForClips,
  clampTrimTimeToNeighbors,
  collectSnapPoints,
  computeFollowScrollLeft,
  computeTrimmedClip,
  findNonOverlappingInsertStart,
  findSnapTarget,
} from "../model/timelineOps";
import {
  getLazyThumbnailUrl,
  getWaveformPeaks,
  WaveformData,
} from "../services/tauriBridge";

const RULER_H = 26;
const TRACK_H = 38;
const HEADER_W = 144;
const TRIM_HANDLE_PX = 7;

function drawWaveformStrip(
  ctx: CanvasRenderingContext2D,
  wf: WaveformData,
  clip: Clip,
  muted: boolean,
  drawStartPx: number,
  drawEndPx: number,
  stripY: number,
  stripH: number,
  timeFromX: (localX: number) => number
) {
  if (wf.peaks.length === 0 || drawEndPx <= drawStartPx || stripH <= 2) return;
  ctx.fillStyle = muted ? "#52525b" : "#34d399";
  const midY = stripY + stripH / 2;
  const maxAmpH = Math.max(2, stripH / 2 - 1);
  const barStep = 3;
  const volScale = Math.min(1.5, Math.max(0, clip.volume));

  for (let px = drawStartPx; px < drawEndPx; px += barStep) {
    const t0 = timeFromX(px);
    const t1 = timeFromX(px + barStep);
    const s0 = clip.in + (t0 - clip.start) * clip.speed;
    const s1 = clip.in + (t1 - clip.start) * clip.speed;
    const b0 = Math.max(0, Math.min(wf.peaks.length - 1, Math.floor(s0 * wf.binsPerSec)));
    const b1 = Math.max(b0, Math.min(wf.peaks.length - 1, Math.floor(s1 * wf.binsPerSec)));

    let peak = 0;
    for (let b = b0; b <= b1; b++) {
      const v = wf.peaks[b] ?? 0;
      if (v > peak) peak = v;
    }
    const visual = peak > 0 ? Math.min(1, Math.pow(peak * 1.4, 0.65) * volScale) : 0;
    const bh = Math.max(1, visual * maxAmpH);
    ctx.fillRect(px, midY - bh, 2, bh * 2);
  }
}

export interface BinDragPayload {
  asset: Asset;
  clientX: number;
  clientY: number;
}

interface TimelineEditorProps {
  project: ProjectDocument;
  playheadSec: number;
  isPlaying: boolean;
  followPlayhead: boolean;
  selectedClipIds: Set<string>;
  snapEnabled: boolean;
  pxPerSec: number;
  binDrag: BinDragPayload | null;
  markInSec?: number | null;
  markOutSec?: number | null;
  onPlayheadChange: (sec: number) => void;
  onZoomChange: (pxPerSec: number, anchorSec?: number) => void;
  onSelectClips: (ids: Set<string>) => void;
  onMoveClips: (
    updates: Array<{ clipId: string; targetTrackId: string; newStart: number }>,
    allowOverlap?: boolean
  ) => void;
  onTrimClip: (
    clipId: string,
    edge: "left" | "right",
    newTimeSec: number,
    allowOverlap?: boolean
  ) => void;
  onDropAsset: (trackId: string, asset: Asset, startSec: number) => void;
  onToggleMute: (trackId: string) => void;
  onToggleLock: (trackId: string) => void;
  onRemoveMarker: (markerId: string) => void;
  onUpdateMarker?: (
    markerId: string,
    patch: { time?: number; label?: string; color?: string }
  ) => void;
  onOpenMarkerEditor?: (markerId: string) => void;
}

type DragInteraction =
  | { kind: "scrub" }
  | {
      kind: "pan";
      startMouseX: number;
      origScrollLeft: number;
    }
  | {
      kind: "marker";
      markerId: string;
      origTime: number;
      previewTimeSec: number;
      startMouseX: number;
      moved: boolean;
    }
  | {
      kind: "move";
      anchorClipId: string;
      startMouseX: number;
      startMouseY: number;
      initialClips: Array<{
        clipId: string;
        trackId: string;
        trackKind: Track["kind"];
        start: number;
        dur: number;
      }>;
      previewDeltaSec: number;
      previewTrackDelta: number;
      allowOverlap: boolean;
    }
  | {
      kind: "trim";
      clipId: string;
      edge: "left" | "right";
      origClip: Clip;
      asset?: Asset;
      previewTimeSec: number;
      allowOverlap: boolean;
    }
  | {
      kind: "marquee";
      startX: number;
      startY: number;
      currX: number;
      currY: number;
    };

function formatRulerTick(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function TimelineEditor({
  project,
  playheadSec,
  isPlaying,
  followPlayhead,
  selectedClipIds,
  snapEnabled,
  pxPerSec,
  binDrag,
  onPlayheadChange,
  onZoomChange,
  onSelectClips,
  onMoveClips,
  onTrimClip,
  onDropAsset,
  onToggleMute,
  onToggleLock,
  onRemoveMarker,
  markInSec = null,
  markOutSec = null,
  onUpdateMarker,
  onOpenMarkerEditor,
}: TimelineEditorProps) {
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [viewportSize, setViewportSize] = useState({ w: 900, h: RULER_H + TRACK_H * 4 });
  const [scrollLeft, setScrollLeft] = useState(0);
  const scrollLeftRef = useRef(scrollLeft);
  scrollLeftRef.current = scrollLeft;
  const manualWheelZoomRef = useRef(false);
  const [cursorStyle, setCursorStyle] = useState("default");
  const [snapLineSec, setSnapLineSec] = useState<number | null>(null);
  const [renderTick, setRenderTick] = useState(0);

  const dragRef = useRef<DragInteraction | null>(null);
  const thumbCacheRef = useRef<Map<string, HTMLImageElement | "loading" | "error">>(
    new Map()
  );
  const waveformCacheRef = useRef<Map<string, WaveformData | "loading" | "error">>(
    new Map()
  );
  const pendingDrawRef = useRef(false);

  const assetsById = useMemo(
    () => new Map(project.assets.map((a) => [a.id, a])),
    [project.assets]
  );

  const totalTimelineSec = Math.max(60, getProjectDuration(project) + 20);
  const totalCanvasWidthPx = Math.max(viewportSize.w, Math.ceil(totalTimelineSec * pxPerSec));
  const maxScrollLeft = Math.max(0, totalCanvasWidthPx - viewportSize.w);

  useEffect(() => {
    if (scrollLeft > maxScrollLeft) {
      scrollLeftRef.current = maxScrollLeft;
      setScrollLeft(maxScrollLeft);
    }
  }, [maxScrollLeft, scrollLeft]);

  // Keep the red timeline playhead inside the visible viewport during playback,
  // external seeks/steps, and toolbar zoom changes.
  useEffect(() => {
    if (manualWheelZoomRef.current) {
      manualWheelZoomRef.current = false;
      return;
    }
    if (!followPlayhead) return;
    if (dragRef.current) return;

    const currentScroll = Math.min(maxScrollLeft, scrollLeftRef.current);
    const nextScroll = computeFollowScrollLeft({
      playheadSec,
      pxPerSec,
      scrollLeft: currentScroll,
      viewportWidth: viewportSize.w,
      maxScrollLeft,
      isPlaying,
    });
    if (nextScroll !== scrollLeftRef.current) {
      scrollLeftRef.current = nextScroll;
      setScrollLeft(nextScroll);
    }
  }, [playheadSec, pxPerSec, isPlaying, followPlayhead, viewportSize.w, maxScrollLeft]);

  // Keep viewport sized to available container
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const measure = () => {
      setViewportSize({
        w: Math.max(200, el.clientWidth),
        h: RULER_H + project.tracks.length * TRACK_H,
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.tracks.length]);

  const scheduleRedraw = useCallback(() => {
    if (pendingDrawRef.current) return;
    pendingDrawRef.current = true;
    requestAnimationFrame(() => {
      pendingDrawRef.current = false;
      setRenderTick((t) => t + 1);
    });
  }, []);

  // Lazy fetch waveform only when visible clip enters viewport
  const ensureWaveform = useCallback(
    (asset: Asset) => {
      if (!asset.hasAudio && asset.type !== "audio") return null;
      const cached = waveformCacheRef.current.get(asset.hash);
      if (cached === "loading" || cached === "error") return null;
      if (cached) return cached;

      waveformCacheRef.current.set(asset.hash, "loading");
      const srcPath = asset.proxyPath ?? asset.path;
      void getWaveformPeaks(srcPath, asset.hash, 20)
        .then((wf) => {
          waveformCacheRef.current.set(asset.hash, wf);
          scheduleRedraw();
        })
        .catch(() => {
          waveformCacheRef.current.set(asset.hash, "error");
        });
      return null;
    },
    [scheduleRedraw]
  );

  // Lazy fetch thumbnail bucket only when visible in viewport
  const ensureThumb = useCallback(
    (asset: Asset, timeSec: number) => {
      if (asset.type === "audio") return null;
      const bucket = asset.type === "image" ? 0 : Math.floor(Math.max(0, timeSec) / 2) * 2;
      const key = `${asset.hash}_${bucket}`;
      const cached = thumbCacheRef.current.get(key);
      if (cached === "loading" || cached === "error") return null;
      if (cached) return cached;

      thumbCacheRef.current.set(key, "loading");
      void getLazyThumbnailUrl(asset.path, asset.hash, bucket, asset.type)
        .then((url) => {
          const img = new Image();
          img.onload = () => {
            thumbCacheRef.current.set(key, img);
            scheduleRedraw();
          };
          img.onerror = () => {
            thumbCacheRef.current.set(key, "error");
          };
          img.src = url;
        })
        .catch(() => {
          thumbCacheRef.current.set(key, "error");
        });
      return null;
    },
    [scheduleRedraw]
  );

  const timeFromX = useCallback(
    (localX: number) => Math.max(0, (localX + scrollLeft) / pxPerSec),
    [scrollLeft, pxPerSec]
  );

  const xFromTime = useCallback(
    (sec: number) => sec * pxPerSec - scrollLeft,
    [scrollLeft, pxPerSec]
  );

  const trackIndexFromY = useCallback(
    (localY: number) => {
      if (localY < RULER_H) return -1;
      const idx = Math.floor((localY - RULER_H) / TRACK_H);
      return idx >= 0 && idx < project.tracks.length ? idx : -1;
    },
    [project.tracks.length]
  );

  const hitTestClip = useCallback(
    (localX: number, localY: number): {
      trackIndex: number;
      track: Track;
      clip: Clip;
      edge: "left" | "right" | "body";
    } | null => {
      const tIdx = trackIndexFromY(localY);
      if (tIdx < 0) return null;
      const track = project.tracks[tIdx];
      // Search top-most (last) first
      for (let i = track.clips.length - 1; i >= 0; i--) {
        const clip = track.clips[i];
        const x1 = xFromTime(clip.start);
        const w = Math.max(8, getClipTimelineDuration(clip) * pxPerSec);
        const x2 = x1 + w;
        if (localX >= x1 - 3 && localX <= x2 + 3) {
          if (localX <= x1 + TRIM_HANDLE_PX && w >= 14) {
            return { trackIndex: tIdx, track, clip, edge: "left" };
          }
          if (localX >= x2 - TRIM_HANDLE_PX && w >= 14) {
            return { trackIndex: tIdx, track, clip, edge: "right" };
          }
          return { trackIndex: tIdx, track, clip, edge: "body" };
        }
      }
      return null;
    },
    [trackIndexFromY, project.tracks, xFromTime, pxPerSec]
  );

  // Compute drop preview from MediaBin pointer drag
  const binDropPreview = useMemo(() => {
    if (!binDrag || !canvasRef.current) return null;
    const rect = canvasRef.current.getBoundingClientRect();
    if (
      binDrag.clientX < rect.left ||
      binDrag.clientX > rect.right ||
      binDrag.clientY < rect.top + RULER_H ||
      binDrag.clientY > rect.bottom
    ) {
      return null;
    }
    const localX = binDrag.clientX - rect.left;
    const localY = binDrag.clientY - rect.top;
    const tIdx = trackIndexFromY(localY);
    if (tIdx < 0) return null;
    const track = project.tracks[tIdx];
    if (track.locked) return null;
    if (track.kind === "video" && binDrag.asset.type === "audio") return null;
    if (track.kind === "audio" && binDrag.asset.type === "image") return null;

    const rawStart = timeFromX(localX);
    const snaps = collectSnapPoints(project, playheadSec);
    const snapped = findSnapTarget(rawStart, snaps, pxPerSec, snapEnabled);
    const dur = binDrag.asset.duration > 0 ? binDrag.asset.duration : 5;
    const safeStart = findNonOverlappingInsertStart(track.clips, snapped.time, dur);
    return {
      trackIndex: tIdx,
      trackId: track.id,
      startSec: safeStart,
      snappedTo: snapped.snappedTo,
      duration: dur,
    };
  }, [binDrag, trackIndexFromY, project, playheadSec, timeFromX, pxPerSec, snapEnabled]);

  // Handle release of MediaBin drag directly over timeline
  const prevBinDragRef = useRef<BinDragPayload | null>(null);
  useEffect(() => {
    const onGlobalUp = (ev: PointerEvent) => {
      const active = prevBinDragRef.current;
      if (!active || !canvasRef.current) return;
      const rect = canvasRef.current.getBoundingClientRect();
      if (
        ev.clientX >= rect.left &&
        ev.clientX <= rect.right &&
        ev.clientY >= rect.top + RULER_H &&
        ev.clientY <= rect.bottom
      ) {
        const localX = ev.clientX - rect.left;
        const localY = ev.clientY - rect.top;
        const tIdx = trackIndexFromY(localY);
        if (tIdx >= 0) {
          const track = project.tracks[tIdx];
          if (!track.locked) {
            const rawStart = timeFromX(localX);
            const snaps = collectSnapPoints(project, playheadSec);
            const snapped = findSnapTarget(rawStart, snaps, pxPerSec, snapEnabled);
            onDropAsset(track.id, active.asset, snapped.time);
          }
        }
      }
    };
    window.addEventListener("pointerup", onGlobalUp);
    return () => window.removeEventListener("pointerup", onGlobalUp);
  }, [project, playheadSec, pxPerSec, snapEnabled, trackIndexFromY, timeFromX, onDropAsset]);

  useEffect(() => {
    prevBinDragRef.current = binDrag;
  }, [binDrag]);

  // Draw virtualized high-DPI Canvas2D timeline
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = viewportSize;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = "#09090b";
    ctx.fillRect(0, 0, w, h);

    const viewStartSec = scrollLeft / pxPerSec;
    const viewEndSec = (scrollLeft + w) / pxPerSec;

    // Ruler background
    ctx.fillStyle = "#111114";
    ctx.fillRect(0, 0, w, RULER_H);
    ctx.strokeStyle = "#27272a";
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(w, RULER_H - 0.5);
    ctx.stroke();

    // Ticks
    const tickStep =
      pxPerSec >= 60 ? 1 : pxPerSec >= 24 ? 5 : pxPerSec >= 8 ? 15 : pxPerSec >= 2 ? 60 : 120;
    const firstTick = Math.floor(viewStartSec / tickStep) * tickStep;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#71717a";
    for (let t = firstTick; t <= viewEndSec + tickStep; t += tickStep) {
      const x = Math.round(xFromTime(t)) + 0.5;
      if (x < -40 || x > w + 40) continue;
      ctx.strokeStyle = "#27272a";
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - 10);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();

      ctx.strokeStyle = "#141418";
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, h);
      ctx.stroke();

      ctx.fillText(formatRulerTick(t), x + 4, 13);
    }

    // Tracks
    const drag = dragRef.current;
    const movePreviewMap = new Map<string, { targetTrackIdx: number; start: number }>();
    if (drag?.kind === "move") {
      for (const ic of drag.initialClips) {
        const origIdx = project.tracks.findIndex((tr) => tr.id === ic.trackId);
        let nextIdx = origIdx + drag.previewTrackDelta;
        nextIdx = Math.max(0, Math.min(project.tracks.length - 1, nextIdx));
        const targetTrack = project.tracks[nextIdx];
        if (!targetTrack || targetTrack.kind !== ic.trackKind || targetTrack.locked) {
          nextIdx = origIdx;
        }
        movePreviewMap.set(ic.clipId, {
          targetTrackIdx: nextIdx,
          start: Math.max(0, ic.start + drag.previewDeltaSec),
        });
      }
    }

    project.tracks.forEach((track, tIdx) => {
      const y = RULER_H + tIdx * TRACK_H;
      ctx.fillStyle = track.locked ? "#121216" : tIdx % 2 === 0 ? "#0c0c0f" : "#0a0a0d";
      ctx.fillRect(0, y, w, TRACK_H);

      ctx.strokeStyle = "#1f1f23";
      ctx.beginPath();
      ctx.moveTo(0, y + TRACK_H - 0.5);
      ctx.lineTo(w, y + TRACK_H - 0.5);
      ctx.stroke();

      if (track.locked) {
        ctx.fillStyle = "rgba(245, 158, 11, 0.04)";
        ctx.fillRect(0, y, w, TRACK_H);
      }
    });

    // Draw visible clips (O(visible) virtualized loop)
    project.tracks.forEach((track, tIdx) => {
      for (const origClip of track.clips) {
        let clip = origClip;
        let drawTrackIdx = tIdx;

        if (drag?.kind === "trim" && drag.clipId === origClip.id) {
          clip = computeTrimmedClip(origClip, drag.edge, drag.previewTimeSec, drag.asset);
        } else if (movePreviewMap.has(origClip.id)) {
          const mv = movePreviewMap.get(origClip.id)!;
          drawTrackIdx = mv.targetTrackIdx;
          clip = { ...origClip, start: mv.start };
        }

        const dur = getClipTimelineDuration(clip);
        const clipEnd = clip.start + dur;
        // Virtualization cull: skip offscreen clips completely!
        if (clipEnd < viewStartSec || clip.start > viewEndSec) {
          continue;
        }

        const x = Math.max(-20, xFromTime(clip.start));
        const xRight = Math.min(w + 20, xFromTime(clipEnd));
        const clipW = Math.max(4, xRight - x);
        const y = RULER_H + drawTrackIdx * TRACK_H + 4;
        const clipH = TRACK_H - 8;
        const isVideoTrack = track.kind === "video";
        const isSelected = selectedClipIds.has(clip.id);
        const asset = assetsById.get(clip.assetId);

        const isTextClip = clip.clipType === "text";

        // Clip body fill
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, y, clipW, clipH, 4);
        ctx.clip();

        ctx.fillStyle = isTextClip ? "#4c1d95" : isVideoTrack ? "#172554" : "#064e3b";
        ctx.fillRect(x, y, clipW, clipH);

        // Lazy video thumbnail strip inside visible region
        const trueClipX = xFromTime(clip.start);
        const drawStartPx = Math.max(x, 0);
        const drawEndPx = Math.min(xRight, w);
        const thumbH = asset?.hasAudio ? Math.round(clipH * 0.6) : clipH;

        if (!isTextClip && isVideoTrack && asset && asset.type !== "audio" && clipW > 24) {
          const thumbW = 72;
          const startSlot = Math.floor((drawStartPx - trueClipX) / thumbW);
          const endSlot = Math.ceil((drawEndPx - trueClipX) / thumbW);
          for (let s = startSlot; s < endSlot && s < startSlot + 14; s++) {
            const tx = trueClipX + s * thumbW;
            const localTime = ((tx - trueClipX) / pxPerSec) * clip.speed + clip.in;
            const img = ensureThumb(asset, localTime);
            if (img) {
              ctx.globalAlpha = 0.72;
              ctx.drawImage(img, tx, y, thumbW, thumbH);
              ctx.globalAlpha = 1;
            }
          }
          // Subtle label backdrop
          ctx.fillStyle = "rgba(9, 9, 11, 0.55)";
          ctx.fillRect(x, y, clipW, 15);
        }

        // Lazy audio waveform graph on BOTH audio clips AND video clips that have audio
        if (asset && (asset.hasAudio || asset.type === "audio")) {
          const wf = ensureWaveform(asset);
          const stripY = isVideoTrack ? y + thumbH : y + 14;
          const stripH = isVideoTrack ? clipH - thumbH : clipH - 15;
          if (isVideoTrack) {
            ctx.fillStyle = "rgba(4, 47, 46, 0.85)";
            ctx.fillRect(x, stripY, clipW, stripH);
          }
          if (wf) {
            drawWaveformStrip(
              ctx,
              wf,
              clip,
              track.muted,
              drawStartPx,
              drawEndPx,
              stripY,
              stripH,
              timeFromX
            );
          } else if (clipW > 80) {
            ctx.font = "9px ui-monospace, monospace";
            ctx.fillStyle = "rgba(167, 243, 208, 0.5)";
            ctx.fillText("waveform...", x + 6, stripY + stripH / 2 + 3);
          }
        }

        // Clip label
        if (clipW > 28) {
          ctx.font = "11px system-ui, -apple-system, sans-serif";
          ctx.fillStyle = "#f4f4f5";
          const revTag = clip.reversed ? "REV " : "";
          const spdTag = Math.abs(clip.speed - 1) > 0.01 ? `${clip.speed}x ` : "";
          const label = isTextClip
            ? `T: ${clip.textData?.text ?? "Text"} (${dur.toFixed(1)}s)`
            : `${revTag}${spdTag}${asset?.name ?? clip.assetId} (${dur.toFixed(1)}s)`;
          ctx.fillText(label, x + 6, y + 11, Math.max(10, clipW - 12));
        }

        // Transition entrance indicator wedge
        if (clip.transitionIn && clip.transitionIn.type !== "none" && clip.transitionIn.duration > 0) {
          const tw = Math.min(clipW * 0.45, clip.transitionIn.duration * pxPerSec);
          ctx.fillStyle = "rgba(250, 204, 21, 0.35)";
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + tw, y);
          ctx.lineTo(x, y + clipH);
          ctx.closePath();
          ctx.fill();
        }

        // Keyframe diamonds rendered along bottom of clip
        for (const kf of clip.keyframes ?? []) {
          const kx = xFromTime(clip.start + kf.time);
          if (kx < x || kx > xRight) continue;
          const ky = y + clipH - 6;
          ctx.fillStyle = "#facc15";
          ctx.beginPath();
          ctx.moveTo(kx, ky - 4);
          ctx.lineTo(kx + 4, ky);
          ctx.lineTo(kx, ky + 4);
          ctx.lineTo(kx - 4, ky);
          ctx.closePath();
          ctx.fill();
        }

        if (track.muted) {
          ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
          ctx.fillRect(x, y, clipW, clipH);
        }

        ctx.restore();

        // Clip border & trim handles
        ctx.strokeStyle = isSelected
          ? "#ffffff"
          : isTextClip
            ? "#a855f7"
            : isVideoTrack
              ? "#3b82f6"
              : "#10b981";
        ctx.lineWidth = isSelected ? 1.8 : 1;
        ctx.beginPath();
        ctx.roundRect(x + 0.5, y + 0.5, clipW - 1, clipH - 1, 4);
        ctx.stroke();

        if (isSelected && clipW > 18 && !track.locked) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(x + 2, y + 8, 2.5, clipH - 16);
          ctx.fillRect(x + clipW - 4.5, y + 8, 2.5, clipH - 16);
        }
      }
    });

    // Drop preview ghost from MediaBin
    if (binDropPreview) {
      const gx = xFromTime(binDropPreview.startSec);
      const gw = Math.max(12, binDropPreview.duration * pxPerSec);
      const gy = RULER_H + binDropPreview.trackIndex * TRACK_H + 4;
      ctx.fillStyle = "rgba(59, 130, 246, 0.25)";
      ctx.strokeStyle = "#60a5fa";
      ctx.lineWidth = 1.5;
      ctx.fillRect(gx, gy, gw, TRACK_H - 8);
      ctx.strokeRect(gx, gy, gw, TRACK_H - 8);
    }

    // Caption cue spans along bottom strip of ruler
    for (const cue of project.captions ?? []) {
      const cx0 = Math.max(0, xFromTime(cue.start));
      const cx1 = Math.min(w, xFromTime(cue.end));
      if (cx1 <= cx0 || cx1 < 0 || cx0 > w) continue;
      ctx.fillStyle = "rgba(56, 189, 248, 0.65)";
      ctx.fillRect(cx0, RULER_H - 4, Math.max(2, cx1 - cx0), 3);
    }

    // Marked In / Out span highlight + brackets
    if (markInSec !== null && markOutSec !== null) {
      const rStart = Math.min(markInSec, markOutSec);
      const rEnd = Math.max(markInSec, markOutSec);
      const rx0 = xFromTime(rStart);
      const rx1 = xFromTime(rEnd);
      if (rx1 > 0 && rx0 < w && rx1 - rx0 >= 1) {
        const clampedX0 = Math.max(0, rx0);
        const clampedX1 = Math.min(w, rx1);
        ctx.fillStyle = "rgba(16, 185, 129, 0.22)";
        ctx.fillRect(clampedX0, 0, clampedX1 - clampedX0, RULER_H);
        ctx.fillStyle = "rgba(16, 185, 129, 0.08)";
        ctx.fillRect(clampedX0, RULER_H, clampedX1 - clampedX0, h - RULER_H);
      }
    }

    for (const bound of [
      { sec: markInSec, label: "IN", color: "#34d399" },
      { sec: markOutSec, label: "OUT", color: "#fbbf24" },
    ]) {
      if (bound.sec === null || bound.sec === undefined) continue;
      const bx = Math.round(xFromTime(bound.sec)) + 0.5;
      if (bx < -20 || bx > w + 20) continue;
      ctx.save();
      ctx.strokeStyle = bound.color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx, h);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = bound.color;
      const tagW = bound.label === "IN" ? 16 : 22;
      const tagX = bound.label === "IN" ? bx : bx - tagW;
      ctx.fillRect(tagX, RULER_H - 11, tagW, 10);
      ctx.fillStyle = "#09090b";
      ctx.font = "bold 8px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(bound.label, tagX + 2, RULER_H - 3);
      ctx.restore();
    }

    // Markers on ruler
    for (const marker of project.markers ?? []) {
      const mTime =
        drag?.kind === "marker" && drag.markerId === marker.id
          ? drag.previewTimeSec
          : marker.time;
      const mx = xFromTime(mTime);
      if (mx < -40 || mx > w + 40) continue;
      const mColor = marker.color || "#f59e0b";

      ctx.save();
      ctx.strokeStyle = mColor;
      ctx.globalAlpha = 0.48;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx + 0.5, 17);
      ctx.lineTo(mx + 0.5, h);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = mColor;
      ctx.beginPath();
      ctx.moveTo(mx - 5, 2);
      ctx.lineTo(mx + 5, 2);
      ctx.lineTo(mx + 5, 11);
      ctx.lineTo(mx, 17);
      ctx.lineTo(mx - 5, 11);
      ctx.closePath();
      ctx.fill();

      const lbl = marker.label?.trim();
      if (lbl) {
        ctx.font = "600 9px system-ui, -apple-system, sans-serif";
        const shortLbl = lbl.length > 16 ? `${lbl.slice(0, 15)}…` : lbl;
        const tw = Math.ceil(ctx.measureText(shortLbl).width) + 8;
        ctx.save();
        ctx.fillStyle = "rgba(9, 9, 11, 0.85)";
        ctx.strokeStyle = mColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(mx + 7, 3, tw, 13, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#f4f4f5";
        ctx.fillText(shortLbl, mx + 11, 12.5);
        ctx.restore();
      }
    }

    // Snap guide vertical line
    const activeSnap = snapLineSec ?? binDropPreview?.snappedTo ?? null;
    if (activeSnap !== null) {
      const sx = Math.round(xFromTime(activeSnap)) + 0.5;
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, RULER_H);
      ctx.lineTo(sx, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Marquee selection box
    if (drag?.kind === "marquee") {
      const rx = Math.min(drag.startX, drag.currX);
      const ry = Math.min(drag.startY, drag.currY);
      const rw = Math.abs(drag.currX - drag.startX);
      const rh = Math.abs(drag.currY - drag.startY);
      ctx.fillStyle = "rgba(59, 130, 246, 0.18)";
      ctx.strokeStyle = "#60a5fa";
      ctx.lineWidth = 1;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
    }

    // Playhead
    const phX = Math.round(xFromTime(playheadSec)) + 0.5;
    if (phX >= -10 && phX <= w + 10) {
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(phX, 0);
      ctx.lineTo(phX, h);
      ctx.stroke();

      ctx.fillStyle = "#ef4444";
      ctx.beginPath();
      ctx.moveTo(phX - 6, 0);
      ctx.lineTo(phX + 6, 0);
      ctx.lineTo(phX + 6, 9);
      ctx.lineTo(phX, 16);
      ctx.lineTo(phX - 6, 9);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }, [
    project,
    playheadSec,
    selectedClipIds,
    pxPerSec,
    scrollLeft,
    viewportSize,
    assetsById,
    snapLineSec,
    binDropPreview,
    markInSec,
    markOutSec,
    renderTick,
    xFromTime,
    timeFromX,
    ensureThumb,
    ensureWaveform,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    // Middle-mouse drag OR Shift+drag on empty/tracks pans timeline horizontally
    if (e.button === 1 || (e.button === 2 && localY >= RULER_H)) {
      dragRef.current = {
        kind: "pan",
        startMouseX: localX,
        origScrollLeft: scrollLeftRef.current,
      };
      setCursorStyle("grabbing");
      return;
    }

    // Click on ruler -> right/alt click removes marker, click/drag marker moves or seeks, else scrub playhead
    if (localY < RULER_H) {
      const hitMarker = (project.markers ?? []).find(
        (m) => Math.abs(xFromTime(m.time) - localX) <= 8
      );
      if (e.altKey || e.button === 2) {
        if (hitMarker) {
          onRemoveMarker(hitMarker.id);
          return;
        }
      }
      if (hitMarker && e.button === 0) {
        dragRef.current = {
          kind: "marker",
          markerId: hitMarker.id,
          origTime: hitMarker.time,
          previewTimeSec: hitMarker.time,
          startMouseX: localX,
          moved: false,
        };
        scheduleRedraw();
        return;
      }
      dragRef.current = { kind: "scrub" };
      const raw = timeFromX(localX);
      const snaps = collectSnapPoints(project, playheadSec);
      const snapped = findSnapTarget(raw, snaps, pxPerSec, snapEnabled);
      setSnapLineSec(snapped.snappedTo);
      onPlayheadChange(snapped.time);
      return;
    }

    const hit = hitTestClip(localX, localY);
    if (!hit) {
      if (!e.ctrlKey && !e.shiftKey) {
        onSelectClips(new Set());
      }
      dragRef.current = {
        kind: "marquee",
        startX: localX,
        startY: localY,
        currX: localX,
        currY: localY,
      };
      scheduleRedraw();
      return;
    }

    if (hit.track.locked) {
      // Allow selection on locked track, block edits
      onSelectClips(new Set([hit.clip.id]));
      return;
    }

    let nextSel = new Set(selectedClipIds);
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      if (nextSel.has(hit.clip.id)) nextSel.delete(hit.clip.id);
      else nextSel.add(hit.clip.id);
      onSelectClips(nextSel);
      return;
    } else if (!nextSel.has(hit.clip.id)) {
      nextSel = new Set([hit.clip.id]);
      onSelectClips(nextSel);
    }

    if (hit.edge === "left" || hit.edge === "right") {
      dragRef.current = {
        kind: "trim",
        clipId: hit.clip.id,
        edge: hit.edge,
        origClip: structuredClone(hit.clip),
        asset: assetsById.get(hit.clip.assetId),
        previewTimeSec:
          hit.edge === "left"
            ? hit.clip.start
            : hit.clip.start + getClipTimelineDuration(hit.clip),
        allowOverlap: e.altKey,
      };
      return;
    }

    const initialClips: Array<{
      clipId: string;
      trackId: string;
      trackKind: Track["kind"];
      start: number;
      dur: number;
    }> = [];
    for (const tr of project.tracks) {
      if (tr.locked) continue;
      for (const c of tr.clips) {
        if (nextSel.has(c.id)) {
          initialClips.push({
            clipId: c.id,
            trackId: tr.id,
            trackKind: tr.kind,
            start: c.start,
            dur: getClipTimelineDuration(c),
          });
        }
      }
    }

    dragRef.current = {
      kind: "move",
      anchorClipId: hit.clip.id,
      startMouseX: localX,
      startMouseY: localY,
      initialClips,
      previewDeltaSec: 0,
      previewTrackDelta: 0,
      allowOverlap: e.altKey,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const drag = dragRef.current;

    if (!drag) {
      if (localY < RULER_H) {
        const hoverMarker = (project.markers ?? []).some(
          (m) => Math.abs(xFromTime(m.time) - localX) <= 8
        );
        setCursorStyle(hoverMarker ? "grab" : "ew-resize");
        return;
      }
      const hit = hitTestClip(localX, localY);
      if (!hit) setCursorStyle("default");
      else if (hit.track.locked) setCursorStyle("not-allowed");
      else if (hit.edge === "left" || hit.edge === "right") setCursorStyle("ew-resize");
      else setCursorStyle("grab");
      return;
    }

    if (drag.kind === "marker") {
      if (Math.abs(localX - drag.startMouseX) > 2) {
        drag.moved = true;
      }
      if (drag.moved) {
        const raw = timeFromX(localX);
        const snaps = collectSnapPoints(project, playheadSec);
        const snapped = findSnapTarget(raw, snaps, pxPerSec, snapEnabled);
        drag.previewTimeSec = snapped.time;
        setSnapLineSec(snapped.snappedTo);
        scheduleRedraw();
      }
      return;
    }

    if (drag.kind === "pan") {
      const clamped = Math.min(
        maxScrollLeft,
        Math.max(0, drag.origScrollLeft - (localX - drag.startMouseX))
      );
      scrollLeftRef.current = clamped;
      setScrollLeft(clamped);
      return;
    }

    if (drag.kind === "scrub") {
      const raw = timeFromX(localX);
      const snaps = collectSnapPoints(project, playheadSec);
      const snapped = findSnapTarget(raw, snaps, pxPerSec, snapEnabled);
      setSnapLineSec(snapped.snappedTo);
      onPlayheadChange(snapped.time);
      return;
    }

    if (drag.kind === "trim") {
      const raw = timeFromX(localX);
      const snaps = collectSnapPoints(project, playheadSec, new Set([drag.clipId]));
      const snapped = findSnapTarget(raw, snaps, pxPerSec, snapEnabled);
      const allowOverlap = e.altKey;
      drag.allowOverlap = allowOverlap;
      const track = project.tracks.find((t) =>
        t.clips.some((c) => c.id === drag.clipId)
      );
      drag.previewTimeSec =
        allowOverlap || !track
          ? snapped.time
          : clampTrimTimeToNeighbors(track.clips, drag.clipId, drag.edge, snapped.time);
      setSnapLineSec(snapped.snappedTo);
      scheduleRedraw();
      return;
    }

    if (drag.kind === "move") {
      const rawDeltaSec = (localX - drag.startMouseX) / pxPerSec;
      const trackDelta = Math.round((localY - drag.startMouseY) / TRACK_H);
      const anchor = drag.initialClips.find((c) => c.clipId === drag.anchorClipId);

      let finalDelta = rawDeltaSec;
      let snappedAt: number | null = null;
      if (anchor) {
        const exclude = new Set(drag.initialClips.map((c) => c.clipId));
        const snaps = collectSnapPoints(project, playheadSec, exclude);
        const startSnap = findSnapTarget(
          anchor.start + rawDeltaSec,
          snaps,
          pxPerSec,
          snapEnabled
        );
        const endSnap = findSnapTarget(
          anchor.start + anchor.dur + rawDeltaSec,
          snaps,
          pxPerSec,
          snapEnabled
        );
        if (startSnap.snappedTo !== null) {
          finalDelta = startSnap.time - anchor.start;
          snappedAt = startSnap.snappedTo;
        } else if (endSnap.snappedTo !== null) {
          finalDelta = endSnap.time - (anchor.start + anchor.dur);
          snappedAt = endSnap.snappedTo;
        }
      }

      const minAllowed = Math.min(...drag.initialClips.map((c) => c.start));
      let clampedDelta = Math.max(-minAllowed, finalDelta);
      const allowOverlap = e.altKey;
      drag.allowOverlap = allowOverlap;

      if (!allowOverlap) {
        const targetGroups = new Map<string, typeof drag.initialClips>();
        for (const ic of drag.initialClips) {
          const origIdx = project.tracks.findIndex((tr) => tr.id === ic.trackId);
          let nextIdx = origIdx + trackDelta;
          nextIdx = Math.max(0, Math.min(project.tracks.length - 1, nextIdx));
          const target = project.tracks[nextIdx];
          const finalTrackId =
            target && !target.locked && target.kind === ic.trackKind
              ? target.id
              : ic.trackId;
          const group = targetGroups.get(finalTrackId) ?? [];
          group.push(ic);
          targetGroups.set(finalTrackId, group);
        }

        for (let pass = 0; pass < Math.min(2, targetGroups.size); pass++) {
          for (const [targetTrackId, group] of targetGroups) {
            const targetTrack = project.tracks.find((tr) => tr.id === targetTrackId);
            if (!targetTrack) continue;
            clampedDelta = clampMoveDeltaForClips(
              targetTrack.clips,
              group.map((g) => ({
                clipId: g.clipId,
                origStart: g.start,
                dur: g.dur,
              })),
              clampedDelta
            );
          }
        }
      }

      drag.previewDeltaSec = Math.max(-minAllowed, clampedDelta);
      drag.previewTrackDelta = trackDelta;
      setSnapLineSec(snappedAt);
      scheduleRedraw();
      return;
    }

    if (drag.kind === "marquee") {
      drag.currX = localX;
      drag.currY = localY;
      const minX = Math.min(drag.startX, drag.currX);
      const maxX = Math.max(drag.startX, drag.currX);
      const minY = Math.min(drag.startY, drag.currY);
      const maxY = Math.max(drag.startY, drag.currY);
      const sel = new Set<string>();
      project.tracks.forEach((tr, idx) => {
        const ty1 = RULER_H + idx * TRACK_H + 4;
        const ty2 = ty1 + TRACK_H - 8;
        if (ty2 < minY || ty1 > maxY) return;
        for (const c of tr.clips) {
          const cx1 = xFromTime(c.start);
          const cx2 = xFromTime(c.start + getClipTimelineDuration(c));
          if (cx2 >= minX && cx1 <= maxX) {
            sel.add(c.id);
          }
        }
      });
      onSelectClips(sel);
      scheduleRedraw();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setSnapLineSec(null);
    if (!drag) return;

    if (drag.kind === "pan") {
      setCursorStyle("default");
      return;
    }

    if (drag.kind === "marker") {
      if (drag.moved && Math.abs(drag.previewTimeSec - drag.origTime) > 0.005) {
        onUpdateMarker?.(drag.markerId, { time: drag.previewTimeSec });
      } else {
        onPlayheadChange(drag.origTime);
      }
      scheduleRedraw();
      return;
    }

    if (drag.kind === "trim") {
      const origEnd = drag.origClip.start + getClipTimelineDuration(drag.origClip);
      const origEdge = drag.edge === "left" ? drag.origClip.start : origEnd;
      if (Math.abs(drag.previewTimeSec - origEdge) > 0.001) {
        onTrimClip(drag.clipId, drag.edge, drag.previewTimeSec, drag.allowOverlap || e.altKey);
      }
      scheduleRedraw();
      return;
    }

    if (drag.kind === "move") {
      if (Math.abs(drag.previewDeltaSec) > 0.001 || drag.previewTrackDelta !== 0) {
        const updates = drag.initialClips.map((ic) => {
          const origIdx = project.tracks.findIndex((tr) => tr.id === ic.trackId);
          let nextIdx = origIdx + drag.previewTrackDelta;
          nextIdx = Math.max(0, Math.min(project.tracks.length - 1, nextIdx));
          const target = project.tracks[nextIdx];
          const finalTrackId =
            target && !target.locked && target.kind === ic.trackKind
              ? target.id
              : ic.trackId;
          return {
            clipId: ic.clipId,
            targetTrackId: finalTrackId,
            newStart: Math.max(0, ic.start + drag.previewDeltaSec),
          };
        });
        onMoveClips(updates, drag.allowOverlap || e.altKey);
      }
      scheduleRedraw();
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    if (localY >= RULER_H) return;
    const hitMarker = (project.markers ?? []).find(
      (m) => Math.abs(xFromTime(m.time) - localX) <= 8
    );
    if (hitMarker) {
      onOpenMarkerEditor?.(hitMarker.id);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = canvasRef.current?.getBoundingClientRect();
      const localX = rect ? e.clientX - rect.left : viewportSize.w / 2;
      const anchorSec = timeFromX(localX);
      const factor = e.deltaY < 0 ? 1.2 : 0.82;
      const nextPx = Math.min(200, Math.max(0.5, Number((pxPerSec * factor).toFixed(2))));
      manualWheelZoomRef.current = true;
      onZoomChange(nextPx, anchorSec);
      const nextLeft = Math.max(0, anchorSec * nextPx - localX);
      scrollLeftRef.current = nextLeft;
      setScrollLeft(nextLeft);
      return;
    }

    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const clamped = Math.min(maxScrollLeft, Math.max(0, scrollLeftRef.current + delta));
    scrollLeftRef.current = clamped;
    setScrollLeft(clamped);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-zinc-950 select-none">
      <div className="flex flex-1 min-h-0 overflow-hidden" onWheel={handleWheel}>
        {/* Sticky Left Track Headers */}
        <div
          style={{ width: `${HEADER_W}px` }}
          className="shrink-0 bg-zinc-900 border-r border-zinc-800 flex flex-col"
        >
          <div
            style={{ height: `${RULER_H}px` }}
            className="border-b border-zinc-800 px-2.5 flex items-center justify-between text-[10px] font-mono text-zinc-400"
          >
            <span>Tracks</span>
            <span>
              {project.tracks.filter((t) => t.kind === "video").length}V /{" "}
              {project.tracks.filter((t) => t.kind === "audio").length}A
            </span>
          </div>

          {project.tracks.map((track) => (
            <div
              key={track.id}
              style={{ height: `${TRACK_H}px` }}
              className="border-b border-zinc-800/80 px-2 flex items-center justify-between gap-1 text-xs"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`w-1.5 h-5 rounded-full shrink-0 ${
                    track.kind === "video" ? "bg-blue-500" : "bg-emerald-500"
                  }`}
                />
                <span className="truncate font-medium text-zinc-200">{track.name}</span>
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  onClick={() => onToggleMute(track.id)}
                  title={track.muted ? "Unmute track" : "Mute track"}
                  className={`p-1 rounded hover:bg-zinc-800 ${
                    track.muted ? "text-red-400 bg-red-950/50" : "text-zinc-400"
                  }`}
                >
                  {track.muted ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={() => onToggleLock(track.id)}
                  title={track.locked ? "Unlock track" : "Lock track"}
                  className={`p-1 rounded hover:bg-zinc-800 ${
                    track.locked ? "text-amber-400 bg-amber-950/50" : "text-zinc-400"
                  }`}
                >
                  {track.locked ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Virtualized High-DPI Canvas Viewport */}
        <div ref={canvasWrapRef} className="flex-1 relative min-w-0 overflow-hidden">
          <canvas
            ref={canvasRef}
            style={{
              width: `${viewportSize.w}px`,
              height: `${viewportSize.h}px`,
              cursor: cursorStyle,
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={handleDoubleClick}
            onContextMenu={(e) => e.preventDefault()}
            className="block touch-none"
          />
        </div>
      </div>

      {/* Interactive Horizontal Pan & Scrollbar Strip */}
      <div className="h-5 bg-zinc-900 border-t border-zinc-800 flex items-center shrink-0">
        <div
          style={{ width: `${HEADER_W}px` }}
          className="shrink-0 h-full border-r border-zinc-800 px-2 flex items-center justify-between text-[10px] text-zinc-500 font-mono"
        >
          <span>Scroll / Pan</span>
          <button
            onClick={() => {
              const target = Math.max(
                0,
                Math.min(maxScrollLeft, playheadSec * pxPerSec - viewportSize.w * 0.25)
              );
              scrollLeftRef.current = target;
              setScrollLeft(target);
            }}
            title="Center Timeline View on Playhead"
            className="p-0.5 rounded hover:bg-zinc-800 text-cyan-400"
          >
            <Crosshair className="w-3 h-3" />
          </button>
        </div>

        <button
          onClick={() => {
            const next = Math.max(0, scrollLeftRef.current - Math.max(120, viewportSize.w * 0.35));
            scrollLeftRef.current = next;
            setScrollLeft(next);
          }}
          disabled={scrollLeft <= 0}
          title="Pan Timeline Left (Wheel / Right-Drag)"
          className="h-full px-1.5 hover:bg-zinc-800 disabled:opacity-30 text-zinc-300 flex items-center"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>

        <input
          type="range"
          min={0}
          max={Math.max(1, maxScrollLeft)}
          value={Math.min(maxScrollLeft, scrollLeft)}
          disabled={maxScrollLeft <= 0}
          onChange={(e) => {
            const val = Number(e.target.value);
            scrollLeftRef.current = val;
            setScrollLeft(val);
          }}
          className="flex-1 mx-1 h-2 accent-zinc-400 cursor-pointer"
        />

        <button
          onClick={() => {
            const next = Math.min(
              maxScrollLeft,
              scrollLeftRef.current + Math.max(120, viewportSize.w * 0.35)
            );
            scrollLeftRef.current = next;
            setScrollLeft(next);
          }}
          disabled={scrollLeft >= maxScrollLeft}
          title="Pan Timeline Right (Wheel / Right-Drag)"
          className="h-full px-1.5 hover:bg-zinc-800 disabled:opacity-30 text-zinc-300 flex items-center"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
