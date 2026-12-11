import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { check as checkUpdater } from "@tauri-apps/plugin-updater";
import { Asset, ProjectDocument } from "../model/project";

export interface EncoderProbeInfo {
  activeEncoder: string;
  workingEncoders: string[];
  isLgplCompliant: boolean;
}

export interface RecoverySnapshot {
  savedAt: string;
  sourcePath: string | null;
  projectJson: unknown;
}

export interface OpenedProjectPayload {
  rawJson: unknown;
  missingAssetIds: string[];
  path: string;
}

export interface ProxyProgressEvent {
  assetId: string;
  status: "queued" | "generating" | "ready" | "cancelled" | "error";
  progressPct: number;
  speed: string;
  proxyPath: string | null;
  duration: number | null;
  error: string | null;
}

export interface WaveformData {
  binsPerSec: number;
  durationSec: number;
  peaks: number[];
}

export interface SystemMetrics {
  totalAppRamMb: number;
  sysAvailRamMb: number;
  totalRamMb: number;
  totalAppCpuPct: number;
}

export async function getStartupInfo(): Promise<{
  encoderInfo: EncoderProbeInfo;
  recovery: RecoverySnapshot | null;
  initialProjectPath: string | null;
}> {
  const [encoderInfo, recovery, initialProjectPath] = await invoke<
    [EncoderProbeInfo, RecoverySnapshot | null, string | null]
  >("get_startup_info");
  return { encoderInfo, recovery, initialProjectPath };
}

export async function validateProjectOnBackend(
  project: ProjectDocument
): Promise<void> {
  await invoke("validate_project_model", { project });
}

export async function saveProjectToFile(
  path: string,
  project: ProjectDocument
): Promise<string> {
  return invoke<string>("save_project", {
    path,
    projectJson: JSON.stringify(project, null, 2),
  });
}

export async function openProjectFromFile(
  path: string
): Promise<OpenedProjectPayload> {
  return invoke<OpenedProjectPayload>("open_project", { path });
}

export async function autosaveSnapshot(
  project: ProjectDocument,
  sourcePath: string | null
): Promise<string> {
  return invoke<string>("autosave_project", {
    projectJson: JSON.stringify(project),
    sourcePath,
  });
}

export async function discardCrashRecovery(): Promise<void> {
  await invoke("discard_recovery");
}

export async function probeMediaBatch(paths: string[]): Promise<Asset[]> {
  return invoke<Asset[]>("probe_media_batch", { paths });
}

export async function enqueueProxyJob(
  asset: Asset,
  targetFps: number
): Promise<void> {
  await invoke("enqueue_proxy", { asset, targetFps });
}

export async function cancelProxyJob(assetId: string): Promise<void> {
  await invoke("cancel_proxy", { assetId });
}

export async function getLazyThumbnailUrl(
  path: string,
  hash: string,
  timeSec: number,
  assetType: Asset["type"]
): Promise<string> {
  return invoke<string>("get_thumbnail_url", {
    path,
    hash,
    timeSec,
    assetType,
  });
}

export async function getWaveformPeaks(
  path: string,
  hash: string,
  binsPerSec = 20
): Promise<WaveformData> {
  return invoke<WaveformData>("get_waveform_peaks", {
    path,
    hash,
    binsPerSec,
  });
}

export async function getMediaPreviewUrl(
  key: string,
  path: string
): Promise<string> {
  return invoke<string>("get_media_url", { key, path });
}

export async function rustFfmpegPreviewFrame(
  path: string,
  timeSec: number,
  maxW = 960
): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("rust_ffmpeg_preview_frame", {
    path,
    timeSec,
    maxW,
  });
}

export async function checkPathsExist(paths: string[]): Promise<boolean[]> {
  return invoke<boolean[]>("check_paths_exist", { paths });
}

export async function getSystemMetrics(): Promise<SystemMetrics> {
  return invoke<SystemMetrics>("get_system_metrics");
}

export function listenProxyProgress(
  handler: (ev: ProxyProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<ProxyProgressEvent>("proxy-progress", (e) => handler(e.payload));
}

export function listenFileDrop(handlers: {
  onHover: (hovering: boolean) => void;
  onDrop: (paths: string[]) => void;
}): Promise<UnlistenFn> {
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "enter" || event.payload.type === "over") {
      handlers.onHover(true);
    } else if (event.payload.type === "leave") {
      handlers.onHover(false);
    } else if (event.payload.type === "drop") {
      handlers.onHover(false);
      handlers.onDrop(event.payload.paths);
    }
  });
}

