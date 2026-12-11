import { describe, expect, it, vi } from "vitest";
import { createNewProject, defaultClipTransform, defaultTextOverlayData } from "../../model/project";
import {
  AdaptiveDraftController,
  computeAspectFitRect,
  computeTrackDuckingMultiplier,
  resolveActiveAudioClips,
  resolveActiveTextLayers,
  resolveActiveVideoLayers,
} from "../timelinePlayback";
import {
  computeMp4SliceBounds,
  computeStreamSyncPlan,
  shouldActivateStreamingClip,
  shouldSeekStreamElement,
  withAudioRoleParam,
} from "../audioEngine";
import { computeClipFadeFactor } from "../textRenderer";
import {
  BoundedRangeSliceCache,
  CompactTrackIndex,
  fetchTrackSamplesRange,
  findNextSyncIndex,
  findPrecedingSyncIndex,
  findSampleIndexByTime,
} from "../mp4Index";

describe("Phase 1c WebCodecs playback helpers", () => {
  it("resolves up to 2 video tracks bottom-to-top, respects mute, speed, and gaps", () => {
    const proj = createNewProject("Playback", "9:16", 30);
    proj.assets.push({
      id: "a1",
      name: "clip1.mp4",
      path: "C:\\a1.mp4",
      type: "video",
      duration: 20,
      width: 1080,
      height: 1920,
      fps: 30,
      isVfr: false,
      hasAudio: true,
      proxyPath: "C:\\a1_proxy.mp4",
      proxyStatus: "ready",
      hash: "h1",
    });

    const v2 = proj.tracks.find((t) => t.id === "v2")!;
    const v1 = proj.tracks.find((t) => t.id === "v1")!;
    const a1 = proj.tracks.find((t) => t.id === "a1")!;

    v1.clips.push({
      id: "c1",
      assetId: "a1",
      in: 2,
      out: 12,
      start: 1,
      speed: 2,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    });
    v2.clips.push({
      id: "c2",
      assetId: "a1",
      in: 0,
      out: 4,
      start: 3,
      speed: 1,
      volume: 0.5,
      transform: { ...defaultClipTransform(), opacity: 0.6 },
      effects: [],
    });
    a1.clips.push({
      id: "c3",
      assetId: "a1",
      in: 0,
      out: 5,
      start: 1,
      speed: 1,
      volume: 0.8,
      transform: defaultClipTransform(),
      effects: [],
    });

    // Gap at t=0.5 -> black frame + silence
    expect(resolveActiveVideoLayers(proj, 0.5)).toHaveLength(0);
    expect(resolveActiveAudioClips(proj, 0.5)).toHaveLength(0);

    // Overlap at t=4 -> v1 bottom + v2 top, with v1 speed=2x source time = 2 + (4-1)*2 = 8
    const layers = resolveActiveVideoLayers(proj, 4);
    expect(layers).toHaveLength(2);
    expect(layers[0].track.id).toBe("v1");
    expect(layers[0].sourceTimeSec).toBe(8);
    expect(layers[1].track.id).toBe("v2");
    expect(layers[1].clip.transform.opacity).toBe(0.6);

    // Muting v2 hides v2 layer and mutes its audio
    v2.muted = true;
    expect(resolveActiveVideoLayers(proj, 4)).toHaveLength(1);
    const audioClips = resolveActiveAudioClips(proj, 4);
    expect(audioClips.map((c) => c.track.id)).toEqual(["v1", "a1"]);
  });

  it("auto-drops draft scale when behind and recovers when healthy", () => {
    const ctrl = new AdaptiveDraftController();
    expect(ctrl.getScale("auto")).toBe(1);
    expect(ctrl.recordWindow("auto", 18, 30, 8)).toBe(0.5);
    expect(ctrl.recordWindow("auto", 19, 30, 6)).toBe(0.35);

    // Four healthy windows step back up 0.35 -> 0.5
    for (let i = 0; i < 4; i++) {
      ctrl.recordWindow("auto", 29.8, 30, 0);
    }
    expect(ctrl.getScale("auto")).toBe(0.5);
    expect(ctrl.getScale("full")).toBe(1.0);
    expect(ctrl.getScale("draft")).toBe(0.5);
  });

  it("finds binary-search sample and GOP sync boundaries in MP4 compact index", () => {
    const track: CompactTrackIndex = {
      trackId: 1,
      codec: "avc1.64001f",
      count: 24,
      offsets: new Float64Array(24),
      sizes: new Uint32Array(24).fill(1000),
      ctsUs: Float64Array.from({ length: 24 }, (_, i) => i * 33333),
      durationsUs: new Uint32Array(24).fill(33333),
      isSync: Uint8Array.from({ length: 24 }, (_, i) => (i % 12 === 0 ? 1 : 0)),
    };

    const idx = findSampleIndexByTime(track, 500_000); // ~15th frame
    expect(idx).toBe(15);
    expect(findPrecedingSyncIndex(track, idx)).toBe(12);
    expect(findNextSyncIndex(track, idx)).toBe(24);
  });

  it("computes aspect-fit destination rectangles cleanly", () => {
    const r = computeAspectFitRect(1920, 1080, 1080, 1920);
    expect(r.w).toBe(1080);
    expect(Math.round(r.h)).toBe(608);
    expect(Math.round(r.y)).toBe(656);
  });

  it("evicts least-recently-used slices in BoundedRangeSliceCache without exceeding RAM budget", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const range = String((init?.headers as Record<string, string>)?.Range ?? "bytes=0-1023");
      const m = range.match(/bytes=(\d+)-(\d+)/);
      const len = m ? Number(m[2]) - Number(m[1]) + 1 : 1024;
      const bytes = new Uint8Array(len).fill(7);
      return new Response(bytes, {
        status: 206,
        headers: { "Content-Range": `bytes 0-${len - 1}/10000` },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const cache = new BoundedRangeSliceCache(2000);
      await cache.readRange("http://127.0.0.1/media/x", 0, 999);
      await cache.readRange("http://127.0.0.1/media/x", 1000, 1999);
      expect(cache.getByteUsage()).toBe(2000);

      // Access 0-999 again -> hits cache, promotes 0-999 as most recent
      await cache.readRange("http://127.0.0.1/media/x", 0, 999);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Reading 2000-2999 must evict 1000-1999 so total remains <= 2000
      await cache.readRange("http://127.0.0.1/media/x", 2000, 2999);
      expect(cache.getByteUsage()).toBe(2000);

      // Re-reading 0-999 stays cached (still 3 fetches), while 1000-1999 triggers a fetch
      await cache.readRange("http://127.0.0.1/media/x", 0, 999);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await cache.readRange("http://127.0.0.1/media/x", 1000, 1999);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("computes clip fades, audio ducking for A1 under A2 voice, and text overlays separately from 2 video decoder slots", () => {
    const proj = createNewProject("Phase1D Mix", "9:16", 30);
    proj.audioMix = { limiterEnabled: true, duckingEnabled: true, duckAmountDb: -12 };

    const txtClip = {
      id: "t1",
      assetId: "__text__",
      clipType: "text" as const,
      textData: defaultTextOverlayData("हिन्दी शीर्षक"),
      fadeIn: 1,
      fadeOut: 1,
      in: 0,
      out: 4,
      start: 2,
      speed: 1,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    };
    proj.tracks[0].clips.push(txtClip); // v2 text clip
    proj.tracks.find((t) => t.id === "a2")!.clips.push({
      id: "vo1",
      assetId: "vo_asset",
      in: 0,
      out: 3,
      start: 4,
      speed: 1,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    });

    // Text clip does NOT consume a video decoder slot
    expect(resolveActiveVideoLayers(proj, 3)).toHaveLength(0);
    expect(resolveActiveTextLayers(proj, 3)).toHaveLength(1);
    expect(computeClipFadeFactor(txtClip, 2.5)).toBeCloseTo(0.5, 4);
    expect(computeClipFadeFactor(txtClip, 4.0)).toBeCloseTo(1, 4);
    expect(computeClipFadeFactor(txtClip, 5.5)).toBeCloseTo(0.5, 4);

    // A1 ducks when A2 voice is active [4..7], stays 1.0 outside
    expect(computeTrackDuckingMultiplier(proj, "a1", 1.0)).toBe(1);
    expect(computeTrackDuckingMultiplier(proj, "a1", 5.0)).toBeCloseTo(Math.pow(10, -12 / 20), 4);
    expect(computeTrackDuckingMultiplier(proj, "a2", 5.0)).toBe(1);
  });

  it("activates streaming audio cleanly across split clips and ripple-deleted cuts", () => {
    // Adjacent split clips: clip1 [0..187.6], clip2 [187.6..249.3]
    // Lookahead at 186.8s must NOT activate clip2 prematurely (previously caused mute after cut)
    expect(shouldActivateStreamingClip(187.6, 249.3, 186.8)).toBe(false);
    expect(shouldActivateStreamingClip(0, 187.6, 186.8)).toBe(true);

    // As playhead crosses into clip2 (187.6..249.3), clip2 activates immediately
    expect(shouldActivateStreamingClip(0, 187.6, 187.62)).toBe(false);
    expect(shouldActivateStreamingClip(187.6, 249.3, 187.62)).toBe(true);

    // Contiguous split does not re-seek when currentTime is already synchronized
    expect(shouldSeekStreamElement(187.6, 187.62)).toBe(false);
    // Ripple-deleted cut (in jumped from 180s to 210s) triggers seek cleanly
    expect(shouldSeekStreamElement(180.02, 210.02)).toBe(true);

    // During post-seek cooldown window, small seek latency drift uses rate catchup (no seek loop)
    expect(
      computeStreamSyncPlan({
        currentSrcSec: 6.5,
        targetSrcSec: 6.88,
        baseRate: 1,
        clipChanged: false,
        nowMs: 1200,
        seekCooldownUntilMs: 2000,
      })
    ).toEqual({ shouldSeek: false, playbackRate: 1.12 });

    // On a clip cut boundary, non-contiguous cut triggers exactly one hard seek
    expect(
      computeStreamSyncPlan({
        currentSrcSec: 5.5,
        targetSrcSec: 6.5,
        baseRate: 1,
        clipChanged: true,
        nowMs: 1200,
        seekCooldownUntilMs: 2000,
      })
    ).toEqual({ shouldSeek: true, playbackRate: 1 });
  });

  it("avoids 60ms WebCodecs micro-slice churn and isolates audio stream cache keys", async () => {
    expect(withAudioRoleParam("http://127.0.0.1:9999/media/orig_1")).toBe(
      "http://127.0.0.1:9999/media/orig_1?role=audio"
    );
    expect(withAudioRoleParam("http://127.0.0.1:9999/media/orig_1?v=2")).toBe(
      "http://127.0.0.1:9999/media/orig_1?v=2&role=audio"
    );

    // Must schedule 0.9s chunks when lead < 0.95s, and wait cleanly when lead >= 0.95s
    expect(computeMp4SliceBounds(10.0, 25.0, 9.5, 1)).toEqual({
      shouldDecode: true,
      sliceEndT: 10.9,
    });
    expect(computeMp4SliceBounds(11.1, 25.0, 10.0, 1)).toEqual({
      shouldDecode: false,
      sliceEndT: 11.1,
    });

    // Coalesced range fetch batches >2MB interleaved runs instead of issuing dozens of 1-sample fetches
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const range = String((init?.headers as Record<string, string>)?.Range ?? "bytes=0-0");
      const m = range.match(/bytes=(\d+)-(\d+)/);
      const len = m ? Number(m[2]) - Number(m[1]) + 1 : 1;
      return new Response(new Uint8Array(len).fill(9), {
        status: 206,
        headers: { "Content-Range": `bytes 0-${len - 1}/10000000` },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const track: CompactTrackIndex = {
        trackId: 2,
        codec: "mp4a.40.2",
        count: 6,
        offsets: new Float64Array([100, 2000, 4000, 3_000_000, 3_002_000, 3_004_000]),
        sizes: new Uint32Array(6).fill(200),
        ctsUs: Float64Array.from({ length: 6 }, (_, i) => i * 21333),
        durationsUs: new Uint32Array(6).fill(21333),
        isSync: new Uint8Array(6).fill(1),
      };
      const cache = new BoundedRangeSliceCache(8 * 1024 * 1024);
      const samples = await fetchTrackSamplesRange("http://127.0.0.1/media/x", track, 0, 5, cache);
      expect(samples).toHaveLength(6);
      // Two coalesced cluster batches (around byte 100..4199 and 3000000..3004199), NOT 6 individual fetches
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
