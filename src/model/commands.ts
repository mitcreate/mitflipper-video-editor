import {
  Asset,
  AudioMixSettings,
  CANVAS_PRESETS,
  CanvasPresetId,
  CaptionCue,
  CaptionStyle,
  Clip,
  ClipKeyframe,
  EasingType,
  FrameRate,
  KeyframeProp,
  ProjectDocument,
  ProjectSettings,
  TextOverlayData,
  TimelineMarker,
  Track,
  cloneProject,
  defaultAudioMixSettings,
  defaultCaptionStyle,
  defaultClipTransform,
  defaultTextOverlayData,
  generateId,
  getClipTimelineDuration,
} from "./project";
import { sortAndNormalizeCaptions } from "./srt";
import { instantiateTemplateOnProject, ReelTemplate } from "./templates";
import {
  clampNonOverlappingClipStart,
  clampTrimTimeToNeighbors,
  computeTrimmedClip,
  CopiedClipItem,
  findNonOverlappingInsertStart,
  resolveTrackClipsNonOverlapping,
  rippleDeleteOnTrack,
  splitClipAt,
} from "./timelineOps";

export interface EditorCommand {
  readonly id: string;
  readonly label: string;
  readonly timestamp: number;
  execute(project: ProjectDocument): ProjectDocument;
  undo(project: ProjectDocument): ProjectDocument;
}

export interface HistoryEntryView {
  id: string;
  label: string;
  timestamp: number;
  isCurrent: boolean;
  isUndone: boolean;
}

const MAX_HISTORY = 200;

export class CommandHistory {
  private stack: EditorCommand[] = [];
  private cursor = -1;

  public execute(project: ProjectDocument, cmd: EditorCommand): ProjectDocument {
    const next = cmd.execute(cloneProject(project));
    next.updatedAt = new Date().toISOString();

    if (this.cursor < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.cursor + 1);
    }
    this.stack.push(cmd);
    if (this.stack.length > MAX_HISTORY) {
      this.stack.shift();
    } else {
      this.cursor++;
    }
    this.cursor = this.stack.length - 1;
    return next;
  }

  public canUndo(): boolean {
    return this.cursor >= 0;
  }

  public canRedo(): boolean {
    return this.cursor < this.stack.length - 1;
  }

  public undo(project: ProjectDocument): ProjectDocument {
    if (!this.canUndo()) return project;
    const cmd = this.stack[this.cursor];
    this.cursor--;
    const next = cmd.undo(cloneProject(project));
    next.updatedAt = new Date().toISOString();
    return next;
  }

  public redo(project: ProjectDocument): ProjectDocument {
    if (!this.canRedo()) return project;
    this.cursor++;
    const cmd = this.stack[this.cursor];
    const next = cmd.execute(cloneProject(project));
    next.updatedAt = new Date().toISOString();
    return next;
  }

  public jumpTo(project: ProjectDocument, targetIndex: number): ProjectDocument {
    if (targetIndex < -1 || targetIndex >= this.stack.length) {
      return project;
    }
    let current = project;
    while (this.cursor > targetIndex) {
      current = this.undo(current);
    }
    while (this.cursor < targetIndex) {
      current = this.redo(current);
    }
    return current;
  }

  public clear(): void {
    this.stack = [];
    this.cursor = -1;
  }

  public getCursor(): number {
    return this.cursor;
  }

  public getEntries(): HistoryEntryView[] {
    return this.stack.map((cmd, idx) => ({
      id: cmd.id,
      label: cmd.label,
      timestamp: cmd.timestamp,
      isCurrent: idx === this.cursor,
      isUndone: idx > this.cursor,
    }));
  }
}

export class UpdateProjectSettingsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private prevSettings: ProjectSettings | null = null;
  private readonly patch: Partial<{ name: string; preset: CanvasPresetId; fps: FrameRate }>;

  constructor(patch: Partial<{ name: string; preset: CanvasPresetId; fps: FrameRate }>) {
    this.patch = patch;
    const parts: string[] = [];
    if (patch.name !== undefined) parts.push(`name="${patch.name}"`);
    if (patch.preset !== undefined) parts.push(patch.preset);
    if (patch.fps !== undefined) parts.push(`${patch.fps}fps`);
    this.label = `Project settings (${parts.join(", ")})`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevSettings = { ...project.settings };
    const nextPreset = this.patch.preset ?? project.settings.preset;
    const dims = CANVAS_PRESETS[nextPreset];
    project.settings = {
      name:
        this.patch.name !== undefined
          ? this.patch.name.trim() || project.settings.name
          : project.settings.name,
      preset: nextPreset,
      width: dims.width,
      height: dims.height,
      fps: this.patch.fps ?? project.settings.fps,
    };
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevSettings) {
      project.settings = { ...this.prevSettings };
    }
    return project;
  }
}

