import { describe, expect, it } from "vitest";
import {
  AddAssetsCommand,
  AddCaptionCommand,
  AddClipCommand,
  AddTextClipCommand,
  CommandHistory,
  ImportCaptionsCommand,
  RelinkAssetCommand,
  RemoveClipCommand,
  UpdateAudioMixCommand,
  UpdateCaptionStyleCommand,
  UpdateClipCommand,
  UpdateProjectSettingsCommand,
  UpdateTrackVolumeCommand,
} from "../commands";
import { Asset, createNewProject, defaultTextOverlayData } from "../project";

function makeAsset(id = "a1", name = "clip.mp4"): Asset {
  return {
    id,
    name,
    path: `C:\\Videos\\${name}`,
    type: "video",
    duration: 20,
    width: 1920,
    height: 1080,
    fps: 30,
    isVfr: false,
    hasAudio: true,
    proxyPath: null,
    proxyStatus: "pending",
    hash: "deadbeef",
  };
}

describe("CommandHistory undo/redo", () => {
  it("executes, undoes, and redoes settings and asset/clip commands", () => {
    const history = new CommandHistory();
    let proj = createNewProject("Draft", "9:16", 30);

    proj = history.execute(
      proj,
      new UpdateProjectSettingsCommand({ name: "Final Cut", preset: "16:9", fps: 60 })
    );
    expect(proj.settings.preset).toBe("16:9");
    expect(proj.settings.width).toBe(1920);
    expect(proj.settings.fps).toBe(60);

    const asset = makeAsset("a1", "vlog.mp4");
    proj = history.execute(proj, new AddAssetsCommand([asset]));
    expect(proj.assets).toHaveLength(1);

    proj = history.execute(proj, new AddClipCommand("v1", asset, 0));
    const v1 = proj.tracks.find((t) => t.id === "v1")!;
    expect(v1.clips).toHaveLength(1);
    const clipId = v1.clips[0].id;

    proj = history.execute(proj, new UpdateClipCommand(clipId, { volume: 0.4, speed: 1.5 }));
    expect(proj.tracks.find((t) => t.id === "v1")!.clips[0].volume).toBe(0.4);

    // Undo speed/volume edit
    proj = history.undo(proj);
    expect(proj.tracks.find((t) => t.id === "v1")!.clips[0].volume).toBe(1);
    expect(history.canRedo()).toBe(true);

    // Redo speed/volume edit
    proj = history.redo(proj);
    expect(proj.tracks.find((t) => t.id === "v1")!.clips[0].speed).toBe(1.5);

    // Jump to index 0 (only settings applied)
    proj = history.jumpTo(proj, 0);
    expect(proj.assets).toHaveLength(0);
    expect(proj.settings.name).toBe("Final Cut");

    // Branching after undo discards redo tail
    proj = history.execute(proj, new RelinkAssetCommand("a1", { path: "D:\\new.mp4" }, "missing"));
    expect(history.canRedo()).toBe(false);
    expect(history.getEntries()).toHaveLength(2);
  });

  it("tracks history list entries and supports clip removal undo", () => {
    const history = new CommandHistory();
    let proj = createNewProject("Test", "1:1", 24);
    const asset = makeAsset("a2", "sample.mp4");

    proj = history.execute(proj, new AddAssetsCommand([asset]));
    proj = history.execute(proj, new AddClipCommand("v2", asset, 4));
    const clipId = proj.tracks.find((t) => t.id === "v2")!.clips[0].id;
    proj = history.execute(proj, new RemoveClipCommand(clipId));
    expect(proj.tracks.find((t) => t.id === "v2")!.clips).toHaveLength(0);

    proj = history.undo(proj);
    expect(proj.tracks.find((t) => t.id === "v2")!.clips).toHaveLength(1);

    const entries = history.getEntries();
    expect(entries).toHaveLength(3);
    expect(entries[1].isCurrent).toBe(true);
    expect(entries[2].isUndone).toBe(true);
  });

  it("supports undo and redo for Phase 1d text clips, captions, track volume, and audio mix", () => {
    const history = new CommandHistory();
    let proj = createNewProject("Hindi Short", "9:16", 30);

    const txtCmd = new AddTextClipCommand(
      "v2",
      1,
      5,
      defaultTextOverlayData("मेरा पहला वीडियो")
    );
    proj = history.execute(proj, txtCmd);
    expect(proj.tracks[0].clips[0].textData?.text).toBe("मेरा पहला वीडियो");

    proj = history.execute(proj, new AddCaptionCommand(0, 2, "नमस्ते दोस्तों"));
    expect(proj.captions).toHaveLength(1);

    proj = history.execute(
      proj,
      new UpdateCaptionStyleCommand({ fontFamily: "Hind", fontSize: 60 })
    );
    expect(proj.captionStyle?.fontFamily).toBe("Hind");

    proj = history.execute(proj, new UpdateTrackVolumeCommand("a1", 0.5));
    expect(proj.tracks.find((t) => t.id === "a1")?.volume).toBe(0.5);

    proj = history.execute(
      proj,
      new UpdateAudioMixCommand({ duckingEnabled: true, duckAmountDb: -12 })
    );
    expect(proj.audioMix?.duckingEnabled).toBe(true);

    proj = history.execute(
      proj,
      new ImportCaptionsCommand([{ id: "imp1", start: 3, end: 5, text: "दूसरी लाइन" }], false)
    );
    expect(proj.captions).toHaveLength(2);

    // Undo back to initial empty captions + untouched mix
    while (history.canUndo()) {
      proj = history.undo(proj);
    }
    expect(proj.tracks[0].clips).toHaveLength(0);
    expect(proj.captions).toHaveLength(0);
    expect(proj.audioMix?.duckingEnabled).toBe(false);
    expect(proj.tracks.find((t) => t.id === "a1")?.volume).toBe(1);

    // Redo text clip + caption
    proj = history.redo(proj);
    proj = history.redo(proj);
    expect(proj.tracks[0].clips).toHaveLength(1);
    expect(proj.captions).toHaveLength(1);
  });
});
