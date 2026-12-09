import { describe, expect, it } from "vitest";
import { migrateProject } from "../migrations";
import { CURRENT_PROJECT_VERSION, createNewProject } from "../project";

describe(".vproj migrations", () => {
  it("migrates legacy unversioned v0 project with media[] and minimal clip fields to v1", () => {
    const legacyV0 = {
      name: "Old Reel Draft",
      preset: "9:16",
      fps: 29.97,
      media: [
        {
          id: "m1",
          path: "C:\\Clips\\reel 1.mp4",
          type: "video",
          duration: 15.2,
          width: 1080,
          height: 1920,
          fps: 30,
          hash: "h1",
        },
      ],
      tracks: [
        {
          id: "v1",
          name: "Video 1",
          kind: "video",
          clips: [{ id: "c1", assetId: "m1", in: 0, out: 10, start: 0 }],
        },
      ],
    };

    const { project, migratedFrom, notes } = migrateProject(legacyV0);
    expect(migratedFrom).toBe(0);
    expect(notes.length).toBeGreaterThan(0);
    expect(project.version).toBe(CURRENT_PROJECT_VERSION);
    expect(project.settings.fps).toBe(30);
    expect(project.settings.width).toBe(1080);
    expect(project.settings.height).toBe(1920);
    expect(project.assets[0].proxyPath).toBeNull();
    expect(project.tracks).toHaveLength(6);
    expect(project.tracks[0].clips[0].transform.opacity).toBe(1);
    expect(project.tracks[0].clips[0].effects).toEqual([]);
  });

  it("loads current v3 projects without migrating", () => {
    const v3 = createNewProject("V3 Native", "16:9", 60);
    const out = migrateProject(v3);
    expect(out.migratedFrom).toBeNull();
    expect(out.notes).toHaveLength(0);
    expect(out.project.settings.name).toBe("V3 Native");
    expect(out.project.captions).toEqual([]);
  });

  it("migrates v1 projects cleanly through v2 to v3 with 4 audio tracks and defaults", () => {
    const v1 = { ...createNewProject("V1 Old", "9:16", 30), version: 1 };
    delete (v1 as Record<string, unknown>).captions;
    delete (v1 as Record<string, unknown>).captionStyle;
    delete (v1 as Record<string, unknown>).audioMix;

    const out = migrateProject(v1);
    expect(out.migratedFrom).toBe(1);
    expect(out.project.version).toBe(CURRENT_PROJECT_VERSION);
    expect(out.project.captions).toEqual([]);
    expect(out.project.captionStyle?.fontFamily).toBe("Noto Sans Devanagari");
    expect(out.project.audioMix?.limiterEnabled).toBe(true);
  });

  it("rejects future unsupported versions", () => {
    const future = { ...createNewProject("Future", "16:9", 30), version: 999 };
    expect(() => migrateProject(future)).toThrow(/newer than supported/i);
  });
});