export class AddAssetsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly added: Asset[];

  constructor(assets: Asset[]) {
    this.added = structuredClone(assets);
    this.label =
      assets.length === 1
        ? `Import "${assets[0].name}"`
        : `Import ${assets.length} media files`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const existingPaths = new Set(project.assets.map((a) => a.path));
    for (const a of this.added) {
      if (!existingPaths.has(a.path) && !project.assets.some((p) => p.id === a.id)) {
        project.assets.push(structuredClone(a));
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    const ids = new Set(this.added.map((a) => a.id));
    project.assets = project.assets.filter((a) => !ids.has(a.id));
    for (const track of project.tracks) {
      track.clips = track.clips.filter((c) => !ids.has(c.assetId));
    }
    return project;
  }
}

export class RemoveAssetCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly assetId: string;
  private removedAsset: Asset | null = null;
  private removedClips: Array<{ trackId: string; clip: Clip }> = [];

  constructor(assetId: string, assetName?: string) {
    this.assetId = assetId;
    this.label = `Remove asset ${assetName ?? assetId}`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const found = project.assets.find((a) => a.id === this.assetId);
    if (found) {
      this.removedAsset = structuredClone(found);
      project.assets = project.assets.filter((a) => a.id !== this.assetId);
    }
    this.removedClips = [];
    for (const track of project.tracks) {
      const kept: Clip[] = [];
      for (const c of track.clips) {
        if (c.assetId === this.assetId) {
          this.removedClips.push({ trackId: track.id, clip: structuredClone(c) });
        } else {
          kept.push(c);
        }
      }
      track.clips = kept;
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.removedAsset) {
      project.assets.push(structuredClone(this.removedAsset));
    }
    for (const entry of this.removedClips) {
      const track = project.tracks.find((t) => t.id === entry.trackId);
      if (track) track.clips.push(structuredClone(entry.clip));
    }
    return project;
  }
}

export class RelinkAssetCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly assetId: string;
  private readonly nextPatch: Partial<Asset>;
  private prevSnapshot: Asset | null = null;

  constructor(assetId: string, nextPatch: Partial<Asset>, displayName?: string) {
    this.assetId = assetId;
    this.nextPatch = structuredClone(nextPatch);
    this.label = `Relink "${displayName ?? assetId}"`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const idx = project.assets.findIndex((a) => a.id === this.assetId);
    if (idx >= 0) {
      this.prevSnapshot = structuredClone(project.assets[idx]);
      project.assets[idx] = { ...project.assets[idx], ...this.nextPatch };
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevSnapshot) {
      const idx = project.assets.findIndex((a) => a.id === this.assetId);
      if (idx >= 0) {
        project.assets[idx] = structuredClone(this.prevSnapshot);
      }
    }
    return project;
  }
}

export class AddClipCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly trackId: string;
  private readonly clip: Clip;
  public get createdClipId(): string {
    return this.clip.id;
  }

  constructor(trackId: string, asset: Asset, startSec: number) {
    this.trackId = trackId;
    const dur = asset.duration > 0 ? asset.duration : 5;
    this.clip = {
      id: generateId("clip"),
      assetId: asset.id,
      in: 0,
      out: dur,
      start: Math.max(0, startSec),
      speed: 1,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    };
    this.label = `Add "${asset.name}" to ${trackId.toUpperCase()}`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const track = project.tracks.find((t) => t.id === this.trackId);
    if (track) {
      const item = structuredClone(this.clip);
      item.start = findNonOverlappingInsertStart(
        track.clips,
        item.start,
        getClipTimelineDuration(item)
      );
      track.clips.push(item);
      track.clips.sort((a, b) => a.start - b.start);
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    const track = project.tracks.find((t) => t.id === this.trackId);
    if (track) {
      track.clips = track.clips.filter((c) => c.id !== this.clip.id);
    }
    return project;
  }
}

