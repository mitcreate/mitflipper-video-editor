import { describe, expect, it } from "vitest";
import {
  applyEasing,
  COLOR_PRESETS,
  computeFillFrameTransform,
  evaluateAnimatedTransform,
  evaluateAnimatedVolume,
} from "../keyframes";
import {
  ApplyTemplateCommand,
  CommandHistory,
  RemoveKeyframeCommand,
  SetKeyframeCommand,
} from "../commands";
import { BUNDLED_REELS_TEMPLATES } from "../templates";
import { createNewProject, defaultClipTransform } from "../project";
import { migrateProject as runMigrations } from "../migrations";
import { resolveActiveVideoLayers } from "../../engine/timelinePlayback";

describe("Phase 2: keyframes, easing, fill-frame, filters, reverse & templates", () => {
  it("evaluates eased keyframes cleanly for transform and volume", () => {
    const clip = {
      id: "c1",
      assetId: "a1",
      in: 0,
      out: 10,
      start: 2,
      speed: 1,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
      keyframes: [
        { id: "k1", prop: "x" as const, time: 0, value: 0, easing: "linear" as const },
        { id: "k2", prop: "x" as const, time: 4, value: 400, easing: "ease-in-out" as const },
        { id: "k3", prop: "volume" as const, time: 1, value: 1, easing: "linear" as const },
        { id: "k4", prop: "volume" as const, time: 3, value: 0.2, easing: "linear" as const },
      ],
    };

    expect(applyEasing(0.5, "linear")).toBe(0.5);
    expect(applyEasing(0.5, "ease-in")).toBe(0.25);
    expect(applyEasing(0.5, "ease-in-out")).toBe(0.5);

    const midTr = evaluateAnimatedTransform(clip, 4); // local time = 2s (50%)
    expect(midTr.x).toBeCloseTo(200, 1);

    const earlyTr = evaluateAnimatedTransform(clip, 3); // local time = 1s (25%, ease-in-out = 2*0.25^2 = 0.125 -> 50)
    expect(earlyTr.x).toBeCloseTo(50, 1);

    expect(evaluateAnimatedVolume(clip, 4)).toBeCloseTo(0.6, 4);
  });

  it("computes uniform Fill 9:16 Frame zoom for landscape 16:9 clips", () => {
    const filled = computeFillFrameTransform(
      defaultClipTransform(),
      1920,
      1080,
      1080,
      1920
    );
    expect(filled.scaleX).toBeCloseTo(3.16, 2);
    expect(filled.scaleY).toBeCloseTo(3.16, 2);
    expect(filled.x).toBe(0);
    expect(filled.y).toBe(0);
    expect(COLOR_PRESETS.vivid.values.saturation).toBeGreaterThan(1.2);
  });

  it("resolves reversed clips backwards in source time cleanly", () => {
    const proj = createNewProject("Rev", "9:16", 30);
    proj.assets.push({
      id: "a1",
      name: "clip.mp4",
      path: "C:\\clip.mp4",
      type: "video",
      duration: 10,
      width: 1080,
      height: 1920,
      fps: 30,
      isVfr: false,
      hasAudio: true,
      proxyPath: null,
      proxyStatus: "ready",
      hash: "h",
    });
    proj.tracks[1].clips.push({
      id: "c1",
      assetId: "a1",
      in: 2,
      out: 8,
      start: 1,
      speed: 1,
      reversed: true,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    });

    const atStart = resolveActiveVideoLayers(proj, 1.0);
    const atMid = resolveActiveVideoLayers(proj, 3.0);
    expect(atStart[0].sourceTimeSec).toBeCloseTo(8.0, 3);
    expect(atMid[0].sourceTimeSec).toBeCloseTo(6.0, 3);
  });

  it("supports undo/redo for keyframe commands and 1-click Reels templates", () => {
    const history = new CommandHistory();
    let proj = createNewProject("Tpl", "16:9", 30);
    proj.assets.push({
      id: "vid1",
      name: "reel.mp4",
      path: "C:\\reel.mp4",
      type: "video",
      duration: 12,
      width: 1920,
      height: 1080,
      fps: 30,
      isVfr: false,
      hasAudio: true,
      proxyPath: null,
      proxyStatus: "ready",
      hash: "hv1",
    });

    const hookTpl = BUNDLED_REELS_TEMPLATES[0];
    proj = history.execute(proj, new ApplyTemplateCommand(hookTpl));
    expect(proj.settings.preset).toBe("9:16");
    expect(proj.tracks.find((t) => t.id === "v1")!.clips.length).toBeGreaterThan(0);
    const cId = proj.tracks.find((t) => t.id === "v1")!.clips[0].id;

    proj = history.execute(proj, new SetKeyframeCommand(cId, "opacity", 1.5, 0.4, "ease-out"));
    const kfId = proj.tracks.find((t) => t.id === "v1")!.clips[0].keyframes![0].id;
    expect(kfId).toBeTruthy();

    proj = history.execute(proj, new RemoveKeyframeCommand(cId, kfId));
    expect(proj.tracks.find((t) => t.id === "v1")!.clips[0].keyframes).toHaveLength(0);

    // Undo back to clean pre-template 16:9 empty timeline
    while (history.canUndo()) {
      proj = history.undo(proj);
    }
    expect(proj.settings.preset).toBe("16:9");
    expect(proj.tracks.find((t) => t.id === "v1")!.clips).toHaveLength(0);
  });

  it("migrates v2 projects up to v3 cleanly expanding audio tracks to 4A", () => {
    const v2 = {
      ...createNewProject("OldV2", "9:16", 30),
      version: 2,
    };
    v2.tracks = v2.tracks.filter((t) => t.id === "v2" || t.id === "v1" || t.id === "a1" || t.id === "a2");
    const out = runMigrations(v2);
    expect(out.project.version).toBe(3);
    expect(out.project.tracks.filter((t) => t.kind === "audio")).toHaveLength(4);
  });
});
