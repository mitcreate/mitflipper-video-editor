import {
  Asset,
  CANVAS_PRESETS,
  CURRENT_PROJECT_VERSION,
  CanvasPresetId,
  Clip,
  FrameRate,
  ProjectDocument,
  SUPPORTED_FRAME_RATES,
  Track,
  createDefaultTracks,
  defaultAudioMixSettings,
  defaultCaptionStyle,
  defaultClipTransform,
  generateId,
  validateProject,
} from "./project";

export type MigrationFn = (doc: Record<string, unknown>, notes: string[]) => Record<string, unknown>;

function normalizePreset(rawPreset: unknown, width?: number, height?: number): CanvasPresetId {
  if (rawPreset === "9:16" || rawPreset === "16:9" || rawPreset === "1:1") {
    return rawPreset;
  }
  if (width && height) {
    if (width === height) return "1:1";
    return width > height ? "16:9" : "9:16";
  }
  return "9:16";
}

function normalizeFps(rawFps: unknown): FrameRate {
  const n = Number(rawFps);
  if (SUPPORTED_FRAME_RATES.includes(n as FrameRate)) {
    return n as FrameRate;
  }
  if (n > 45) return 60;
  if (n < 27 && n > 0) return 24;
  return 30;
}

function filenameFromPath(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/**
 * Migration hook registry keyed by source version (e.g. 0 -> 1).
 * Future phases can register 1 -> 2, 2 -> 3 hooks here cleanly.
 */
export const MIGRATIONS: Record<number, MigrationFn> = {
  0: (raw, notes) => {
    notes.push("Migrated legacy v0 project format to v1");
    const now = new Date().toISOString();
    const rawSettings = (raw.settings as Record<string, unknown> | undefined) ?? {};
    const preset = normalizePreset(
      rawSettings.preset ?? raw.preset,
      Number(rawSettings.width ?? raw.width) || undefined,
      Number(rawSettings.height ?? raw.height) || undefined
    );
    const dims = CANVAS_PRESETS[preset];
    const fps = normalizeFps(rawSettings.fps ?? raw.fps ?? 30);

    const rawAssets = Array.isArray(raw.assets)
      ? raw.assets
      : Array.isArray(raw.media)
        ? raw.media
        : [];

    const assets: Asset[] = rawAssets.map((item) => {
      const a = item as Record<string, unknown>;
      const path = String(a.path ?? "");
      const type =
        a.type === "audio" || a.type === "image" || a.type === "video" ? a.type : "video";
      return {
        id: String(a.id ?? generateId("asset")),
        name: String(a.name ?? filenameFromPath(path)),
        path,
        type,
        duration: Number(a.duration ?? 0),
        width: Number(a.width ?? 0),
        height: Number(a.height ?? 0),
        fps: Number(a.fps ?? 0),
        isVfr: Boolean(a.isVfr ?? false),
        hasAudio: a.hasAudio !== undefined ? Boolean(a.hasAudio) : type !== "image",
        proxyPath: typeof a.proxyPath === "string" ? a.proxyPath : null,
        proxyStatus:
          typeof a.proxyStatus === "string"
            ? (a.proxyStatus as Asset["proxyStatus"])
            : a.proxyPath
              ? "ready"
              : "pending",
        hash: String(a.hash ?? ""),
      };
    });

    const rawTracks = Array.isArray(raw.tracks) ? raw.tracks : null;
    let tracks: Track[] = createDefaultTracks();

    if (rawTracks && rawTracks.length > 0) {
      const defaults = createDefaultTracks();
      const mapped = rawTracks.map((tr, idx) => {
        const t = tr as Record<string, unknown>;
        const kind = t.kind === "audio" ? "audio" : "video";
        const rawClips = Array.isArray(t.clips) ? t.clips : [];
        const clips: Clip[] = rawClips.map((cl) => {
          const c = cl as Record<string, unknown>;
          const trObj = (c.transform as Record<string, unknown> | undefined) ?? {};
          return {
            id: String(c.id ?? generateId("clip")),
            assetId: String(c.assetId ?? ""),
            in: Number(c.in ?? 0),
            out: Number(c.out ?? 1),
            start: Number(c.start ?? 0),
            speed: Number(c.speed ?? 1) || 1,
            volume: c.volume !== undefined ? Number(c.volume) : 1,
            transform: {
              ...defaultClipTransform(),
              x: Number(trObj.x ?? 0),
              y: Number(trObj.y ?? 0),
              scaleX: Number(trObj.scaleX ?? 1),
              scaleY: Number(trObj.scaleY ?? 1),
              rotation: Number(trObj.rotation ?? 0),
              opacity: trObj.opacity !== undefined ? Number(trObj.opacity) : 1,
            },
            effects: Array.isArray(c.effects) ? (c.effects as Clip["effects"]) : [],
          };
        });
        return {
          id: String(t.id ?? defaults[idx]?.id ?? generateId("trk")),
          name: String(t.name ?? defaults[idx]?.name ?? `Track ${idx + 1}`),
          kind,
          muted: Boolean(t.muted ?? false),
          locked: Boolean(t.locked ?? false),
          volume: t.volume !== undefined ? Number(t.volume) : 1,
          clips,
        } satisfies Track;
      });
      const vTracks = mapped.filter((t) => t.kind === "video").slice(0, 2);
      const aTracks = mapped.filter((t) => t.kind === "audio").slice(0, 2);
      for (const defTrack of defaults.filter((d) => d.kind === "video")) {
        if (vTracks.length >= 2) break;
        if (!vTracks.some((t) => t.id === defTrack.id)) {
          vTracks.push(defTrack);
        }
      }
      for (const defTrack of defaults.filter((d) => d.kind === "audio")) {
        if (aTracks.length >= 2) break;
        if (!aTracks.some((t) => t.id === defTrack.id)) {
          aTracks.push(defTrack);
        }
      }
      tracks = [...vTracks, ...aTracks];
    }

    return {
      version: 1,
      id: String(raw.id ?? generateId("proj")),
      createdAt: String(raw.createdAt ?? now),
      updatedAt: String(raw.updatedAt ?? now),
      settings: {
        name: String(rawSettings.name ?? raw.name ?? "Migrated Project"),
        preset,
        width: dims.width,
        height: dims.height,
        fps,
      },
      assets,
      tracks,
      markers: Array.isArray(raw.markers) ? (raw.markers as ProjectDocument["markers"]) : [],
    };
  },
  1: (raw, notes) => {
    notes.push("Migrated v1 project format to v2 (text overlays, captions, audio mix)");
    const rawTracks = Array.isArray(raw.tracks) ? (raw.tracks as Track[]) : [];
    const tracks = rawTracks.map((tr) => ({
      ...tr,
      clips: (tr.clips ?? []).map((cl) => ({
        ...cl,
        clipType: cl.clipType ?? ("media" as const),
        fadeIn: cl.fadeIn ?? 0,
        fadeOut: cl.fadeOut ?? 0,
      })),
    }));
    return {
      ...raw,
      version: 2,
      tracks,
      markers: Array.isArray(raw.markers) ? raw.markers : [],
      captions: Array.isArray(raw.captions) ? raw.captions : [],
      captionStyle:
        raw.captionStyle && typeof raw.captionStyle === "object"
          ? raw.captionStyle
          : defaultCaptionStyle(),
      audioMix:
        raw.audioMix && typeof raw.audioMix === "object"
          ? raw.audioMix
          : defaultAudioMixSettings(),
    };
  },
  2: (raw, notes) => {
    notes.push("Migrated v2 project format to v3 (4 audio tracks, keyframes, filters, transitions)");
    const rawTracks = Array.isArray(raw.tracks) ? (raw.tracks as Track[]) : [];
    const existingIds = new Set(rawTracks.map((t) => t.id));
    const tracks = [...rawTracks];
    if (!existingIds.has("a3")) {
      tracks.push({ id: "a3", name: "Audio 3", kind: "audio", muted: false, locked: false, volume: 1, clips: [] });
    }
    if (!existingIds.has("a4")) {
      tracks.push({ id: "a4", name: "Audio 4", kind: "audio", muted: false, locked: false, volume: 1, clips: [] });
    }
    return {
      ...raw,
      version: 3,
      tracks,
    };
  },
};

export interface MigrationOutcome {
  project: ProjectDocument;
  migratedFrom: number | null;
  notes: string[];
}

export function migrateProject(rawInput: unknown): MigrationOutcome {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    throw new Error("Invalid .vproj JSON: root must be an object");
  }

  let doc = structuredClone(rawInput) as Record<string, unknown>;
  const initialVersion = typeof doc.version === "number" ? doc.version : 0;

  if (!Number.isInteger(initialVersion) || initialVersion < 0) {
    throw new Error(`Invalid .vproj version: ${String(doc.version)}`);
  }
  if (initialVersion > CURRENT_PROJECT_VERSION) {
    throw new Error(
      `Project version ${initialVersion} is newer than supported version ${CURRENT_PROJECT_VERSION}. Please update Video Editor.`
    );
  }

  const notes: string[] = [];
  let v = initialVersion;
  while (v < CURRENT_PROJECT_VERSION) {
    const hook = MIGRATIONS[v];
    if (!hook) {
      throw new Error(`Missing migration hook from v${v} to v${v + 1}`);
    }
    doc = hook(doc, notes);
    v++;
  }

  if (initialVersion === CURRENT_PROJECT_VERSION) {
    if (!Array.isArray(doc.markers)) doc.markers = [];
    if (!Array.isArray(doc.captions)) doc.captions = [];
    if (!doc.captionStyle || typeof doc.captionStyle !== "object") {
      doc.captionStyle = defaultCaptionStyle();
    }
    if (!doc.audioMix || typeof doc.audioMix !== "object") {
      doc.audioMix = defaultAudioMixSettings();
    }
  }

  const project = doc as unknown as ProjectDocument;
  const validation = validateProject(project);
  if (!validation.valid) {
    throw new Error(`Project validation failed: ${validation.errors.join("; ")}`);
  }

  return {
    project,
    migratedFrom: initialVersion !== CURRENT_PROJECT_VERSION ? initialVersion : null,
    notes,
  };
}