export class UpdateClipCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipId: string;
  private readonly patch: Partial<Clip>;
  private prevTrackClips: Clip[] | null = null;
  private trackId: string | null = null;

  constructor(clipId: string, patch: Partial<Clip>, label = "Edit clip properties") {
    this.clipId = clipId;
    this.patch = structuredClone(patch);
    this.label = label;
  }

  execute(project: ProjectDocument): ProjectDocument {
    for (const track of project.tracks) {
      const idx = track.clips.findIndex((c) => c.id === this.clipId);
      if (idx >= 0) {
        this.trackId = track.id;
        this.prevTrackClips = structuredClone(track.clips);
        track.clips[idx] = {
          ...track.clips[idx],
          ...this.patch,
          transform: {
            ...track.clips[idx].transform,
            ...(this.patch.transform ?? {}),
          },
        };
        if (
          this.patch.speed !== undefined ||
          this.patch.in !== undefined ||
          this.patch.out !== undefined ||
          this.patch.start !== undefined
        ) {
          track.clips = resolveTrackClipsNonOverlapping(
            track.clips,
            new Set([this.clipId])
          );
        }
        break;
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.trackId && this.prevTrackClips) {
      const track = project.tracks.find((t) => t.id === this.trackId);
      if (track) {
        track.clips = structuredClone(this.prevTrackClips);
      }
    }
    return project;
  }
}

export class RemoveClipCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipId: string;
  private removed: { trackId: string; clip: Clip } | null = null;

  constructor(clipId: string) {
    this.clipId = clipId;
    this.label = "Delete clip";
  }

  execute(project: ProjectDocument): ProjectDocument {
    for (const track of project.tracks) {
      const found = track.clips.find((c) => c.id === this.clipId);
      if (found) {
        this.removed = { trackId: track.id, clip: structuredClone(found) };
        track.clips = track.clips.filter((c) => c.id !== this.clipId);
        break;
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.removed) {
      const track = project.tracks.find((t) => t.id === this.removed!.trackId);
      if (track) {
        track.clips.push(structuredClone(this.removed.clip));
        track.clips.sort((a, b) => a.start - b.start);
      }
    }
    return project;
  }
}

export interface ClipPlacementUpdate {
  clipId: string;
  targetTrackId: string;
  newStart: number;
}

