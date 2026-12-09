import { describe, expect, it } from "vitest";
import {
  ApplyAutoReframeCommand,
  ApplyBeatMarkersCommand,
  CommandHistory,
  ImportCaptionsCommand,
} from "../commands";
import { Asset, createNewProject } from "../project";
import {
  containsDevanagari,
  transliterateDevanagariToHinglish,
} from "../transliterate";

function makeSampleAsset(): Asset {
  return {
    id: "ast_1",
    name: "sample_talk.mp4",
    path: "C:\\temp\\हिंदी ऑडियो.mp4",
    type: "video",
    duration: 12,
    width: 1920,
    height: 1080,
    fps: 30,
    isVfr: false,
    hasAudio: true,
    proxyPath: null,
    proxyStatus: "ready",
    hash: "h1",
  };
}

describe("Phase 3 Offline AI & Transliteration", () => {
  it("transliterates Devanagari Hindi & Hinglish phrases naturally", () => {
    expect(containsDevanagari("नमस्ते दोस्तों")).toBe(true);
    expect(containsDevanagari("Hello Friends")).toBe(false);

    const n1 = transliterateDevanagariToHinglish("नमस्ते दोस्तों");
    expect(n1.toLowerCase()).toContain("namaste");
    expect(n1.toLowerCase()).toContain("doston");

    const n2 = transliterateDevanagariToHinglish("भारत में नया वीडियो 2026");
    expect(n2.toLowerCase()).toContain("bharat");
    expect(n2.toLowerCase()).toContain("video");
    expect(n2).toContain("2026");

    const n3 = transliterateDevanagariToHinglish("आज हम Vlog बना रहे हैं");
    expect(n3).toContain("Vlog");
    expect(n3.toLowerCase()).toContain("aaj");
  });

  it("imports AI captions with Devanagari & Hinglish undo/redo parity", () => {
    let proj = createNewProject("AI Captions", "9:16", 30);
    const history = new CommandHistory();

    proj = history.execute(
      proj,
      new ImportCaptionsCommand(
        [
          {
            id: "c1",
            start: 0.5,
            end: 2.4,
            text: transliterateDevanagariToHinglish("नमस्ते दोस्तों"),
            originalText: "नमस्ते दोस्तों",
          },
        ],
        true
      )
    );
    expect(proj.captions?.length).toBe(1);
    expect(proj.captions?.[0].originalText).toBe("नमस्ते दोस्तों");

    proj = history.undo(proj);
    expect(proj.captions?.length).toBe(0);
    proj = history.redo(proj);
    expect(proj.captions?.length).toBe(1);
  });

  it("applies auto reframe keyframes and beat markers with full undo/redo", () => {
    let proj = createNewProject("Reframe & Beats", "9:16", 30);
    const asset = makeSampleAsset();
    proj.assets.push(asset);
    proj.tracks[1].clips.push({
      id: "c_v1",
      assetId: asset.id,
      clipType: "media",
      in: 0,
      out: 10,
      start: 0,
      speed: 1,
      volume: 1,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: [],
    });

    const history = new CommandHistory();
    proj = history.execute(
      proj,
      new ApplyAutoReframeCommand("c_v1", [
        { id: "kf1", prop: "x", time: 0, value: -180, easing: "ease-in-out" },
        { id: "kf2", prop: "x", time: 3, value: 140, easing: "ease-in-out" },
        { id: "kf3", prop: "scaleX", time: 0, value: 3.16, easing: "linear" },
        { id: "kf4", prop: "scaleY", time: 0, value: 3.16, easing: "linear" },
      ])
    );
    expect(proj.tracks[1].clips[0].keyframes?.length).toBe(4);

    proj = history.execute(proj, new ApplyBeatMarkersCommand([0.5, 1.0, 1.5, 2.0], true));
    expect(proj.markers.length).toBe(4);
    expect(proj.markers[0].label).toBe("Beat 1");

    proj = history.undo(proj);
    expect(proj.markers.length).toBe(0);

    proj = history.undo(proj);
    expect(proj.tracks[1].clips[0].keyframes?.length).toBe(0);
  });
});
