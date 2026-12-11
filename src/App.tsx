import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioPlaybackEngine } from "./engine/audioEngine";
import {
  DraftModeSetting,
  PreviewQualityMode,
} from "./engine/timelinePlayback";
import {
  AddAssetsCommand,
  AddCaptionCommand,
  AddClipCommand,
  AddMarkerCommand,
  AddTextClipCommand,
  ApplyAutoReframeCommand,
  ApplyBeatMarkersCommand,
  ApplyTemplateCommand,
  ClearMarkersCommand,
  CommandHistory,
  DeleteCaptionCommand,
  DeleteClipsCommand,
  DropAssetClipCommand,
  EditorCommand,
  ImportCaptionsCommand,
  MoveClipsCommand,
  PasteClipsCommand,
  RelinkAssetCommand,
  RemoveAssetCommand,
  RemoveKeyframeCommand,
  RemoveMarkerCommand,
  RippleDeleteClipsCommand,
  RippleDeleteRangeCommand,
  SetKeyframeCommand,
  SplitClipsCommand,
  ToggleTrackLockCommand,
  ToggleTrackMuteCommand,
  TrimClipCommand,
  UpdateAudioMixCommand,
  UpdateCaptionCommand,
  UpdateCaptionStyleCommand,
  UpdateClipCommand,
  UpdateMarkerCommand,
  UpdateProjectSettingsCommand,
  UpdateTrackVolumeCommand,
} from "./model/commands";
import { migrateProject } from "./model/migrations";
import {
  Asset,
  CanvasPresetId,
  Clip,
  createNewProject,
  defaultClipTransform,
  FrameRate,
  getProjectDuration,
  ProjectDocument,
} from "./model/project";
import {
  buildClipboardFromSelection,
  CopiedClipItem,
  findAdjacentEditPoint,
  findClipsAtPlayhead,
  shouldAutoGenerateProxy,
} from "./model/timelineOps";
import {
  AppSettings,
  autosaveSnapshot,
  cancelProxyJob,
  checkPathsExist,
  discardCrashRecovery,
  EncoderProbeInfo,
  enqueueProxyJob,
  getAppSettings,
  getStartupInfo,
  getSystemMetrics,
  listenFileDrop,
  listenProxyProgress,
  openProjectFromFile,
  pickMediaFiles,
  pickOpenProjectFile,
  pickRelinkFile,
  pickSaveProjectFile,
  probeMediaBatch,
  ProxyProgressEvent,
  RecoverySnapshot,
  reportOptInCrash,
  saveAppSettings,
  saveProjectToFile,
  saveVoiceoverWav,
  SystemMetrics,
  validateProjectOnBackend,
} from "./services/tauriBridge";
import { UiLanguage } from "./model/i18n";
import { CrashRecoveryDialog } from "./components/CrashRecoveryDialog";
import { ExportDialog } from "./components/ExportDialog";
import { FirstRunModal } from "./components/FirstRunModal";
import { MediaBin } from "./components/MediaBin";
import { PreviewPanel } from "./components/PreviewPanel";
import {
  PropertiesPanel,
  RightInspectorTab,
} from "./components/PropertiesPanel";
import { RelinkDialog } from "./components/RelinkDialog";
import { SettingsModal } from "./components/SettingsModal";
import { BinDragPayload, TimelineEditor } from "./components/TimelineEditor";
import { TimelineToolbar } from "./components/TimelineToolbar";
import { TopBar } from "./components/TopBar";