export class MoveClipsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly updates: ClipPlacementUpdate[];
  private readonly allowOverlap: boolean;
  private prevTracks: Track[] | null = null;

  constructor(updates: ClipPlacementUpdate[], allowOverlap = false) {
    this.updates = structuredClone(updates);
    this.allowOverlap = allowOverlap;
    this.label =
      updates.length === 1 ? "Move clip" : `Move ${updates.length} clips`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    const updateMap = new Map(this.updates.map((u) => [u.clipId, u]));
    const extracted = new Map<string, { srcTrack: Track; clip: Clip }>();

    for (const track of project.tracks) {
      if (track.locked) continue;
      for (const clip of track.clips) {
        if (updateMap.has(clip.id)) {
          extracted.set(clip.id, { srcTrack: track, clip: structuredClone(clip) });
        }
      }
    }

    for (const [clipId, info] of extracted) {
      const upd = updateMap.get(clipId)!;
      const targetTrack = project.tracks.find((t) => t.id === upd.targetTrackId);
      if (!targetTrack || targetTrack.locked || targetTrack.kind !== info.srcTrack.kind) {
        continue;
      }
      info.srcTrack.clips = info.srcTrack.clips.filter((c) => c.id !== clipId);
      const desiredStart = Math.max(0, Number(upd.newStart.toFixed(6)));
      const finalStart = this.allowOverlap
        ? desiredStart
        : clampNonOverlappingClipStart(
            targetTrack.clips,
            desiredStart,
            getClipTimelineDuration(info.clip)
          );
      targetTrack.clips.push({
        ...info.clip,
        start: finalStart,
      });
      targetTrack.clips.sort((a, b) => a.start - b.start);
    }

    for (const track of project.tracks) {
      track.clips.sort((a, b) => a.start - b.start);
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class TrimClipCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipId: string;
  private readonly edge: "left" | "right";
  private readonly targetTimeSec: number;
  private readonly allowOverlap: boolean;
  private prevTracks: Track[] | null = null;

  constructor(
    clipId: string,
    edge: "left" | "right",
    targetTimeSec: number,
    allowOverlap = false
  ) {
    this.clipId = clipId;
    this.edge = edge;
    this.targetTimeSec = targetTimeSec;
    this.allowOverlap = allowOverlap;
    this.label = `Trim clip (${edge})`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    for (const track of project.tracks) {
      if (track.locked) continue;
      const idx = track.clips.findIndex((c) => c.id === this.clipId);
      if (idx >= 0) {
        const c = track.clips[idx];
        const safeTime = this.allowOverlap
          ? this.targetTimeSec
          : clampTrimTimeToNeighbors(
              track.clips,
              this.clipId,
              this.edge,
              this.targetTimeSec
            );
        track.clips[idx] = computeTrimmedClip(
          c,
          this.edge,
          safeTime,
          assetMap.get(c.assetId)
        );
        track.clips.sort((a, b) => a.start - b.start);
        break;
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class SplitClipsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipIds: Set<string>;
  private readonly playheadSec: number;
  private prevTracks: Track[] | null = null;
  public createdRightIds: string[] = [];

  constructor(clipIds: string[], playheadSec: number) {
    this.clipIds = new Set(clipIds);
    this.playheadSec = playheadSec;
    this.label = `Split at ${playheadSec.toFixed(2)}s`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    this.createdRightIds = [];

    for (const track of project.tracks) {
      if (track.locked) continue;
      const nextClips: Clip[] = [];
      for (const clip of track.clips) {
        if (!this.clipIds.has(clip.id)) {
          nextClips.push(clip);
          continue;
        }
        const pair = splitClipAt(clip, this.playheadSec);
        if (pair) {
          this.createdRightIds.push(pair[1].id);
          nextClips.push(pair[0], pair[1]);
        } else {
          nextClips.push(clip);
        }
      }
      track.clips = resolveTrackClipsNonOverlapping(
        nextClips,
        new Set(this.createdRightIds)
      );
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class DeleteClipsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipIds: Set<string>;
  private prevTracks: Track[] | null = null;

  constructor(clipIds: string[]) {
    this.clipIds = new Set(clipIds);
    this.label =
      clipIds.length === 1 ? "Delete clip" : `Delete ${clipIds.length} clips`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    for (const track of project.tracks) {
      if (track.locked) continue;
      track.clips = track.clips.filter((c) => !this.clipIds.has(c.id));
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class RippleDeleteClipsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipIds: Set<string>;
  private prevTracks: Track[] | null = null;

  constructor(clipIds: string[]) {
    this.clipIds = new Set(clipIds);
    this.label =
      clipIds.length === 1
        ? "Ripple delete clip"
        : `Ripple delete ${clipIds.length} clips`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    project.tracks = project.tracks.map((t) =>
      rippleDeleteOnTrack(t, this.clipIds)
    );
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class PasteClipsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly items: CopiedClipItem[];
  private readonly playheadSec: number;
  private prevTracks: Track[] | null = null;
  public createdIds: string[] = [];

  constructor(items: CopiedClipItem[], playheadSec: number) {
    this.items = structuredClone(items);
    this.playheadSec = Math.max(0, playheadSec);
    this.label =
      items.length === 1 ? "Paste clip" : `Paste ${items.length} clips`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    this.createdIds = [];

    for (const item of this.items) {
      let track = project.tracks.find((t) => t.id === item.trackId && !t.locked);
      if (!track) {
        track = project.tracks.find(
          (t) => t.kind === item.trackKind && !t.locked
        );
      }
      if (!track) continue;

      const dur = getClipTimelineDuration(item.clip);
      const safeStart = findNonOverlappingInsertStart(
        track.clips,
        this.playheadSec + item.offsetStart,
        dur
      );
      const newClip: Clip = {
        ...structuredClone(item.clip),
        id: generateId("clip"),
        start: safeStart,
      };
      this.createdIds.push(newClip.id);
      track.clips.push(newClip);
      track.clips.sort((a, b) => a.start - b.start);
    }

    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class DropAssetClipCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly trackId: string;
  private readonly asset: Asset;
  private readonly startSec: number;
  private prevTracks: Track[] | null = null;
  public createdClipId: string | null = null;

  constructor(trackId: string, asset: Asset, startSec: number) {
    this.trackId = trackId;
    this.asset = structuredClone(asset);
    this.startSec = Math.max(0, startSec);
    this.label = `Drop "${asset.name}" on ${trackId.toUpperCase()}`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevTracks = structuredClone(project.tracks);
    const track = project.tracks.find((t) => t.id === this.trackId);
    if (!track || track.locked) return project;
    if (track.kind === "video" && this.asset.type === "audio") return project;
    if (track.kind === "audio" && this.asset.type === "image") return project;

    const dur = this.asset.duration > 0 ? this.asset.duration : 5;
    const clipId = generateId("clip");
    this.createdClipId = clipId;
    const safeStart = findNonOverlappingInsertStart(
      track.clips,
      this.startSec,
      dur
    );
    track.clips.push({
      id: clipId,
      assetId: this.asset.id,
      in: 0,
      out: dur,
      start: safeStart,
      speed: 1,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    });
    track.clips.sort((a, b) => a.start - b.start);
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    return project;
  }
}

export class ToggleTrackMuteCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly trackId: string;

  constructor(trackId: string) {
    this.trackId = trackId;
    this.label = `Toggle mute ${trackId.toUpperCase()}`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const t = project.tracks.find((tr) => tr.id === this.trackId);
    if (t) t.muted = !t.muted;
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    return this.execute(project);
  }
}

export class ToggleTrackLockCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly trackId: string;

  constructor(trackId: string) {
    this.trackId = trackId;
    this.label = `Toggle lock ${trackId.toUpperCase()}`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const t = project.tracks.find((tr) => tr.id === this.trackId);
    if (t) t.locked = !t.locked;
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    return this.execute(project);
  }
}

export class AddMarkerCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly marker: TimelineMarker;

  constructor(timeSec: number, label = "Marker", color = "#f59e0b") {
    this.marker = {
      id: generateId("mrk"),
      time: Math.max(0, Number(timeSec.toFixed(3))),
      label,
      color,
    };
    this.label = `Add marker @ ${this.marker.time.toFixed(1)}s`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    project.markers = [...(project.markers ?? []), structuredClone(this.marker)].sort(
      (a, b) => a.time - b.time
    );
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    project.markers = (project.markers ?? []).filter((m) => m.id !== this.marker.id);
    return project;
  }
}

export class RemoveMarkerCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Remove marker";
  public readonly timestamp = Date.now();
  private readonly markerId: string;
  private removed: TimelineMarker | null = null;

  constructor(markerId: string) {
    this.markerId = markerId;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const found = (project.markers ?? []).find((m) => m.id === this.markerId);
    if (found) {
      this.removed = structuredClone(found);
      project.markers = (project.markers ?? []).filter((m) => m.id !== this.markerId);
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.removed) {
      project.markers = [...(project.markers ?? []), structuredClone(this.removed)].sort(
        (a, b) => a.time - b.time
      );
    }
    return project;
  }
}

export class UpdateMarkerCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Update marker";
  public readonly timestamp = Date.now();
  private readonly markerId: string;
  private readonly patch: { time?: number; label?: string; color?: string };
  private prevMarker: TimelineMarker | null = null;

  constructor(
    markerId: string,
    patch: { time?: number; label?: string; color?: string }
  ) {
    this.markerId = markerId;
    this.patch = { ...patch };
  }

  execute(project: ProjectDocument): ProjectDocument {
    const markers = project.markers ?? [];
    const idx = markers.findIndex((m) => m.id === this.markerId);
    if (idx >= 0) {
      this.prevMarker = structuredClone(markers[idx]);
      const updated: TimelineMarker = {
        ...markers[idx],
        ...this.patch,
        time:
          this.patch.time !== undefined
            ? Math.max(0, Number(this.patch.time.toFixed(3)))
            : markers[idx].time,
        label:
          this.patch.label !== undefined
            ? this.patch.label.trim() || "Marker"
            : markers[idx].label,
      };
      const next = [...markers];
      next[idx] = updated;
      next.sort((a, b) => a.time - b.time);
      project.markers = next;
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevMarker) {
      const next = (project.markers ?? []).filter((m) => m.id !== this.markerId);
      next.push(structuredClone(this.prevMarker));
      next.sort((a, b) => a.time - b.time);
      project.markers = next;
    }
    return project;
  }
}

export class ClearMarkersCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Clear all markers";
  public readonly timestamp = Date.now();
  private prevMarkers: TimelineMarker[] | null = null;

  execute(project: ProjectDocument): ProjectDocument {
    this.prevMarkers = structuredClone(project.markers ?? []);
    project.markers = [];
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevMarkers) {
      project.markers = structuredClone(this.prevMarkers);
    }
    return project;
  }
}

export class RippleDeleteRangeCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly startSec: number;
  private readonly endSec: number;
  private prevTracks: Track[] | null = null;
  private prevMarkers: TimelineMarker[] | null = null;

  constructor(startSec: number, endSec: number) {
    this.startSec = Math.max(0, Math.min(startSec, endSec));
    this.endSec = Math.max(this.startSec, Math.max(startSec, endSec));
    this.label = `Ripple cut ${this.startSec.toFixed(1)}s–${this.endSec.toFixed(1)}s`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const span = this.endSec - this.startSec;
    if (span <= 1e-4) return project;

    this.prevTracks = structuredClone(project.tracks);
    this.prevMarkers = structuredClone(project.markers ?? []);

    project.tracks = project.tracks.map((track) => {
      if (track.locked) return track;

      // 1. Split clips crossing startSec or endSec
      let clips = structuredClone(track.clips);
      for (const boundary of [this.startSec, this.endSec]) {
        const next: Clip[] = [];
        for (const c of clips) {
          const pair = splitClipAt(c, boundary);
          if (pair) next.push(pair[0], pair[1]);
          else next.push(c);
        }
        clips = next;
      }

      // 2. Delete segments completely inside [startSec, endSec], ripple later clips left cleanly
      const deleteIds = new Set(
        clips
          .filter((c) => {
            const cEnd = c.start + getClipTimelineDuration(c);
            return c.start >= this.startSec - 1e-4 && cEnd <= this.endSec + 1e-4;
          })
          .map((c) => c.id)
      );

      if (deleteIds.size > 0) {
        return rippleDeleteOnTrack({ ...track, clips }, deleteIds);
      }

      // If no clips were inside [startSec, endSec] (empty gap cut), close the empty gap cleanly
      const shifted = clips.map((c) =>
        c.start >= this.endSec - 1e-4
          ? { ...c, start: Math.max(this.startSec, Number((c.start - span).toFixed(6))) }
          : c
      );
      return { ...track, clips: resolveTrackClipsNonOverlapping(shifted) };
    });

    project.markers = (project.markers ?? [])
      .filter((m) => m.time < this.startSec - 1e-4 || m.time >= this.endSec - 1e-4)
      .map((m) =>
        m.time >= this.endSec - 1e-4
          ? { ...m, time: Math.max(this.startSec, Number((m.time - span).toFixed(3))) }
          : m
      );

    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevTracks) {
      project.tracks = structuredClone(this.prevTracks);
    }
    if (this.prevMarkers) {
      project.markers = structuredClone(this.prevMarkers);
    }
    return project;
  }
}

export class AddTextClipCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly trackId: string;
  private readonly clip: Clip;
  public get createdClipId(): string {
    return this.clip.id;
  }

  constructor(
    trackId: string,
    startSec: number,
    durationSec = 4,
    textData: TextOverlayData = defaultTextOverlayData()
  ) {
    this.trackId = trackId;
    const dur = Math.max(0.25, durationSec);
    this.clip = {
      id: generateId("txt"),
      assetId: "__text__",
      clipType: "text",
      textData: structuredClone(textData),
      fadeIn: 0,
      fadeOut: 0,
      in: 0,
      out: dur,
      start: Math.max(0, startSec),
      speed: 1,
      volume: 1,
      transform: defaultClipTransform(),
      effects: [],
    };
    this.label = `Add text "${textData.text.slice(0, 18)}"`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const track = project.tracks.find((t) => t.id === this.trackId);
    if (!track || track.kind !== "video" || track.locked) return project;
    const item = structuredClone(this.clip);
    item.start = findNonOverlappingInsertStart(
      track.clips,
      item.start,
      getClipTimelineDuration(item)
    );
    track.clips.push(item);
    track.clips.sort((a, b) => a.start - b.start);
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    const track = project.tracks.find((t) => t.id === this.trackId);
    if (!track) return project;
    track.clips = track.clips.filter((c) => c.id !== this.clip.id);
    return project;
  }
}

