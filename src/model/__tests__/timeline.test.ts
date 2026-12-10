import { describe, expect, it } from "vitest";
import {
  AddAssetsCommand,
  AddMarkerCommand,
  CommandHistory,
  DropAssetClipCommand,
  MoveClipsCommand,
  PasteClipsCommand,
  RippleDeleteClipsCommand,
  SplitClipsCommand,
  ToggleTrackLockCommand,
  ToggleTrackMuteCommand,
  TrimClipCommand,
} from "../commands";
import {
  Asset,
  Clip,
  createNewProject,
  defaultClipTransform,
  getClipTimelineDuration,
} from "../project";
import {
  buildClipboardFromSelection,
  collectSnapPoints,
  computeFollowScrollLeft,
  computeTrimmedClip,
  findSnapTarget,
  MIN_CLIP_TIMELINE_SEC,
  rippleDeleteOnTrack,
  shouldAutoGenerateProxy,
  splitClipAt,
} from "../timelineOps";

function makeVideoAsset(id = "v_asset", duration = 20): Asset {
  return {
    id,
    name: "clip.mp4",
    path: `C:\\Videos\\${id}.mp4`,
    type: "video",
    duration,
    width: 1920,
    height: 1080,
    fps: 30,
    isVfr: false,
    hasAudio: true,
    proxyPath: null,
    proxyStatus: "ready",
    hash: id,
  };
}

function makeClip(overrides: Partial<Clip>): Clip {
  return {
    id: "c1",
    assetId: "v_asset",
    in: 0,
    out: 10,
    start: 0,
    speed: 1,
    volume: 1,
    transform: defaultClipTransform(),
    effects: [],
    ...overrides,
  };
}