export default function App() {
  const historyRef = useRef(new CommandHistory());
  const [project, setProject] = useState<ProjectDocument>(() =>
    createNewProject("Untitled Project", "9:16", 30)
  );
  const [projectFilePath, setProjectFilePath] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [, setHistoryTick] = useState(0);

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<CopiedClipItem[]>([]);
  const [rightTab, setRightTab] = useState<RightInspectorTab>("properties");

  const [playheadSec, setPlayheadSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [shuttleRate, setShuttleRate] = useState(1);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [markInSec, setMarkInSec] = useState<number | null>(null);
  const [markOutSec, setMarkOutSec] = useState<number | null>(null);
  const [showMarkerManager, setShowMarkerManager] = useState(false);
  const [focusMarkerId, setFocusMarkerId] = useState<string | null>(null);
  const [pxPerSec, setPxPerSec] = useState(32);
  const [binDrag, setBinDrag] = useState<BinDragPayload | null>(null);
  const [previewQuality, setPreviewQuality] = useState<PreviewQualityMode>("proxy");
  const [draftMode, setDraftMode] = useState<DraftModeSetting>("auto");
  const [masterVolume, setMasterVolume] = useState(1);
  const [showPerfOverlay, setShowPerfOverlay] = useState(false);

  const audioEngineRef = useRef<AudioPlaybackEngine | null>(null);
  if (!audioEngineRef.current) {
    audioEngineRef.current = new AudioPlaybackEngine();
  }
  const qualityRef = useRef(previewQuality);
  qualityRef.current = previewQuality;
  const masterVolumeRef = useRef(masterVolume);
  masterVolumeRef.current = masterVolume;

  const [encoderInfo, setEncoderInfo] = useState<EncoderProbeInfo | null>(null);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [recoverySnap, setRecoverySnap] = useState<RecoverySnapshot | null>(null);

  const [missingAssetIds, setMissingAssetIds] = useState<Set<string>>(new Set());
  const [showRelinkDialog, setShowRelinkDialog] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showFirstRun, setShowFirstRun] = useState(false);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const appSettingsRef = useRef<AppSettings | null>(null);
  appSettingsRef.current = appSettings;
  const [proxyProgress, setProxyProgress] = useState<Record<string, ProxyProgressEvent>>({});
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [autosaveLabel, setAutosaveLabel] = useState("Saved");
  const [toastError, setToastError] = useState<string | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const projectFilePathRef = useRef(projectFilePath);
  projectFilePathRef.current = projectFilePath;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const playheadRef = useRef(playheadSec);
  playheadRef.current = playheadSec;

  const projectDurationSec = useMemo(() => getProjectDuration(project), [project]);

  const runCommand = useCallback((cmd: EditorCommand) => {
    setProject((prev) => historyRef.current.execute(prev, cmd));
    setIsDirty(true);
    setAutosaveLabel("Unsaved");
    setHistoryTick((t) => t + 1);
  }, []);

  const handleUndo = useCallback(() => {
    if (!historyRef.current.canUndo()) return;
    setProject((prev) => historyRef.current.undo(prev));
    setIsDirty(true);
    setAutosaveLabel("Unsaved");
    setHistoryTick((t) => t + 1);
  }, []);

  const handleRedo = useCallback(() => {
    if (!historyRef.current.canRedo()) return;
    setProject((prev) => historyRef.current.redo(prev));
    setIsDirty(true);
    setAutosaveLabel("Unsaved");
    setHistoryTick((t) => t + 1);
  }, []);

  const handleJumpHistory = useCallback((idx: number) => {
    setProject((prev) => historyRef.current.jumpTo(prev, idx));
    setIsDirty(true);
    setAutosaveLabel("Unsaved");
    setHistoryTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const engine = audioEngineRef.current;
    return () => {
      engine?.dispose();
    };
  }, []);

  // Playback / shuttle loop driven by AudioContext master clock
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    if (!isPlaying) {
      engine.pause();
      return;
    }

    engine.start(
      previewDocRef.current,
      playheadRef.current,
      shuttleRate,
      qualityRef.current,
      masterVolumeRef.current
    );

    let rafId = 0;
    let lastUiCommitMs = 0;
    const step = () => {
      const next = Math.max(0, engine.getMasterTimelineTime());
      playheadRef.current = next;
      const total = getProjectDuration(previewDocRef.current);
      if (shuttleRate > 0 && total > 0 && next >= total) {
        engine.pause();
        setPlayheadSec(total);
        setIsPlaying(false);
        setShuttleRate(1);
        return;
      }
      if (shuttleRate < 0 && next <= 0) {
        engine.pause();
        setPlayheadSec(0);
        setIsPlaying(false);
        setShuttleRate(1);
        return;
      }
      const now = performance.now();
      if (now - lastUiCommitMs >= 40) {
        lastUiCommitMs = now;
        setPlayheadSec(next);
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      engine.pause();
    };
  }, [isPlaying, shuttleRate]);

  // Global MediaBin drag tracker
  useEffect(() => {
    if (!binDrag) return;
    const onMove = (e: PointerEvent) => {
      setBinDrag((prev) =>
        prev ? { ...prev, clientX: e.clientX, clientY: e.clientY } : null
      );
    };
    const onUp = () => {
      window.setTimeout(() => setBinDrag(null), 0);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [Boolean(binDrag)]);

  const importPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      setIsProbing(true);
      setToastError(null);
      try {
        const probed = await probeMediaBatch(paths);
        if (probed.length === 0) return;
        runCommand(new AddAssetsCommand(probed));
        setSelectedAssetId(probed[0].id);

        const targetFps = projectRef.current.settings.fps;
        const autoMode = appSettingsRef.current?.autoProxyMode ?? "smart";
        for (const asset of probed) {
          audioEngineRef.current?.ensureAudioCacheForAsset(asset);
          if (shouldAutoGenerateProxy(asset, autoMode)) {
            setProxyProgress((prev) => ({
              ...prev,
              [asset.id]: {
                assetId: asset.id,
                status: "queued",
                progressPct: 0,
                speed: "",
                proxyPath: null,
                duration: null,
                error: null,
              },
            }));
            void enqueueProxyJob(asset, targetFps);
          }
        }
      } catch (e) {
        setToastError(String(e));
      } finally {
        setIsProbing(false);
      }
    },
    [runCommand]
  );

  const openProjectAtPath = useCallback(async (path: string) => {
    setToastError(null);
    try {
      const opened = await openProjectFromFile(path);
      const { project: migrated } = migrateProject(opened.rawJson);
      await validateProjectOnBackend(migrated);

      historyRef.current.clear();
      setProject(migrated);
      setProjectFilePath(opened.path);
      setIsDirty(false);
      setSelectedAssetId(migrated.assets[0]?.id ?? null);
      setSelectedClipIds(new Set());
      setPlayheadSec(0);
      setIsPlaying(false);
      setHistoryTick((t) => t + 1);
      setAutosaveLabel("Opened");

      const missingSet = new Set(opened.missingAssetIds);
      setMissingAssetIds(missingSet);
      for (const asset of migrated.assets) {
        if (!missingSet.has(asset.id)) {
          audioEngineRef.current?.ensureAudioCacheForAsset(asset);
        }
      }
      if (missingSet.size > 0) {
        setShowRelinkDialog(true);
      }
    } catch (e) {
      setToastError(String(e));
    }
  }, []);

  // Startup probe + crash recovery + settings/first-run + CLI .vproj association check
  useEffect(() => {
    getStartupInfo()
      .then(({ encoderInfo: info, recovery, initialProjectPath }) => {
        setEncoderInfo(info);
        if (initialProjectPath) {
          void openProjectAtPath(initialProjectPath);
        } else if (recovery) {
          setRecoverySnap(recovery);
        }
      })
      .catch((e) => setToastError(`Startup error: ${String(e)}`));

    getAppSettings()
      .then((s) => {
        setAppSettings(s);
        if (!s.firstRunCompleted) {
          setShowFirstRun(true);
        }
      })
      .catch(() => {});

    const onWinError = (ev: ErrorEvent) => {
      void reportOptInCrash(`UI Error: ${ev.message}`);
    };
    const onUnhandled = (ev: PromiseRejectionEvent) => {
      void reportOptInCrash(`Unhandled Rejection: ${String(ev.reason)}`);
    };
    window.addEventListener("error", onWinError);
    window.addEventListener("unhandledrejection", onUnhandled);
    return () => {
      window.removeEventListener("error", onWinError);
      window.removeEventListener("unhandledrejection", onUnhandled);
    };
  }, [openProjectAtPath]);

  // Proxy progress events
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listenProxyProgress((ev) => {
      setProxyProgress((prev) => ({ ...prev, [ev.assetId]: ev }));
      if (
        ev.status === "ready" ||
        ev.status === "error" ||
        ev.status === "cancelled"
      ) {
        setProject((prev) => {
          const oldAsset = prev.assets.find((a) => a.id === ev.assetId);
          const resolvedDur =
            ev.duration && ev.duration > 0
              ? oldAsset && oldAsset.duration <= 0
                ? ev.duration
                : oldAsset?.duration ?? ev.duration
              : oldAsset?.duration ?? 0;
          const shouldPatchClipOut = Boolean(
            oldAsset && oldAsset.duration <= 0 && resolvedDur > 0
          );

          return {
            ...prev,
            assets: prev.assets.map((a) =>
              a.id === ev.assetId
                ? {
                    ...a,
                    duration: resolvedDur,
                    proxyPath: ev.proxyPath ?? a.proxyPath,
                    proxyStatus:
                      ev.status === "ready"
                        ? "ready"
                        : ev.status === "error"
                          ? "error"
                          : "pending",
                  }
                : a
            ),
            tracks: shouldPatchClipOut
              ? prev.tracks.map((t) => ({
                  ...t,
                  clips: t.clips.map((c) =>
                    c.assetId === ev.assetId && c.out === 5
                      ? { ...c, out: resolvedDur }
                      : c
                  ),
                }))
              : prev.tracks,
          };
        });
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // Native Explorer drag-and-drop listener
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listenFileDrop({
      onHover: setIsDraggingOver,
      onDrop: (paths) => void importPaths(paths),
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [importPaths]);

  // 30-second autosave interval
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!isDirtyRef.current) return;
      void autosaveSnapshot(projectRef.current, projectFilePathRef.current)
        .then(() => {
          const t = new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          });
          setAutosaveLabel(`Autosaved ${t}`);
        })
        .catch(() => {});
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Live RAM / CPU sampler
  useEffect(() => {
    const sample = () => {
      void getSystemMetrics()
        .then(setMetrics)
        .catch(() => {});
    };
    sample();
    const id = window.setInterval(sample, 2000);
    return () => window.clearInterval(id);
  }, []);

  const handleSave = useCallback(async (forceSaveAs = false) => {
    setToastError(null);
    try {
      let targetPath = forceSaveAs ? null : projectFilePathRef.current;
      if (!targetPath) {
        targetPath = await pickSaveProjectFile(projectRef.current.settings.name);
      }
      if (!targetPath) return;
      await validateProjectOnBackend(projectRef.current);
      const saved = await saveProjectToFile(targetPath, projectRef.current);
      setProjectFilePath(saved);
      setIsDirty(false);
      setAutosaveLabel("Saved");
    } catch (e) {
      setToastError(String(e));
    }
  }, []);

  // Timeline Editing Actions
  const handleSplitAtPlayhead = useCallback(() => {
    const t = playheadRef.current;
    const hits = findClipsAtPlayhead(projectRef.current, t);
    const chosen =
      selectedClipIds.size > 0
        ? hits.filter((h) => selectedClipIds.has(h.clip.id))
        : hits;
    const targetIds = (chosen.length > 0 ? chosen : hits).map((h) => h.clip.id);
    if (targetIds.length === 0) return;

    const cmd = new SplitClipsCommand(targetIds, t);
    runCommand(cmd);
    if (cmd.createdRightIds.length > 0) {
      setSelectedClipIds(new Set(cmd.createdRightIds));
    }
  }, [runCommand, selectedClipIds]);

  const handleDeleteSelected = useCallback(
    (ripple: boolean) => {
      if (selectedClipIds.size === 0) return;
      const ids = Array.from(selectedClipIds);
      runCommand(
        ripple ? new RippleDeleteClipsCommand(ids) : new DeleteClipsCommand(ids)
      );
      setSelectedClipIds(new Set());
    },
    [runCommand, selectedClipIds]
  );

  const handleCopySelected = useCallback(() => {
    const items = buildClipboardFromSelection(projectRef.current, selectedClipIds);
    if (items.length > 0) {
      setClipboard(items);
    }
  }, [selectedClipIds]);

  const handlePaste = useCallback(() => {
    if (clipboard.length === 0) return;
    const cmd = new PasteClipsCommand(clipboard, playheadRef.current);
    runCommand(cmd);
    if (cmd.createdIds.length > 0) {
      setSelectedClipIds(new Set(cmd.createdIds));
    }
  }, [clipboard, runCommand]);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (!prev) {
        const total = getProjectDuration(previewDocRef.current);
        if (total > 0 && playheadRef.current >= total) {
          playheadRef.current = 0;
          setPlayheadSec(0);
        }
        setShuttleRate(1);
        return true;
      }
      return false;
    });
  }, []);

  const seekPlayheadExact = useCallback((sec: number) => {
    const total = getProjectDuration(previewDocRef.current);
    const maxBound = total > 0 ? total : Number.POSITIVE_INFINITY;
    const clamped = Math.max(0, Math.min(maxBound, Number(sec.toFixed(6))));
    setIsPlaying(false);
    setShuttleRate(1);
    playheadRef.current = clamped;
    audioEngineRef.current?.seek(clamped);
    setPlayheadSec(clamped);
  }, []);

  const handleStepFrame = useCallback(
    (deltaFrames: number) => {
      const fps = Math.max(1, projectRef.current.settings.fps);
      const step = deltaFrames / fps;
      seekPlayheadExact(playheadRef.current + step);
    },
    [seekPlayheadExact]
  );

  const handleSeekBySeconds = useCallback(
    (deltaSec: number) => {
      seekPlayheadExact(playheadRef.current + deltaSec);
    },
    [seekPlayheadExact]
  );

  const handleJumpEditPoint = useCallback(
    (dir: -1 | 1) => {
      const target = findAdjacentEditPoint(
        previewDocRef.current,
        playheadRef.current,
        dir
      );
      seekPlayheadExact(target);
    },
    [seekPlayheadExact]
  );

  const handleZoomFit = useCallback(() => {
    const dur = getProjectDuration(projectRef.current);
    const fit =
      dur > 0 ? Math.max(0.5, Number((820 / (dur + 8)).toFixed(2))) : 32;
    setPxPerSec(Math.min(160, fit));
  }, []);

  // Global keyboard shortcuts (Phase 1a + Phase 1b)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      const key = e.key.toLowerCase();

      if (e.ctrlKey || e.metaKey) {
        if (key === "z" && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
        } else if (key === "y" || (key === "z" && e.shiftKey)) {
          e.preventDefault();
          handleRedo();
        } else if (key === "s") {
          e.preventDefault();
          void handleSave(e.shiftKey);
        } else if (key === "p" && e.shiftKey) {
          e.preventDefault();
          setShowPerfOverlay((s) => !s);
        } else if (key === "c" && !inInput) {
          e.preventDefault();
          handleCopySelected();
        } else if (key === "v" && !inInput) {
          e.preventDefault();
          handlePaste();
        } else if (e.key === "ArrowLeft" && !inInput) {
          e.preventDefault();
          handleJumpEditPoint(-1);
        } else if (e.key === "ArrowRight" && !inInput) {
          e.preventDefault();
          handleJumpEditPoint(1);
        }
        return;
      }

      if (inInput) return;

      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if (key === "k") {
        e.preventDefault();
        setIsPlaying(false);
        setShuttleRate(1);
      } else if (key === "l") {
        e.preventDefault();
        setIsPlaying(true);
        setShuttleRate((r) => (r >= 4 ? 4 : r <= 0 ? 1 : r * 2));
      } else if (key === "j") {
        e.preventDefault();
        setIsPlaying(true);
        setShuttleRate((r) => (r <= -4 ? -4 : r >= 0 ? -1 : r * 2));
      } else if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        const sorted = [...(projectRef.current.markers ?? [])].sort((a, b) => a.time - b.time);
        const cur = playheadRef.current;
        const prev = [...sorted].reverse().find((m) => m.time < cur - 0.05) ?? sorted[sorted.length - 1];
        if (prev) {
          setIsPlaying(false);
          setShuttleRate(1);
          audioEngineRef.current?.seek(prev.time);
          setPlayheadSec(prev.time);
        }
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        const sorted = [...(projectRef.current.markers ?? [])].sort((a, b) => a.time - b.time);
        const cur = playheadRef.current;
        const next = sorted.find((m) => m.time > cur + 0.05) ?? sorted[0];
        if (next) {
          setIsPlaying(false);
          setShuttleRate(1);
          audioEngineRef.current?.seek(next.time);
          setPlayheadSec(next.time);
        }
      } else if (e.altKey && key === "x") {
        e.preventDefault();
        setMarkInSec(null);
        setMarkOutSec(null);
      } else if (e.key === "Home") {
        e.preventDefault();
        seekPlayheadExact(0);
      } else if (e.key === "End") {
        e.preventDefault();
        seekPlayheadExact(getProjectDuration(previewDocRef.current));
      } else if (e.shiftKey && e.key === "ArrowLeft") {
        e.preventDefault();
        handleSeekBySeconds(-5);
      } else if (e.shiftKey && e.key === "ArrowRight") {
        e.preventDefault();
        handleSeekBySeconds(5);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleStepFrame(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleStepFrame(1);
      } else if (key === "s") {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        handleDeleteSelected(e.shiftKey);
      } else if (key === "m") {
        e.preventDefault();
        runCommand(new AddMarkerCommand(playheadRef.current));
      } else if (key === "i") {
        e.preventDefault();
        setMarkInSec(playheadRef.current);
      } else if (key === "o") {
        e.preventDefault();
        setMarkOutSec(playheadRef.current);
      } else if (key === "n") {
        e.preventDefault();
        setSnapEnabled((s) => !s);
      } else if (key === "f") {
        e.preventDefault();
        setFollowPlayhead((f) => !f);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleUndo,
    handleRedo,
    handleSave,
    handleCopySelected,
    handlePaste,
    handleTogglePlay,
    handleStepFrame,
    handleSeekBySeconds,
    handleJumpEditPoint,
    seekPlayheadExact,
    handleSplitAtPlayhead,
    handleDeleteSelected,
    runCommand,
  ]);

  const handleOpen = async () => {
    try {
      const path = await pickOpenProjectFile();
      if (!path) return;
      await openProjectAtPath(path);
    } catch (e) {
      setToastError(String(e));
    }
  };

  const handleNewProject = () => {
    historyRef.current.clear();
    setProject(createNewProject("Untitled Project", "9:16", 30));
    setProjectFilePath(null);
    setIsDirty(false);
    setMissingAssetIds(new Set());
    setSelectedAssetId(null);
    setSelectedClipIds(new Set());
    setMarkInSec(null);
    setMarkOutSec(null);
    setShowMarkerManager(false);
    setPlayheadSec(0);
    setIsPlaying(false);
    setProxyProgress({});
    setHistoryTick((t) => t + 1);
    setAutosaveLabel("New");
  };

  const handleRelinkAsset = async (asset: Asset) => {
    setToastError(null);
    try {
      const newPath = await pickRelinkFile(asset.name);
      if (!newPath) return;
      const [probed] = await probeMediaBatch([newPath]);
      if (!probed) return;

      runCommand(
        new RelinkAssetCommand(
          asset.id,
          {
            name: probed.name,
            path: probed.path,
            duration: probed.duration,
            width: probed.width,
            height: probed.height,
            fps: probed.fps,
            isVfr: probed.isVfr,
            hasAudio: probed.hasAudio,
            hash: probed.hash,
            proxyPath: null,
            proxyStatus: probed.type === "video" ? "pending" : "skipped",
          },
          asset.name
        )
      );

      setMissingAssetIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.id);
        if (next.size === 0) setShowRelinkDialog(false);
        return next;
      });

      if (shouldAutoGenerateProxy(probed, appSettingsRef.current?.autoProxyMode ?? "smart")) {
        void enqueueProxyJob(
          { ...probed, id: asset.id },
          projectRef.current.settings.fps
        );
      }
    } catch (e) {
      setToastError(String(e));
    }
  };

  const handleRecoverSession = async () => {
    if (!recoverySnap) return;
    try {
      const { project: recovered } = migrateProject(recoverySnap.projectJson);
      await validateProjectOnBackend(recovered);
      historyRef.current.clear();
      setProject(recovered);
      setProjectFilePath(recoverySnap.sourcePath);
      setIsDirty(true);
      setAutosaveLabel("Recovered");
      setRecoverySnap(null);

      if (recovered.assets.length > 0) {
        const existsFlags = await checkPathsExist(
          recovered.assets.map((a) => a.path)
        );
        const missing = new Set<string>();
        recovered.assets.forEach((a, i) => {
          if (!existsFlags[i]) missing.add(a.id);
        });
        setMissingAssetIds(missing);
        if (missing.size > 0) setShowRelinkDialog(true);
      }
    } catch (e) {
      setToastError(`Recovery failed: ${String(e)}`);
      setRecoverySnap(null);
    }
  };

  const handleDiscardRecovery = async () => {
    setRecoverySnap(null);
    await discardCrashRecovery().catch(() => {});
  };

  const selectedAsset = useMemo(
    () => project.assets.find((a) => a.id === selectedAssetId) ?? null,
    [project.assets, selectedAssetId]
  );

  const primarySelectedClip = useMemo(() => {
    const firstId = Array.from(selectedClipIds)[0];
    if (!firstId) return null;
    for (const t of project.tracks) {
      const c = t.clips.find((cl) => cl.id === firstId);
      if (c) return c;
    }
    return null;
  }, [project.tracks, selectedClipIds]);

  const hasTimelineClips = useMemo(
    () => project.tracks.some((t) => t.clips.length > 0),
    [project.tracks]
  );

  // Allow playing & scrubbing a selected Media Bin video/audio clip with full sound even
  // before dragging it onto a timeline track.
  const previewDoc = useMemo(() => {
    if (hasTimelineClips || !selectedAsset || selectedAsset.type === "image") {
      return project;
    }
    const temp = createNewProject(
      project.settings.name,
      project.settings.preset,
      project.settings.fps
    );
    temp.assets = [selectedAsset];
    const trackId = selectedAsset.type === "audio" ? "a1" : "v1";
    const tr = temp.tracks.find((t) => t.id === trackId)!;
    tr.clips = [
      {
        id: `__bin_preview_${selectedAsset.id}`,
        assetId: selectedAsset.id,
        in: 0,
        out: Math.max(0.5, selectedAsset.duration || 5),
        start: 0,
        speed: 1,
        volume: 1,
        transform: defaultClipTransform(),
        effects: [],
      },
    ];
    return temp;
  }, [project, hasTimelineClips, selectedAsset]);

  const previewDocRef = useRef(previewDoc);
  previewDocRef.current = previewDoc;

  // Keep live audio mix synchronized when volume, track mute, clips, or quality change
  useEffect(() => {
    audioEngineRef.current?.updateMix(previewDoc, masterVolume, previewQuality);
  }, [previewDoc, masterVolume, previewQuality]);

  useEffect(() => {
    if (!hasTimelineClips) {
      setIsPlaying(false);
      setShuttleRate(1);
      setPlayheadSec(0);
      audioEngineRef.current?.seek(0);
    }
  }, [selectedAssetId, hasTimelineClips]);

  const handleAddTextClip = useCallback(() => {
    const cmd = new AddTextClipCommand("v2", playheadRef.current);
    runCommand(cmd);
    setSelectedClipIds(new Set([cmd.createdClipId]));
    setRightTab("properties");
  }, [runCommand]);

  const handleSaveVoiceover = useCallback(
    async (
      pcmFloat32: Float32Array,
      sampleRate: number,
      clipName: string,
      startAtSec: number
    ) => {
      const wavPath = await saveVoiceoverWav(pcmFloat32, sampleRate, 1, clipName);
      const probed = await probeMediaBatch([wavPath]);
      if (probed.length === 0) return;
      const asset = probed[0];
      runCommand(new AddAssetsCommand([asset]));
      const addCmd = new AddClipCommand("a2", asset, startAtSec);
      runCommand(addCmd);
      setSelectedAssetId(asset.id);
      setSelectedClipIds(new Set([addCmd.createdClipId]));
    },
    [runCommand]
  );

  const missingAssetsList = useMemo(
    () => project.assets.filter((a) => missingAssetIds.has(a.id)),
    [project.assets, missingAssetIds]
  );

  return (
    <div className="h-screen w-screen flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden select-none">
      <TopBar
        projectName={project.settings.name}
        projectFilePath={projectFilePath}
        isDirty={isDirty}
        canUndo={historyRef.current.canUndo()}
        canRedo={historyRef.current.canRedo()}
        historyCount={historyRef.current.getEntries().length}
        missingCount={missingAssetsList.length}
        autosaveLabel={autosaveLabel}
        encoderInfo={encoderInfo}
        metrics={metrics}
        language={(appSettings?.language as UiLanguage) || "en"}
        onNewProject={handleNewProject}
        onOpenProject={() => void handleOpen()}
        onSaveProject={() => void handleSave(false)}
        onSaveProjectAs={() => void handleSave(true)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onOpenHistory={() => setRightTab("history")}
        onOpenRelink={() => setShowRelinkDialog(true)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenExport={() => {
          setIsPlaying(false);
          setShowExportDialog(true);
        }}
      />

      {toastError && (
        <div className="bg-red-950 border-b border-red-800 px-3 py-1.5 text-xs text-red-200 flex items-center justify-between">
          <span>{toastError}</span>
          <button
            onClick={() => setToastError(null)}
            className="text-red-300 hover:text-white px-2"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex-1 grid grid-cols-[290px_1fr_344px] grid-rows-[minmax(0,1fr)] min-h-0 overflow-hidden">
        <MediaBin
          assets={project.assets}
          selectedAssetId={selectedAssetId}
          missingAssetIds={missingAssetIds}
          proxyProgress={proxyProgress}
          isDraggingOver={isDraggingOver}
          isProbing={isProbing}
          onImportClick={() => void pickMediaFiles().then(importPaths)}
          onSelectAsset={setSelectedAssetId}
          onStartDragAsset={(asset, clientX, clientY) =>
            setBinDrag({ asset, clientX, clientY })
          }
          onAddToTimeline={(asset, trackId) => {
            const start = getProjectDuration(projectRef.current);
            const cmd = new AddClipCommand(trackId, asset, start);
            runCommand(cmd);
            setSelectedAssetId(asset.id);
          }}
          onCancelProxy={(assetId) => {
            void cancelProxyJob(assetId);
          }}
          onRetryProxy={(asset) => {
            setProxyProgress((prev) => ({
              ...prev,
              [asset.id]: {
                assetId: asset.id,
                status: "queued",
                progressPct: 0,
                speed: "",
                proxyPath: null,
                duration: null,
                error: null,
              },
            }));
            void enqueueProxyJob(asset, project.settings.fps);
          }}
          onRemoveAsset={(asset) => {
            void cancelProxyJob(asset.id);
            runCommand(new RemoveAssetCommand(asset.id, asset.name));
            if (selectedAssetId === asset.id) setSelectedAssetId(null);
          }}
          onRelinkAsset={(asset) => void handleRelinkAsset(asset)}
        />

        <PreviewPanel
          project={project}
          selectedAsset={selectedAsset}
          audioEngine={audioEngineRef.current}
          playheadSec={playheadSec}
          projectDurationSec={projectDurationSec}
          isPlaying={isPlaying}
          shuttleRate={shuttleRate}
          missingAssetIds={missingAssetIds}
          hasTimelineClips={hasTimelineClips}
          metrics={metrics}
          masterVolume={masterVolume}
          onMasterVolumeChange={setMasterVolume}
          quality={previewQuality}
          onQualityChange={setPreviewQuality}
          draftMode={draftMode}
          onDraftModeChange={setDraftMode}
          showPerfOverlay={showPerfOverlay}
          onTogglePerfOverlay={() => setShowPerfOverlay((s) => !s)}
          onTogglePlay={handleTogglePlay}
          onStepFrame={handleStepFrame}
          onSeekBySeconds={handleSeekBySeconds}
          onJumpEditPoint={handleJumpEditPoint}
          onSeekTimeline={seekPlayheadExact}
        />

        <PropertiesPanel
          activeTab={rightTab}
          onTabChange={setRightTab}
          project={project}
          playheadSec={playheadSec}
          selectedAsset={selectedAsset}
          selectedClip={primarySelectedClip}
          historyEntries={historyRef.current.getEntries()}
          onUpdateSettings={(
            patch: Partial<{ name: string; preset: CanvasPresetId; fps: FrameRate }>
          ) => runCommand(new UpdateProjectSettingsCommand(patch))}
          onUpdateClip={(clipId: string, patch: Partial<Clip>, label?: string) =>
            runCommand(new UpdateClipCommand(clipId, patch, label))
          }
          onJumpHistory={handleJumpHistory}
          onAddCaption={(start, end, text) =>
            runCommand(new AddCaptionCommand(start, end, text))
          }
          onUpdateCaption={(cueId, patch) =>
            runCommand(new UpdateCaptionCommand(cueId, patch))
          }
          onDeleteCaption={(cueId) =>
            runCommand(new DeleteCaptionCommand(cueId))
          }
          onImportCaptions={(cues, replace) =>
            runCommand(new ImportCaptionsCommand(cues, replace))
          }
          onUpdateCaptionStyle={(patch) =>
            runCommand(new UpdateCaptionStyleCommand(patch))
          }
          onTrackVolumeChange={(trackId, volume) =>
            runCommand(new UpdateTrackVolumeCommand(trackId, volume))
          }
          onToggleTrackMute={(trackId) =>
            runCommand(new ToggleTrackMuteCommand(trackId))
          }
          onUpdateAudioMix={(patch) =>
            runCommand(new UpdateAudioMixCommand(patch))
          }
          onSaveVoiceover={handleSaveVoiceover}
          onSetKeyframe={(clipId, prop, localTimeSec, value, easing) =>
            runCommand(new SetKeyframeCommand(clipId, prop, localTimeSec, value, easing))
          }
          onRemoveKeyframe={(clipId, keyframeId) =>
            runCommand(new RemoveKeyframeCommand(clipId, keyframeId))
          }
          onApplyTemplate={(tpl) => {
            setIsPlaying(false);
            runCommand(new ApplyTemplateCommand(tpl));
            setPlayheadSec(0);
          }}
          onApplyAutoReframe={(clipId, keyframes) =>
            runCommand(new ApplyAutoReframeCommand(clipId, keyframes))
          }
          onApplyBeatMarkers={(timesSec, replaceExisting) =>
            runCommand(new ApplyBeatMarkersCommand(timesSec, replaceExisting))
          }
          onSeekTimeline={(sec) => {
            const clamped = Math.max(0, sec);
            setIsPlaying(false);
            setShuttleRate(1);
            audioEngineRef.current?.seek(clamped);
            setPlayheadSec(clamped);
          }}
          onError={(msg) => setToastError(msg)}
        />
      </div>

      <section className="h-80 bg-zinc-900 border-t border-zinc-800 flex flex-col shrink-0">
        <TimelineToolbar
          playheadSec={playheadSec}
          projectDurationSec={projectDurationSec}
          fps={project.settings.fps}
          selectedCount={selectedClipIds.size}
          hasClipboard={clipboard.length > 0}
          snapEnabled={snapEnabled}
          followPlayhead={followPlayhead}
          pxPerSec={pxPerSec}
          shuttleRate={shuttleRate}
          isPlaying={isPlaying}
          markers={project.markers ?? []}
          showMarkerManager={showMarkerManager}
          focusMarkerId={focusMarkerId}
          markInSec={markInSec}
          markOutSec={markOutSec}
          onSplit={handleSplitAtPlayhead}
          onDelete={() => handleDeleteSelected(false)}
          onRippleDelete={() => handleDeleteSelected(true)}
          onCopy={handleCopySelected}
          onPaste={handlePaste}
          onToggleSnap={() => setSnapEnabled((s) => !s)}
          onToggleFollow={() => setFollowPlayhead((f) => !f)}
          onAddMarker={() => runCommand(new AddMarkerCommand(playheadSec))}
          onToggleMarkerManager={() => setShowMarkerManager((v) => !v)}
          onCloseMarkerManager={() => {
            setShowMarkerManager(false);
            setFocusMarkerId(null);
          }}
          onAddCustomMarker={(label, color) =>
            runCommand(new AddMarkerCommand(playheadSec, label, color))
          }
          onUpdateMarker={(id, patch) =>
            runCommand(new UpdateMarkerCommand(id, patch))
          }
          onRemoveMarker={(id) => runCommand(new RemoveMarkerCommand(id))}
          onClearMarkers={() => runCommand(new ClearMarkersCommand())}
          onJumpPrevMarker={() => {
            const sorted = [...(project.markers ?? [])].sort((a, b) => a.time - b.time);
            const prev =
              [...sorted].reverse().find((m) => m.time < playheadSec - 0.05) ??
              sorted[sorted.length - 1];
            if (prev) {
              setIsPlaying(false);
              setShuttleRate(1);
              audioEngineRef.current?.seek(prev.time);
              setPlayheadSec(prev.time);
            }
          }}
          onJumpNextMarker={() => {
            const sorted = [...(project.markers ?? [])].sort((a, b) => a.time - b.time);
            const next = sorted.find((m) => m.time > playheadSec + 0.05) ?? sorted[0];
            if (next) {
              setIsPlaying(false);
              setShuttleRate(1);
              audioEngineRef.current?.seek(next.time);
              setPlayheadSec(next.time);
            }
          }}
          onSeek={(sec) => {
            const clamped = Math.max(0, sec);
            setIsPlaying(false);
            setShuttleRate(1);
            audioEngineRef.current?.seek(clamped);
            setPlayheadSec(clamped);
          }}
          onSetMarkIn={() => setMarkInSec(playheadSec)}
          onSetMarkOut={() => setMarkOutSec(playheadSec)}
          onClearMarks={() => {
            setMarkInSec(null);
            setMarkOutSec(null);
          }}
          onRippleCutRange={() => {
            if (markInSec === null || markOutSec === null) return;
            const rStart = Math.min(markInSec, markOutSec);
            const rEnd = Math.max(markInSec, markOutSec);
            if (rEnd - rStart <= 0.05) return;
            runCommand(new RippleDeleteRangeCommand(rStart, rEnd));
            setSelectedClipIds(new Set());
            setIsPlaying(false);
            setShuttleRate(1);
            audioEngineRef.current?.seek(rStart);
            setPlayheadSec(rStart);
            setMarkInSec(null);
            setMarkOutSec(null);
          }}
          onAddText={handleAddTextClip}
          onOpenVoiceOver={() => setRightTab("audio")}
          onZoomIn={() =>
            setPxPerSec((p) => Math.min(200, Number((p * 1.35).toFixed(2))))
          }
          onZoomOut={() =>
            setPxPerSec((p) => Math.max(0.5, Number((p * 0.72).toFixed(2))))
          }
          onZoomFit={handleZoomFit}
        />

        <TimelineEditor
          project={project}
          playheadSec={playheadSec}
          isPlaying={isPlaying}
          followPlayhead={followPlayhead}
          selectedClipIds={selectedClipIds}
          snapEnabled={snapEnabled}
          pxPerSec={pxPerSec}
          binDrag={binDrag}
          markInSec={markInSec}
          markOutSec={markOutSec}
          onPlayheadChange={(sec) => {
            const clamped = Math.max(0, sec);
            setIsPlaying(false);
            setShuttleRate(1);
            audioEngineRef.current?.seek(clamped);
            setPlayheadSec(clamped);
          }}
          onZoomChange={(next) => setPxPerSec(next)}
          onSelectClips={setSelectedClipIds}
          onMoveClips={(updates, allowOverlap) =>
            runCommand(new MoveClipsCommand(updates, allowOverlap))
          }
          onTrimClip={(clipId, edge, t, allowOverlap) =>
            runCommand(new TrimClipCommand(clipId, edge, t, allowOverlap))
          }
          onDropAsset={(trackId, asset, startSec) => {
            const cmd = new DropAssetClipCommand(trackId, asset, startSec);
            runCommand(cmd);
            if (cmd.createdClipId) {
              setSelectedClipIds(new Set([cmd.createdClipId]));
            }
          }}
          onToggleMute={(trackId) => runCommand(new ToggleTrackMuteCommand(trackId))}
          onToggleLock={(trackId) => runCommand(new ToggleTrackLockCommand(trackId))}
          onRemoveMarker={(id) => runCommand(new RemoveMarkerCommand(id))}
          onUpdateMarker={(id, patch) =>
            runCommand(new UpdateMarkerCommand(id, patch))
          }
          onOpenMarkerEditor={(id) => {
            setFocusMarkerId(id);
            setShowMarkerManager(true);
          }}
        />
      </section>

      {binDrag && (
        <div
          style={{
            left: `${binDrag.clientX + 12}px`,
            top: `${binDrag.clientY + 12}px`,
          }}
          className="fixed z-50 pointer-events-none px-2.5 py-1 rounded bg-blue-600/90 text-white text-xs shadow-lg border border-blue-400"
        >
          {binDrag.asset.name}
        </div>
      )}

      {showRelinkDialog && missingAssetsList.length > 0 && (
        <RelinkDialog
          missingAssets={missingAssetsList}
          onRelinkOne={(asset) => void handleRelinkAsset(asset)}
          onClose={() => setShowRelinkDialog(false)}
        />
      )}

      {recoverySnap && (
        <CrashRecoveryDialog
          snapshot={recoverySnap}
          onRecover={() => void handleRecoverSession()}
          onDiscard={() => void handleDiscardRecovery()}
        />
      )}

      {showExportDialog && (
        <ExportDialog
          project={project}
          encoderInfo={encoderInfo}
          defaultEncoder={appSettings?.preferredEncoder}
          onClose={() => setShowExportDialog(false)}
        />
      )}

      {appSettings && (
        <SettingsModal
          isOpen={showSettings}
          settings={appSettings}
          encoderInfo={encoderInfo}
          onClose={() => setShowSettings(false)}
          onSaveSettings={async (next) => {
            const saved = await saveAppSettings(next);
            setAppSettings(saved);
          }}
          onEncoderRefreshed={(info) => setEncoderInfo(info)}
          onError={(msg) => setToastError(msg)}
        />
      )}

      <FirstRunModal
        isOpen={showFirstRun}
        language={(appSettings?.language as UiLanguage) || "en"}
        encoderInfo={encoderInfo}
        metrics={metrics}
        onContinue={() => {
          setShowFirstRun(false);
          if (appSettings) {
            const updated = { ...appSettings, firstRunCompleted: true };
            setAppSettings(updated);
            void saveAppSettings(updated);
          }
        }}
      />
    </div>
  );
}