export class AddCaptionCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly cue: CaptionCue;

  constructor(start: number, end: number, text: string) {
    const s = Math.max(0, Number(start.toFixed(3)));
    const e = Math.max(s + 0.2, Number(end.toFixed(3)));
    this.cue = { id: generateId("cap"), start: s, end: e, text };
    this.label = `Add caption "${text.slice(0, 16)}"`;
  }

  public get createdCaptionId(): string {
    return this.cue.id;
  }

  execute(project: ProjectDocument): ProjectDocument {
    project.captions = sortAndNormalizeCaptions([
      ...(project.captions ?? []),
      structuredClone(this.cue),
    ]);
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    project.captions = (project.captions ?? []).filter((c) => c.id !== this.cue.id);
    return project;
  }
}

export class UpdateCaptionCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Edit caption";
  public readonly timestamp = Date.now();
  private readonly cueId: string;
  private readonly patch: Partial<CaptionCue>;
  private prev: CaptionCue | null = null;

  constructor(cueId: string, patch: Partial<CaptionCue>) {
    this.cueId = cueId;
    this.patch = structuredClone(patch);
  }

  execute(project: ProjectDocument): ProjectDocument {
    const list = project.captions ?? [];
    const idx = list.findIndex((c) => c.id === this.cueId);
    if (idx < 0) return project;
    if (!this.prev) this.prev = structuredClone(list[idx]);
    list[idx] = { ...list[idx], ...structuredClone(this.patch) };
    project.captions = sortAndNormalizeCaptions(list);
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (!this.prev) return project;
    project.captions = sortAndNormalizeCaptions(
      (project.captions ?? []).map((c) =>
        c.id === this.cueId ? structuredClone(this.prev!) : c
      )
    );
    return project;
  }
}