describe("Phase 1b timeline trim, split, ripple, and edge cases", () => {
  it("prevents zero-length clips on trim left/right and respects asset bounds", () => {
    const asset = makeVideoAsset("a1", 12);
    const clip = makeClip({ in: 2, out: 8, start: 4, speed: 1 }); // end = 10

    // Attempt left trim past right edge -> clamps to MIN_CLIP_TIMELINE_SEC
    const leftClamped = computeTrimmedClip(clip, "left", 15, asset);
    expect(getClipTimelineDuration(leftClamped)).toBeCloseTo(MIN_CLIP_TIMELINE_SEC, 4);
    expect(leftClamped.start + getClipTimelineDuration(leftClamped)).toBeCloseTo(10, 4);

    // Attempt left trim before source in=0 -> stops when in=0 (start = 4 - 2 = 2)
    const leftZero = computeTrimmedClip(clip, "left", 0, asset);
    expect(leftZero.in).toBe(0);
    expect(leftZero.start).toBe(2);

    // Attempt right trim past source duration 12 -> clamps out=12
    const rightMax = computeTrimmedClip(clip, "right", 30, asset);
    expect(rightMax.out).toBe(12);

    // Attempt right trim left of clip.start -> clamps to MIN_CLIP_TIMELINE_SEC
    const rightMin = computeTrimmedClip(clip, "right", 2, asset);
    expect(getClipTimelineDuration(rightMin)).toBeCloseTo(MIN_CLIP_TIMELINE_SEC, 4);
  });

  it("handles speed changes accurately in trim and split", () => {
    const asset = makeVideoAsset("a_spd", 20);
    // Source 2s..14s (12s source) at 2x speed -> 6s timeline duration [start=5 .. end=11]
    const fastClip = makeClip({ in: 2, out: 14, start: 5, speed: 2 });

    // Split at playhead t=7 (2s into timeline -> 4s into source -> sourceSplit = 6)
    const splitPair = splitClipAt(fastClip, 7);
    expect(splitPair).not.toBeNull();
    const [left, right] = splitPair!;
    expect(left.in).toBe(2);
    expect(left.out).toBe(6);
    expect(left.start).toBe(5);
    expect(getClipTimelineDuration(left)).toBe(2);

    expect(right.in).toBe(6);
    expect(right.out).toBe(14);
    expect(right.start).toBe(7);
    expect(right.speed).toBe(2);
    expect(getClipTimelineDuration(right)).toBe(4);

    // Trim left of fastClip from start=5 to start=6 (+1s timeline -> +2s source -> in=4)
    const trimmed = computeTrimmedClip(fastClip, "left", 6, asset);
    expect(trimmed.start).toBe(6);
    expect(trimmed.in).toBe(4);
    expect(getClipTimelineDuration(trimmed)).toBe(5);

    // Slow motion 0.5x: split at edge fails zero-length guard
    const slowClip = makeClip({ in: 0, out: 4, start: 1, speed: 0.5 }); // end = 9
    expect(splitClipAt(slowClip, 1)).toBeNull();
    expect(splitClipAt(slowClip, 9)).toBeNull();
    const slowSplit = splitClipAt(slowClip, 5)!; // 4s timeline @ 0.5x = 2s source
    expect(slowSplit[0].out).toBe(2);
    expect(slowSplit[1].in).toBe(2);
    expect(slowSplit[1].start).toBe(5);
  });

  it("handles ripple delete with gaps and overlapping clips safely", () => {
    const track = {
      id: "v1",
      name: "Video 1",
      kind: "video" as const,
      muted: false,
      locked: false,
      volume: 1,
      clips: [
        makeClip({ id: "c1", start: 2, in: 0, out: 4 }),  // [2..6]
        makeClip({ id: "c2", start: 4, in: 0, out: 6 }),  // [4..10] overlaps c1!
        makeClip({ id: "c3", start: 12, in: 0, out: 4 }), // [12..16] after gap
      ],
    };

    // Ripple deleting c1 [2..6]: c2 starts at 4 (inside [2..6]), so c2 clamps to 2 (not negative/before 2!),
    // while c3 shifts left by 4 (12 -> 8)
    const after = rippleDeleteOnTrack(track, new Set(["c1"]));
    expect(after.clips.map((c) => c.id)).toEqual(["c2", "c3"]);
    expect(after.clips[0].start).toBe(2);
    expect(after.clips[1].start).toBe(8);
  });

  it("executes timeline commands through CommandHistory with lock guards, snapping, copy/paste, and undo/redo", () => {
    const history = new CommandHistory();
    let proj = createNewProject("Phase 1b", "9:16", 30);
    const asset = makeVideoAsset("a1", 20);

    proj = history.execute(proj, new AddAssetsCommand([asset]));
    const dropCmd = new DropAssetClipCommand("v1", asset, 2);
    proj = history.execute(proj, dropCmd);
    const clipId = dropCmd.createdClipId!;

    // Add marker at 10s & test snapping
    proj = history.execute(proj, new AddMarkerCommand(10, "Beat 1"));
    const snaps = collectSnapPoints(proj, 6);
    expect(snaps).toContain(10);
    expect(findSnapTarget(9.9, snaps, 40, true, 8).time).toBe(10);

    // Split clip [2..22] at 10s -> [2..10] and [10..22]
    const splitCmd = new SplitClipsCommand([clipId], 10);
    proj = history.execute(proj, splitCmd);
    const rightId = splitCmd.createdRightIds[0];
    expect(proj.tracks.find((t) => t.id === "v1")!.clips).toHaveLength(2);

    // Trim right clip right edge from 22 to 16
    proj = history.execute(proj, new TrimClipCommand(rightId, "right", 16));
    expect(
      getClipTimelineDuration(proj.tracks.find((t) => t.id === "v1")!.clips[1])
    ).toBe(6);

    // Copy both clips and paste at t=20
    const clipboard = buildClipboardFromSelection(proj, new Set([clipId, rightId]));
    const pasteCmd = new PasteClipsCommand(clipboard, 20);
    proj = history.execute(proj, pasteCmd);
    expect(proj.tracks.find((t) => t.id === "v1")!.clips).toHaveLength(4);

    // Move first clip onto v2 at t=1
    proj = history.execute(
      proj,
      new MoveClipsCommand([{ clipId, targetTrackId: "v2", newStart: 1 }])
    );
    expect(proj.tracks.find((t) => t.id === "v2")!.clips).toHaveLength(1);

    // Lock v2 and verify ripple delete ignores locked track
    proj = history.execute(proj, new ToggleTrackLockCommand("v2"));
    proj = history.execute(proj, new ToggleTrackMuteCommand("v2"));
    proj = history.execute(proj, new RippleDeleteClipsCommand([clipId]));
    expect(proj.tracks.find((t) => t.id === "v2")!.clips).toHaveLength(1);

    // Undo back to before paste and verify redo works cleanly
    proj = history.undo(proj); // undo ripple (no-op)
    proj = history.undo(proj); // undo mute
    proj = history.undo(proj); // undo lock
    proj = history.undo(proj); // undo move
    expect(proj.tracks.find((t) => t.id === "v2")!.clips).toHaveLength(0);
    expect(proj.tracks.find((t) => t.id === "v1")!.clips).toHaveLength(4);

    proj = history.redo(proj); // redo move
    expect(proj.tracks.find((t) => t.id === "v2")!.clips).toHaveLength(1);
  });

  it("handles 200 clips cleanly within a few milliseconds for snap, split, and ripple", () => {
    const history = new CommandHistory();
    let proj = createNewProject("Stress 200", "9:16", 30);
    const asset = makeVideoAsset("a200", 600);
    proj = history.execute(proj, new AddAssetsCommand([asset]));

    const t0 = performance.now();
    for (let i = 0; i < 200; i++) {
      const trackIdx = i % 4;
      proj.tracks[trackIdx].clips.push(
        makeClip({
          id: `clip_${i}`,
          assetId: asset.id,
          in: 0,
          out: 2.5,
          start: Math.floor(i / 4) * 3 + (i % 4) * 0.25,
        })
      );
    }

    const snaps = collectSnapPoints(proj, 50);
    expect(snaps.length).toBeGreaterThan(200);
    const snapHit = findSnapTarget(12.05, snaps, 32, true, 8);
    expect(snapHit.time).toBe(12);

    proj = history.execute(proj, new SplitClipsCommand(["clip_10"], 7));
    expect(proj.tracks[10 % 4].clips.length).toBe(51);

    proj = history.execute(proj, new RippleDeleteClipsCommand(["clip_10"]));
    expect(proj.tracks[10 % 4].clips.length).toBe(50);

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(250);
  });

  it("pages horizontal timeline scroll so playhead stays visible during playback and seeks", () => {
    // Viewport = 1000px, pxPerSec = 25 (40s per page), total scroll range = 10000px
    // While cursor stays comfortably inside viewport during playback, scrollLeft stays unchanged
    expect(
      computeFollowScrollLeft({
        playheadSec: 20,
        pxPerSec: 25,
        scrollLeft: 0,
        viewportWidth: 1000,
        maxScrollLeft: 10000,
        isPlaying: true,
      })
    ).toBe(0);

    // Once cursor enters right lookahead margin (> 952px -> t=38.5s -> 962.5px), pages to ~15% left margin
    const pagedForward = computeFollowScrollLeft({
      playheadSec: 38.5,
      pxPerSec: 25,
      scrollLeft: 0,
      viewportWidth: 1000,
      maxScrollLeft: 10000,
      isPlaying: true,
    });
    expect(pagedForward).toBe(813); // 962.5 - 150 rounded
    expect(38.5 * 25 - pagedForward).toBeCloseTo(149.5, 1);

    // Shuttling backwards past left margin (t=32.5s -> 812.5px while scrollLeft=813) pages left to ~85%
    const pagedBackward = computeFollowScrollLeft({
      playheadSec: 32.5,
      pxPerSec: 25,
      scrollLeft: 813,
      viewportWidth: 1000,
      maxScrollLeft: 10000,
      isPlaying: true,
    });
    expect(pagedBackward).toBe(0); // 812.5 - 850 clamped to 0

    // When paused: clicking inside viewport (x = 980 of 1000) does NOT jump,
    // but stepping/seeking off-screen (x = 1250 -> t=50s) brings playhead into view
    expect(
      computeFollowScrollLeft({
        playheadSec: 39.2, // 980px inside 1000px
        pxPerSec: 25,
        scrollLeft: 0,
        viewportWidth: 1000,
        maxScrollLeft: 10000,
        isPlaying: false,
      })
    ).toBe(0);

    const jumpedOffscreen = computeFollowScrollLeft({
      playheadSec: 50, // 1250px > 1000px
      pxPerSec: 25,
      scrollLeft: 0,
      viewportWidth: 1000,
      maxScrollLeft: 10000,
      isPlaying: false,
    });
    expect(jumpedOffscreen).toBe(1100);
  });

  it("skips unnecessary auto-proxy transcoding for <=1080p browser-ready clips in smart mode", () => {
    const webm1080 = makeVideoAsset("w1080", 544);
    webm1080.path = "D:\\Download\\screen-mobilemic.webm";
    expect(shouldAutoGenerateProxy(webm1080, "smart")).toBe(false);

    const mp4_1080 = makeVideoAsset("m1080", 300);
    mp4_1080.path = "C:\\Videos\\reel.mp4";
    expect(shouldAutoGenerateProxy(mp4_1080, "smart")).toBe(false);

    const uhd4k = makeVideoAsset("u4k", 120);
    uhd4k.width = 3840;
    uhd4k.height = 2160;
    expect(shouldAutoGenerateProxy(uhd4k, "smart")).toBe(true);

    const mkv1080 = makeVideoAsset("mkv1", 200);
    mkv1080.path = "C:\\Videos\\capture.mkv";
    expect(shouldAutoGenerateProxy(mkv1080, "smart")).toBe(true);

    const highFps = makeVideoAsset("fps120", 60);
    highFps.fps = 120;
    expect(shouldAutoGenerateProxy(highFps, "smart")).toBe(true);

    expect(shouldAutoGenerateProxy(webm1080, "always")).toBe(true);
    expect(shouldAutoGenerateProxy(uhd4k, "manual")).toBe(false);
  });
});
