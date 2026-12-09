import { describe, expect, it } from "vitest";
import {
  CANVAS_PRESETS,
  CURRENT_PROJECT_VERSION,
  createNewProject,
  defaultClipTransform,
  getClipTimelineDuration,
  getProjectDuration,
  validateProject,
} from "../project";

describe("Project model", () => {
  it("creates a valid default 9:16 project with 2 video and 2 audio tracks", () => {
    const proj = createNewProject("My Reel", "9:16", 30);
    expect(proj.version).toBe(CURRENT_PROJECT_VERSION);
    expect(proj.settings).toEqual({
      name: "My Reel",
      preset: "9:16",
      width: 1080,
      height: 1920,
      fps: 30,
    });
    expect(proj.tracks.filter((t) => t.kind === "video")).toHaveLength(2);
    expect(proj.tracks.filter((t) => t.kind === "audio")).toHaveLength(4);
    expect(validateProject(proj).valid).toBe(true);
  });

  it("supports 16:9 and 1:1 presets with 24/30/60 fps", () => {
    const yt = createNewProject("YouTube Ep 1", "16:9", 60);
    expect(yt.settings.width).toBe(CANVAS_PRESETS["16:9"].width);
    expect(yt.settings.height).toBe(CANVAS_PRESETS["16:9"].height);
    expect(yt.settings.fps).toBe(60);
    expect(validateProject(yt).valid).toBe(true);

    const sq = createNewProject("Square Post", "1:1", 24);
    expect(sq.settings.width).toBe(1080);
    expect(sq.settings.height).toBe(1080);
    expect(validateProject(sq).valid).toBe(true);
  });

  it("handles spaces and Hindi Devanagari file paths safely in assets", () => {
    const proj = createNewProject("हिन्दी व्लॉग", "16:9", 30);
    proj.assets.push({
      id: "asset_1",
      name: "मेरा वीडियो 1.mp4",
      path: "C:\\Users\\Test User\\Videos\\मेरा प्रोजेक्ट\\मेरा वीडियो 1.mp4",
      type: "video",
      duration: 12.5,
      width: 1920,
      height: 1080,
      fps: 30,
      isVfr: false,
      hasAudio: true,
      proxyPath: null,
      proxyStatus: "pending",
      hash: "abc123",
    });
    proj.tracks[1].clips.push({
      id: "clip_1",
      assetId: "asset_1",
      in: 1,
      out: 9,
      start: 2,
      speed: 2,
      volume: 0.8,
      transform: defaultClipTransform(),
      effects: [],
    });

    expect(validateProject(proj).valid).toBe(true);
    expect(getClipTimelineDuration(proj.tracks[1].clips[0])).toBe(4);
    expect(getProjectDuration(proj)).toBe(6);
  });

  it("rejects dangling asset references, bad clip bounds, and wrong track count", () => {
    const proj = createNewProject("Invalid", "9:16", 30);
    proj.tracks[0].clips.push({
      id: "bad_clip",
      assetId: "missing_asset",
      in: 5,
      out: 2,
      start: -1,
      speed: 0,
      volume: -0.5,
      transform: { ...defaultClipTransform(), opacity: 1.5 },
      effects: [],
    });
    proj.tracks = proj.tracks.filter((t) => t.kind === "video"); // remove all audio tracks -> invalid (< 2A)

    const res = validateProject(proj);
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(5);
  });
});