export class DeleteCaptionCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Delete caption";
  public readonly timestamp = Date.now();
  private readonly cueId: string;
  private removed: CaptionCue | null = null;

  constructor(cueId: string) {
    this.cueId = cueId;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const found = (project.captions ?? []).find((c) => c.id === this.cueId);
    if (found) {
      this.removed = structuredClone(found);
      project.captions = (project.captions ?? []).filter((c) => c.id !== this.cueId);
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (!this.removed) return project;
    project.captions = sortAndNormalizeCaptions([
      ...(project.captions ?? []),
      structuredClone(this.removed),
    ]);
    return project;
  }
}

export class ImportCaptionsCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly incoming: CaptionCue[];
  private readonly replaceExisting: boolean;
  private prevCaptions: CaptionCue[] = [];

  constructor(incoming: CaptionCue[], replaceExisting = false) {
    this.incoming = structuredClone(incoming);
    this.replaceExisting = replaceExisting;
    this.label = `Import ${incoming.length} caption(s)`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    this.prevCaptions = structuredClone(project.captions ?? []);
    const base = this.replaceExisting ? [] : this.prevCaptions;
    project.captions = sortAndNormalizeCaptions([
      ...base,
      ...structuredClone(this.incoming),
    ]);
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    project.captions = structuredClone(this.prevCaptions);
    return project;
  }
}