export async function pickMediaFiles(): Promise<string[]> {
  const selected = await open({
    multiple: true,
    title: "Import Media Files",
    filters: [
      {
        name: "Media Files",
        extensions: [
          "mp4",
          "mov",
          "mkv",
          "avi",
          "webm",
          "m4v",
          "mp3",
          "wav",
          "aac",
          "m4a",
          "flac",
          "ogg",
          "png",
          "jpg",
          "jpeg",
          "webp",
        ],
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickRelinkFile(expectedName: string): Promise<string | null> {
  const selected = await open({
    multiple: false,
    title: `Relink Missing File: ${expectedName}`,
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickOpenProjectFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    title: "Open Video Editor Project",
    filters: [{ name: "Video Project", extensions: ["vproj", "json"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveProjectFile(defaultName: string): Promise<string | null> {
  const selected = await save({
    title: "Save Video Editor Project",
    defaultPath: `${defaultName}.vproj`,
    filters: [{ name: "Video Project", extensions: ["vproj"] }],
  });
  return selected ?? null;
}

export async function pickSrtImportFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    title: "Import SRT Captions",
    filters: [{ name: "SubRip Subtitle", extensions: ["srt"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSrtExportFile(defaultName: string): Promise<string | null> {
  const selected = await save({
    title: "Export SRT Captions",
    defaultPath: `${defaultName}.srt`,
    filters: [{ name: "SubRip Subtitle", extensions: ["srt"] }],
  });
  return selected ?? null;
}

export async function readUtf8TextFile(path: string): Promise<string> {
  return invoke<string>("read_utf8_file", { path });
}

export async function writeUtf8TextFile(
  path: string,
  content: string
): Promise<string> {
  return invoke<string>("write_utf8_file", { path, content });
}

export async function saveVoiceoverWav(
  pcmFloat32: Float32Array,
  sampleRate: number,
  channels: number,
  clipName: string
): Promise<string> {
  const copy = new Uint8Array(
    pcmFloat32.buffer,
    pcmFloat32.byteOffset,
    pcmFloat32.byteLength
  );
  return invoke<string>("save_voiceover_wav", copy.slice(), {
    headers: {
      "x-sample-rate": String(sampleRate),
      "x-channels": String(channels),
      "x-clip-name": encodeURIComponent(clipName),
    },
  });
}

export interface ExportOverlayAsset {
  clipId: string;
  pngPath: string;
}

export interface ExportCaptionSegment {
  start: number;
  end: number;
  pngPath: string | null;
}

export interface ExportRequestPayload {
  project: ProjectDocument;
  width: number;
  height: number;
  fps: number;
  quality: "high" | "standard" | "compact";
  outputPath: string;
  preferredEncoder: string | null;
  tempDir: string;
  textOverlays: ExportOverlayAsset[];
  captionSegments: ExportCaptionSegment[];
  blankPngPath: string | null;
}

export interface ExportProgressEvent {
  status: "preparing" | "encoding" | "fallback" | "completed" | "cancelled" | "error";
  progressPct: number;
  speed: string;
  etaSec: number | null;
  encoder: string;
  message: string | null;
}

export interface ExportOutcome {
  outputPath: string;
  encoderUsed: string;
  fallbackNotes: string[];
  elapsedSec: number;
}

export async function pickExportOutputPath(defaultName: string): Promise<string | null> {
  const selected = await save({
    title: "Export MP4 Video",
    defaultPath: `${defaultName}.mp4`,
    filters: [{ name: "MP4 Video (H.264 + AAC)", extensions: ["mp4"] }],
  });
  return selected ?? null;
}

export async function prepareExportWorkdir(): Promise<string> {
  return invoke<string>("prepare_export_workdir");
}

export async function saveExportPng(
  targetPath: string,
  pngBytes: Uint8Array
): Promise<string> {
  return invoke<string>("save_export_png", pngBytes.slice(), {
    headers: {
      "x-target-path": encodeURIComponent(targetPath),
    },
  });
}

export async function startProjectExport(
  request: ExportRequestPayload
): Promise<ExportOutcome> {
  return invoke<ExportOutcome>("start_export", { request });
}

export async function cancelProjectExport(): Promise<void> {
  await invoke("cancel_export");
}

export function listenExportProgress(
  handler: (ev: ExportProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<ExportProgressEvent>("export-progress", (e) => handler(e.payload));
}

export async function prepareSpeedReverseAudio(
  path: string,
  hash: string,
  inSec: number,
  outSec: number,
  speed: number,
  reversed: boolean,
  denoise = false
): Promise<string> {
  return invoke<string>("prepare_speed_reverse_audio", {
    path,
    hash,
    inSec,
    outSec,
    speed,
    reversed,
    denoise,
  });
}

export async function preparePlayableAudioM4a(
  path: string,
  hash: string
): Promise<string> {
  return invoke<string>("prepare_playable_audio_m4a", { path, hash });
}

export interface AiModelSpec {
  id: string;
  name: string;
  category: "whisper" | "vad" | "denoise" | "face";
  filename: string;
  url: string;
  sizeBytes: number;
  sizeLabel: string;
  description: string;
  recommended8gb: boolean;
  installed: boolean;
  localPath: string | null;
}

export interface AiDownloadProgressEvent {
  modelId: string;
  downloadedBytes: number;
  totalBytes: number;
  pct: number;
  status: "downloading" | "completed" | "cancelled" | "error";
  message: string | null;
}

export interface AiJobProgressEvent {
  job: "captions" | "reframe" | "beats";
  pct: number;
  status: "running" | "completed" | "cancelled" | "error";
  message: string;
}

export interface WhisperSegmentItem {
  startSec: number;
  endSec: number;
  text: string;
}

export interface WhisperTranscribeResult {
  segments: WhisperSegmentItem[];
  detectedLanguage: string;
  elapsedMs: number;
  audioDurationSec: number;
  realtimeFactor: number;
  vadMode: string;
  modelId: string;
  skippedPureSilence: boolean;
}

export interface AutoReframePoint {
  timeSec: number;
  x: number;
  scaleX: number;
  scaleY: number;
  confidence: number;
  hadFace: boolean;
}

export interface AutoReframeResult {
  points: AutoReframePoint[];
  method: string;
  framesAnalyzed: number;
  facesDetected: number;
  elapsedMs: number;
}

export interface BeatDetectionResult {
  beatTimesSec: number[];
  estimatedBpm: number;
  audioDurationSec: number;
  elapsedMs: number;
}

export async function listAiModels(): Promise<AiModelSpec[]> {
  return invoke<AiModelSpec[]>("list_ai_models_cmd");
}

export async function downloadAiModel(modelId: string): Promise<AiModelSpec> {
  return invoke<AiModelSpec>("download_ai_model_cmd", { modelId });
}

export async function cancelAiDownload(): Promise<void> {
  await invoke("cancel_ai_download_cmd");
}

export async function deleteAiModel(modelId: string): Promise<void> {
  await invoke("delete_ai_model_cmd", { modelId });
}

export async function aiTranscribeClip(params: {
  sourcePath: string;
  inSec: number;
  outSec: number;
  clipStartSec: number;
  clipSpeed: number;
  modelId: string;
  language: "hi" | "en" | "auto";
  useVad: boolean;
}): Promise<WhisperTranscribeResult> {
  return invoke<WhisperTranscribeResult>("ai_transcribe_clip", params);
}

export async function aiAutoReframeClip(params: {
  sourcePath: string;
  srcW: number;
  srcH: number;
  targetW: number;
  targetH: number;
  inSec: number;
  outSec: number;
  clipSpeed: number;
}): Promise<AutoReframeResult> {
  return invoke<AutoReframeResult>("ai_auto_reframe_clip", params);
}

export async function aiDetectBeats(params: {
  sourcePath: string;
  inSec: number;
  outSec: number;
  clipStartSec: number;
  clipSpeed: number;
}): Promise<BeatDetectionResult> {
  return invoke<BeatDetectionResult>("ai_detect_beats", params);
}

export async function cancelAiJob(): Promise<void> {
  await invoke("cancel_ai_job_cmd");
}

export function listenAiDownloadProgress(
  handler: (ev: AiDownloadProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<AiDownloadProgressEvent>("ai-download-progress", (e) => handler(e.payload));
}

export function listenAiJobProgress(
  handler: (ev: AiJobProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<AiJobProgressEvent>("ai-job-progress", (e) => handler(e.payload));
}

export interface AppSettings {
  cacheDir: string;
  proxyQuality: string;
  autoProxyMode: string;
  preferredEncoder: string;
  language: string;
  optInCrashReports: boolean;
  firstRunCompleted: boolean;
}

export interface CacheStats {
  cacheDir: string;
  totalBytes: number;
  totalMb: number;
}

export async function getAppSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_app_settings_cmd");
}

export async function saveAppSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("save_app_settings_cmd", { settings });
}

export async function rerunEncoderCheck(): Promise<EncoderProbeInfo> {
  return invoke<EncoderProbeInfo>("rerun_encoder_check_cmd");
}

export async function getCacheStats(): Promise<CacheStats> {
  return invoke<CacheStats>("get_cache_stats_cmd");
}

export async function clearAppCaches(): Promise<CacheStats> {
  return invoke<CacheStats>("clear_app_caches_cmd");
}

export async function getDiagnosticsReport(): Promise<string> {
  return invoke<string>("get_diagnostics_report_cmd");
}

export async function reportOptInCrash(message: string): Promise<void> {
  await invoke("report_opt_in_crash_cmd", { message });
}

export async function pickCacheFolder(defaultPath?: string): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    defaultPath,
    title: "Select Cache & Proxy Folder",
  });
  return typeof selected === "string" ? selected : null;
}

export async function checkSignedAppUpdate(): Promise<string> {
  try {
    const update = await checkUpdater();
    if (!update) {
      return "Up to date (no newer signed release published).";
    }
    return `Signed update v${update.version} available (${update.date ?? "latest"}). Ready to download & verify signature.`;
  } catch (e) {
    const msg = String(e);
    return `Signed updater checked configured endpoint (${msg.slice(0, 90)})`;
  }
}