export class UpdateCaptionStyleCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Update caption style";
  public readonly timestamp = Date.now();
  private readonly patch: Partial<CaptionStyle>;
  private prevStyle: CaptionStyle | null = null;

  constructor(patch: Partial<CaptionStyle>) {
    this.patch = structuredClone(patch);
  }

  execute(project: ProjectDocument): ProjectDocument {
    const cur = project.captionStyle ?? defaultCaptionStyle();
    if (!this.prevStyle) this.prevStyle = structuredClone(cur);
    project.captionStyle = { ...cur, ...structuredClone(this.patch) };
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevStyle) {
      project.captionStyle = structuredClone(this.prevStyle);
    }
    return project;
  }
}

export class UpdateTrackVolumeCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly trackId: string;
  private readonly nextVolume: number;
  private prevVolume = 1;

  constructor(trackId: string, volume: number) {
    this.trackId = trackId;
    this.nextVolume = Math.max(0, Math.min(2, volume));
    this.label = `Set ${trackId.toUpperCase()} volume`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    const tr = project.tracks.find((t) => t.id === this.trackId);
    if (!tr) return project;
    this.prevVolume = tr.volume;
    tr.volume = this.nextVolume;
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    const tr = project.tracks.find((t) => t.id === this.trackId);
    if (tr) tr.volume = this.prevVolume;
    return project;
  }
}

export class UpdateAudioMixCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Update audio mix settings";
  public readonly timestamp = Date.now();
  private readonly patch: Partial<AudioMixSettings>;
  private prevMix: AudioMixSettings | null = null;

  constructor(patch: Partial<AudioMixSettings>) {
    this.patch = structuredClone(patch);
  }

  execute(project: ProjectDocument): ProjectDocument {
    const cur = project.audioMix ?? defaultAudioMixSettings();
    if (!this.prevMix) this.prevMix = structuredClone(cur);
    project.audioMix = { ...cur, ...structuredClone(this.patch) };
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevMix) {
      project.audioMix = structuredClone(this.prevMix);
    }
    return project;
  }
}

export class SetKeyframeCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly clipId: string;
  private readonly keyframe: ClipKeyframe;
  private prevKeyframes: ClipKeyframe[] | undefined;

  constructor(
    clipId: string,
    prop: KeyframeProp,
    timeSec: number,
    value: number,
    easing: EasingType = "ease-in-out"
  ) {
    this.clipId = clipId;
    this.keyframe = {
      id: generateId("kf"),
      prop,
      time: Math.max(0, Number(timeSec.toFixed(3))),
      value: Number(value.toFixed(4)),
      easing,
    };
    this.label = `Keyframe ${prop} @ ${this.keyframe.time.toFixed(1)}s`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    for (const tr of project.tracks) {
      const clip = tr.clips.find((c) => c.id === this.clipId);
      if (clip) {
        if (this.prevKeyframes === undefined) {
          this.prevKeyframes = structuredClone(clip.keyframes ?? []);
        }
        const existing = (clip.keyframes ?? []).filter(
          (k) => !(k.prop === this.keyframe.prop && Math.abs(k.time - this.keyframe.time) < 0.04)
        );
        existing.push(structuredClone(this.keyframe));
        existing.sort((a, b) => a.time - b.time);
        clip.keyframes = existing;
        break;
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevKeyframes === undefined) return project;
    for (const tr of project.tracks) {
      const clip = tr.clips.find((c) => c.id === this.clipId);
      if (clip) {
        clip.keyframes = structuredClone(this.prevKeyframes);
        break;
      }
    }
    return project;
  }
}

export class RemoveKeyframeCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Remove keyframe";
  public readonly timestamp = Date.now();
  private readonly clipId: string;
  private readonly keyframeId: string;
  private prevKeyframes: ClipKeyframe[] | undefined;

  constructor(clipId: string, keyframeId: string) {
    this.clipId = clipId;
    this.keyframeId = keyframeId;
  }

  execute(project: ProjectDocument): ProjectDocument {
    for (const tr of project.tracks) {
      const clip = tr.clips.find((c) => c.id === this.clipId);
      if (clip) {
        if (this.prevKeyframes === undefined) {
          this.prevKeyframes = structuredClone(clip.keyframes ?? []);
        }
        clip.keyframes = (clip.keyframes ?? []).filter((k) => k.id !== this.keyframeId);
        break;
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevKeyframes === undefined) return project;
    for (const tr of project.tracks) {
      const clip = tr.clips.find((c) => c.id === this.clipId);
      if (clip) {
        clip.keyframes = structuredClone(this.prevKeyframes);
        break;
      }
    }
    return project;
  }
}

export class ApplyTemplateCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly template: ReelTemplate;
  private prevSnapshot: ProjectDocument | null = null;

  constructor(template: ReelTemplate) {
    this.template = structuredClone(template);
    this.label = `Apply template "${template.name}"`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (!this.prevSnapshot) {
      this.prevSnapshot = structuredClone(project);
    }
    return instantiateTemplateOnProject(project, this.template);
  }

  undo(): ProjectDocument {
    return structuredClone(this.prevSnapshot!);
  }
}

export class ApplyAutoReframeCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label = "Auto Reframe (16:9 to 9:16)";
  public readonly timestamp = Date.now();
  private readonly clipId: string;
  private readonly keyframes: ClipKeyframe[];
  private prevKeyframes: ClipKeyframe[] | undefined;

  constructor(clipId: string, keyframes: ClipKeyframe[]) {
    this.clipId = clipId;
    this.keyframes = structuredClone(keyframes);
  }

  execute(project: ProjectDocument): ProjectDocument {
    for (const tr of project.tracks) {
      const clip = tr.clips.find((c) => c.id === this.clipId);
      if (clip) {
        if (this.prevKeyframes === undefined) {
          this.prevKeyframes = structuredClone(clip.keyframes ?? []);
        }
        const preserved = (clip.keyframes ?? []).filter(
          (k) => k.prop !== "x" && k.prop !== "scaleX" && k.prop !== "scaleY"
        );
        clip.keyframes = [...preserved, ...structuredClone(this.keyframes)].sort(
          (a, b) => a.time - b.time
        );
        if (this.keyframes.length > 0) {
          clip.transform = {
            ...clip.transform,
            x: this.keyframes[0].prop === "x" ? this.keyframes[0].value : clip.transform.x,
          };
        }
        break;
      }
    }
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevKeyframes === undefined) return project;
    for (const tr of project.tracks) {
      const clip = tr.clips.find((c) => c.id === this.clipId);
      if (clip) {
        clip.keyframes = structuredClone(this.prevKeyframes);
        break;
      }
    }
    return project;
  }
}

export class ApplyBeatMarkersCommand implements EditorCommand {
  public readonly id = generateId("cmd");
  public readonly label: string;
  public readonly timestamp = Date.now();
  private readonly timesSec: number[];
  private readonly replaceExistingBeats: boolean;
  private prevMarkers: TimelineMarker[] | undefined;

  constructor(timesSec: number[], replaceExistingBeats = true) {
    this.timesSec = [...timesSec];
    this.replaceExistingBeats = replaceExistingBeats;
    this.label = `Add ${timesSec.length} beat markers`;
  }

  execute(project: ProjectDocument): ProjectDocument {
    if (this.prevMarkers === undefined) {
      this.prevMarkers = structuredClone(project.markers ?? []);
    }
    const base = this.replaceExistingBeats
      ? (project.markers ?? []).filter((m) => !m.label.startsWith("Beat"))
      : [...(project.markers ?? [])];
    const added: TimelineMarker[] = this.timesSec.map((t, i) => ({
      id: generateId("m_beat"),
      time: Math.max(0, t),
      label: `Beat ${i + 1}`,
      color: "#f59e0b",
    }));
    project.markers = [...base, ...added].sort((a, b) => a.time - b.time);
    return project;
  }

  undo(project: ProjectDocument): ProjectDocument {
    if (this.prevMarkers !== undefined) {
      project.markers = structuredClone(this.prevMarkers);
    }
    return project;
  }
}
