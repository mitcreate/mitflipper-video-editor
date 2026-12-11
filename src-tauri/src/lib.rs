mod ai;
mod export;
mod haar_reframe;
mod media;
mod path_utils;
mod persistence;
mod project;
mod settings;

use ai::{
    delete_ai_model, download_ai_model_blocking, list_ai_models, resolve_model_path,
    run_auto_reframe_blocking, run_beat_detection_blocking, run_whisper_transcribe_blocking,
    AiControl, AiModelSpec, AutoReframeResult, BeatDetectionResult, WhisperTranscribeResult,
};
use export::{run_export_blocking, ExportControl, ExportOutcome, ExportRequest};

use media::{
    detect_encoders, extract_preview_frame_jpeg, generate_thumbnail_file, generate_waveform_peaks,
    prepare_audio_stream_m4a, prepare_transformed_audio_wav, probe_media_file, write_voiceover_wav,
    EncoderProbeInfo, ProxyJob, ProxyQueue, ProxyRuntimeConfig, WaveformData,
};
use settings::{
    append_opt_in_crash_log, build_diagnostics_text, clear_cache_directories,
    compute_cache_stats, load_app_settings, save_app_settings_to_disk, AppSettings, CacheStats,
};
use path_utils::to_fs_path;
use persistence::{
    clear_recovery_snapshot, detect_unclean_recovery, mark_session_active,
    open_project_from_disk, save_project_to_disk, write_autosave_snapshot, AppPaths,
    OpenedProjectPayload, RecoverySnapshot,
};
use project::{validate_project, Asset, ProjectDocument};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::ipc::{InvokeBody, Request};
use tauri::{Manager, RunEvent, State};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMetrics {
    pub total_app_ram_mb: f64,
    pub sys_avail_ram_mb: f64,
    pub total_ram_mb: f64,
    pub total_app_cpu_pct: f64,
}

struct AppState {
    ffmpeg_path: PathBuf,
    ffprobe_path: PathBuf,
    paths: AppPaths,
    http_port: u16,
    media_registry: Arc<Mutex<HashMap<String, PathBuf>>>,
    encoder_info: Mutex<EncoderProbeInfo>,
    active_encoder: Arc<Mutex<String>>,
    app_settings: Arc<Mutex<AppSettings>>,
    cache_root: Arc<Mutex<PathBuf>>,
    proxy_runtime: Arc<Mutex<ProxyRuntimeConfig>>,
    proxy_queue: ProxyQueue,
    export_control: Arc<ExportControl>,
    ai_control: Arc<AiControl>,
    pending_recovery: Mutex<Option<RecoverySnapshot>>,
    initial_project_path: Mutex<Option<String>>,
    sys: Mutex<System>,
}

fn resolve_sidecar(app: &tauri::AppHandle, base_name: &str) -> PathBuf {
    let triple_name = format!("{base_name}-x86_64-pc-windows-msvc.exe");
    let plain_name = format!("{base_name}.exe");

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p1 = dir.join(&plain_name);
            if p1.exists() {
                return p1;
            }
            let p2 = dir.join(&triple_name);
            if p2.exists() {
                return p2;
            }
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        let p1 = res_dir.join("binaries").join(&triple_name);
        if p1.exists() {
            return p1;
        }
        let p2 = res_dir.join(&plain_name);
        if p2.exists() {
            return p2;
        }
    }

    let dev_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(&triple_name);
    if dev_bin.exists() {
        return dev_bin;
    }

    PathBuf::from(plain_name)
}

async fn start_asset_server(
    thumb_dir: Arc<Mutex<PathBuf>>,
    media_registry: Arc<Mutex<HashMap<String, PathBuf>>>,
) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("Failed binding local asset server");
    let port = listener.local_addr().unwrap().port();

    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                continue;
            };
            let thumb_root = thumb_dir.lock().unwrap().clone();
            let media_reg = Arc::clone(&media_registry);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let Ok(n) = socket.read(&mut buf).await else {
                    return;
                };
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let mut lines = req.lines();
                let first_line = lines.next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("GET");
                let raw_path = parts
                    .next()
                    .unwrap_or("")
                    .split('?')
                    .next()
                    .unwrap_or("");

                if method == "OPTIONS" {
                    let _ = socket
                        .write_all(b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\n\r\n")
                        .await;
                    return;
                }

                if let Some(filename) = raw_path.strip_prefix("/thumb/") {
                    if filename.contains("..") || filename.contains('/') || filename.contains('\\') {
                        let _ = socket.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n").await;
                        return;
                    }
                    let target = thumb_root.join(filename);
                    if let Ok(bytes) = tokio::fs::read(&target).await {
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nCache-Control: public, max-age=86400\r\nConnection: close\r\n\r\n",
                            bytes.len()
                        );
                        let _ = socket.write_all(hdr.as_bytes()).await;
                        let _ = socket.write_all(&bytes).await;
                        return;
                    }
                } else if let Some(token) = raw_path.strip_prefix("/media/") {
                    let path_opt = media_reg.lock().unwrap().get(token).cloned();
                    if let Some(path) = path_opt {
                        let mut range_hdr: Option<String> = None;
                        for line in lines {
                            if line.to_ascii_lowercase().starts_with("range:") {
                                range_hdr = Some(line[6..].trim().to_string());
                            }
                        }
                        if let Ok(mut file) = tokio::fs::File::open(&path).await {
                            if let Ok(meta) = file.metadata().await {
                                let total = meta.len();
                                if total > 0 {
                                    let ext = path
                                        .extension()
                                        .map(|e| e.to_string_lossy().to_ascii_lowercase())
                                        .unwrap_or_default();
                                    let ctype = match ext.as_str() {
                                        "webm" => "video/webm",
                                        "mov" => "video/quicktime",
                                        "mkv" => "video/x-matroska",
                                        "mp3" => "audio/mpeg",
                                        "m4a" | "aac" => "audio/mp4",
                                        "wav" => "audio/wav",
                                        "png" => "image/png",
                                        "jpg" | "jpeg" => "image/jpeg",
                                        "webp" => "image/webp",
                                        _ => "video/mp4",
                                    };
                                    let (status, start, end) = if let Some(rh) = range_hdr {
                                        if let Some(spec) = rh.strip_prefix("bytes=") {
                                            let mut b = spec.split('-');
                                            let s = b.next().unwrap_or("").parse::<u64>().unwrap_or(0);
                                            let er = b.next().unwrap_or("");
                                            let e = if er.is_empty() {
                                                total - 1
                                            } else {
                                                er.parse::<u64>().unwrap_or(total - 1).min(total - 1)
                                            };
                                            if s <= e && s < total {
                                                ("HTTP/1.1 206 Partial Content", s, e)
                                            } else {
                                                let _ = socket
                                                    .write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\n\r\n").as_bytes())
                                                    .await;
                                                return;
                                            }
                                        } else {
                                            ("HTTP/1.1 200 OK", 0, total - 1)
                                        }
                                    } else {
                                        ("HTTP/1.1 200 OK", 0, total - 1)
                                    };
                                    let len = end - start + 1;
                                    let mut hdr = format!(
                                        "{status}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nContent-Type: {ctype}\r\nContent-Length: {len}\r\nConnection: close\r\n"
                                    );
                                    if status.contains("206") {
                                        hdr.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
                                    }
                                    hdr.push_str("\r\n");
                                    if socket.write_all(hdr.as_bytes()).await.is_err() {
                                        return;
                                    }
                                    if method == "HEAD" {
                                        return;
                                    }
                                    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                                        return;
                                    }
                                    let mut rem = len;
                                    let mut chunk = vec![0u8; 256 * 1024];
                                    while rem > 0 {
                                        let to_read = (rem as usize).min(chunk.len());
                                        match file.read(&mut chunk[..to_read]).await {
                                            Ok(0) => break,
                                            Ok(rn) => {
                                                if socket.write_all(&chunk[..rn]).await.is_err() {
                                                    break;
                                                }
                                                rem -= rn as u64;
                                            }
                                            Err(_) => break,
                                        }
                                    }
                                    return;
                                }
                            }
                        }
                    }
                }
                let _ = socket
                    .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                    .await;
            });
        }
    });

    port
}

#[tauri::command]
async fn get_startup_info(
    state: State<'_, AppState>,
) -> Result<(EncoderProbeInfo, Option<RecoverySnapshot>, Option<String>), String> {
    let rec = state.pending_recovery.lock().unwrap().take();
    let initial = state.initial_project_path.lock().unwrap().take();
    let enc = state.encoder_info.lock().unwrap().clone();
    Ok((enc, rec, initial))
}

#[tauri::command]
async fn validate_project_model(project: ProjectDocument) -> Result<(), String> {
    validate_project(&project).map_err(|errs| errs.join("; "))
}

#[tauri::command]
async fn save_project(
    state: State<'_, AppState>,
    path: String,
    project_json: String,
) -> Result<String, String> {
    let saved_path = save_project_to_disk(&path, &project_json)?;
    clear_recovery_snapshot(&state.paths, false);
    Ok(saved_path)
}

#[tauri::command]
async fn open_project(path: String) -> Result<OpenedProjectPayload, String> {
    open_project_from_disk(&path)
}

#[tauri::command]
async fn autosave_project(
    state: State<'_, AppState>,
    project_json: String,
    source_path: Option<String>,
) -> Result<String, String> {
    let now = format!(
        "{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    );
    write_autosave_snapshot(&state.paths, &project_json, source_path, now.clone())?;
    Ok(now)
}

#[tauri::command]
async fn discard_recovery(state: State<'_, AppState>) -> Result<(), String> {
    clear_recovery_snapshot(&state.paths, false);
    mark_session_active(&state.paths);
    Ok(())
}

#[tauri::command]
async fn probe_media_batch(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<Asset>, String> {
    let ffprobe = state.ffprobe_path.clone();
    tokio::task::spawn_blocking(move || {
        if paths.len() <= 1 {
            let mut out = Vec::with_capacity(paths.len());
            for p in paths {
                out.push(probe_media_file(&ffprobe, &p)?);
            }
            return Ok(out);
        }
        std::thread::scope(|s| {
            let handles: Vec<_> = paths
                .iter()
                .map(|p| {
                    let fp = &ffprobe;
                    s.spawn(move || probe_media_file(fp, p))
                })
                .collect();
            let mut out = Vec::with_capacity(handles.len());
            for h in handles {
                let item = h.join().map_err(|_| "Probe thread panicked".to_string())??;
                out.push(item);
            }
            Ok(out)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn enqueue_proxy(
    state: State<'_, AppState>,
    asset: Asset,
    target_fps: u32,
) -> Result<(), String> {
    if asset.asset_type != "video" {
        return Ok(());
    }
    state.proxy_queue.enqueue(ProxyJob {
        asset_id: asset.id,
        source_path: asset.path,
        hash: asset.hash,
        duration: asset.duration,
        width: asset.width,
        height: asset.height,
        has_audio: asset.has_audio,
        target_fps,
    });
    Ok(())
}

#[tauri::command]
async fn cancel_proxy(state: State<'_, AppState>, asset_id: String) -> Result<(), String> {
    state.proxy_queue.cancel(&asset_id);
    Ok(())
}

#[tauri::command]
async fn get_thumbnail_url(
    state: State<'_, AppState>,
    path: String,
    hash: String,
    time_sec: f64,
    asset_type: String,
) -> Result<String, String> {
    let thumb_dir = state.cache_root.lock().unwrap().join("thumbs");
    let sem = state.proxy_queue.thumb_semaphore();
    let filename = generate_thumbnail_file(
        &state.ffmpeg_path,
        &thumb_dir,
        &sem,
        &path,
        &hash,
        time_sec,
        &asset_type,
    )
    .await?;
    Ok(format!("http://127.0.0.1:{}/thumb/{filename}", state.http_port))
}

#[tauri::command]
async fn get_waveform_peaks(
    state: State<'_, AppState>,
    path: String,
    hash: String,
    bins_per_sec: Option<u32>,
) -> Result<WaveformData, String> {
    let wf_dir = state.cache_root.lock().unwrap().join("waveforms");
    let sem = state.proxy_queue.waveform_semaphore();
    generate_waveform_peaks(
        &state.ffmpeg_path,
        &wf_dir,
        &sem,
        &path,
        &hash,
        bins_per_sec.unwrap_or(20),
    )
    .await
}

#[tauri::command]
async fn get_media_url(state: State<'_, AppState>, key: String, path: String) -> Result<String, String> {
    let fs_path = to_fs_path(&path);
    if !fs_path.exists() {
        return Err("Media path does not exist".into());
    }
    state.media_registry.lock().unwrap().insert(key.clone(), fs_path);
    Ok(format!("http://127.0.0.1:{}/media/{key}", state.http_port))
}

#[tauri::command]
async fn rust_ffmpeg_preview_frame(
    state: State<'_, AppState>,
    path: String,
    time_sec: f64,
    max_w: u32,
) -> Result<tauri::ipc::Response, String> {
    let sem = state.proxy_queue.preview_semaphore();
    let bytes =
        extract_preview_frame_jpeg(&state.ffmpeg_path, &sem, &path, time_sec, max_w).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn save_voiceover_wav(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> Result<String, String> {
    let sample_rate = request
        .headers()
        .get("x-sample-rate")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(48000);
    let channels = request
        .headers()
        .get("x-channels")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(1);
    let name = request
        .headers()
        .get("x-clip-name")
        .and_then(|v| v.to_str().ok())
        .map(|s| {
            // Decode percent-encoded UTF-8 filename header safely for Hindi names
            let mut bytes = Vec::with_capacity(s.len());
            let raw = s.as_bytes();
            let mut i = 0;
            while i < raw.len() {
                if raw[i] == b'%' && i + 2 < raw.len() {
                    if let Ok(hex) = std::str::from_utf8(&raw[i + 1..i + 3]) {
                        if let Ok(b) = u8::from_str_radix(hex, 16) {
                            bytes.push(b);
                            i += 3;
                            continue;
                        }
                    }
                }
                bytes.push(raw[i]);
                i += 1;
            }
            String::from_utf8_lossy(&bytes).to_string()
        })
        .unwrap_or_else(|| "voiceover".to_string());

    let raw_bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        _ => return Err("Expected raw float32 PCM body for voiceover WAV".into()),
    };

    let vo_dir = state.paths.data_dir.join("voiceovers");
    write_voiceover_wav(&vo_dir, &name, sample_rate, channels, raw_bytes)
}

#[tauri::command]
async fn read_utf8_file(path: String) -> Result<String, String> {
    let fs_path = to_fs_path(&path);
    std::fs::read_to_string(&fs_path).map_err(|e| format!("Failed reading file: {e}"))
}

#[tauri::command]
async fn write_utf8_file(path: String, content: String) -> Result<String, String> {
    let fs_path = to_fs_path(&path);
    if let Some(parent) = fs_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&fs_path, content.as_bytes())
        .map_err(|e| format!("Failed writing file: {e}"))?;
    Ok(fs_path.to_string_lossy().to_string())
}

#[tauri::command]
async fn prepare_export_workdir(state: State<'_, AppState>) -> Result<String, String> {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = state.paths.data_dir.join("export_tmp").join(format!("job_{ts}"));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
async fn save_export_png(request: Request<'_>) -> Result<String, String> {
    let target_raw = request
        .headers()
        .get("x-target-path")
        .and_then(|v| v.to_str().ok())
        .map(|s| {
            let mut bytes = Vec::with_capacity(s.len());
            let raw = s.as_bytes();
            let mut i = 0;
            while i < raw.len() {
                if raw[i] == b'%' && i + 2 < raw.len() {
                    if let Ok(hex) = std::str::from_utf8(&raw[i + 1..i + 3]) {
                        if let Ok(b) = u8::from_str_radix(hex, 16) {
                            bytes.push(b);
                            i += 3;
                            continue;
                        }
                    }
                }
                bytes.push(raw[i]);
                i += 1;
            }
            String::from_utf8_lossy(&bytes).to_string()
        })
        .ok_or_else(|| "Missing x-target-path header".to_string())?;

    let raw_bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        _ => return Err("Expected raw PNG bytes".into()),
    };
    let fs_path = to_fs_path(&target_raw);
    if let Some(parent) = fs_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&fs_path, raw_bytes).map_err(|e| format!("Failed writing overlay PNG: {e}"))?;
    Ok(fs_path.to_string_lossy().to_string())
}

#[tauri::command]
async fn start_export(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mut request: ExportRequest,
) -> Result<ExportOutcome, String> {
    if request.rnnoise_model_path.is_none() {
        if let Some(p) = resolve_model_path(&state.paths.models_dir, "rnnoise-bd") {
            request.rnnoise_model_path = Some(p.to_string_lossy().to_string());
        }
    }
    let ffmpeg = state.ffmpeg_path.clone();
    let encoders = state.encoder_info.lock().unwrap().working_encoders.clone();
    let ctrl = Arc::clone(&state.export_control);
    tokio::task::spawn_blocking(move || {
        run_export_blocking(Some(&app), &ffmpeg, &encoders, &ctrl, &request)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cancel_export(state: State<'_, AppState>) -> Result<(), String> {
    state.export_control.cancel();
    Ok(())
}

#[tauri::command]
async fn prepare_speed_reverse_audio(
    state: State<'_, AppState>,
    path: String,
    hash: String,
    in_sec: f64,
    out_sec: f64,
    speed: f64,
    reversed: bool,
    denoise: Option<bool>,
) -> Result<String, String> {
    let sem = state.proxy_queue.thumb_semaphore();
    let cache_dir = state.cache_root.lock().unwrap().join("proxies").join("audio_fx");
    let rnnoise_model = if denoise.unwrap_or(false) {
        resolve_model_path(&state.paths.models_dir, "rnnoise-bd")
    } else {
        None
    };
    prepare_transformed_audio_wav(
        &state.ffmpeg_path,
        &cache_dir,
        &sem,
        &path,
        &hash,
        in_sec,
        out_sec,
        speed,
        reversed,
        denoise.unwrap_or(false),
        rnnoise_model,
    )
    .await
}

#[tauri::command]
async fn prepare_playable_audio_m4a(
    state: State<'_, AppState>,
    path: String,
    hash: String,
) -> Result<String, String> {
    let sem = state.proxy_queue.audio_cache_semaphore();
    let cache_dir = state.cache_root.lock().unwrap().join("proxies").join("audio_cache");
    prepare_audio_stream_m4a(&state.ffmpeg_path, &cache_dir, &sem, &path, &hash).await
}

#[tauri::command]
async fn list_ai_models_cmd(state: State<'_, AppState>) -> Result<Vec<AiModelSpec>, String> {
    Ok(list_ai_models(&state.paths.models_dir))
}

#[tauri::command]
async fn download_ai_model_cmd(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    model_id: String,
) -> Result<AiModelSpec, String> {
    let models_dir = state.paths.models_dir.clone();
    let ctrl = Arc::clone(&state.ai_control);
    tokio::task::spawn_blocking(move || {
        download_ai_model_blocking(Some(&app), &models_dir, &ctrl, &model_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cancel_ai_download_cmd(state: State<'_, AppState>) -> Result<(), String> {
    state.ai_control.cancel_download();
    Ok(())
}

#[tauri::command]
async fn delete_ai_model_cmd(
    state: State<'_, AppState>,
    model_id: String,
) -> Result<(), String> {
    delete_ai_model(&state.paths.models_dir, &model_id)
}

#[tauri::command]
async fn ai_transcribe_clip(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    source_path: String,
    in_sec: f64,
    out_sec: f64,
    clip_start_sec: f64,
    clip_speed: f64,
    model_id: String,
    language: String,
    use_vad: bool,
) -> Result<WhisperTranscribeResult, String> {
    let ffmpeg = state.ffmpeg_path.clone();
    let models_dir = state.paths.models_dir.clone();
    let ctrl = Arc::clone(&state.ai_control);
    tokio::task::spawn_blocking(move || {
        run_whisper_transcribe_blocking(
            Some(&app),
            &ffmpeg,
            &models_dir,
            &ctrl,
            &source_path,
            in_sec,
            out_sec,
            clip_start_sec,
            clip_speed,
            &model_id,
            &language,
            use_vad,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ai_auto_reframe_clip(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    source_path: String,
    src_w: u32,
    src_h: u32,
    target_w: u32,
    target_h: u32,
    in_sec: f64,
    out_sec: f64,
    clip_speed: f64,
) -> Result<AutoReframeResult, String> {
    let ffmpeg = state.ffmpeg_path.clone();
    let models_dir = state.paths.models_dir.clone();
    let ctrl = Arc::clone(&state.ai_control);
    tokio::task::spawn_blocking(move || {
        run_auto_reframe_blocking(
            Some(&app),
            &ffmpeg,
            &models_dir,
            &ctrl,
            &source_path,
            src_w,
            src_h,
            target_w,
            target_h,
            in_sec,
            out_sec,
            clip_speed,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ai_detect_beats(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    source_path: String,
    in_sec: f64,
    out_sec: f64,
    clip_start_sec: f64,
    clip_speed: f64,
) -> Result<BeatDetectionResult, String> {
    let ffmpeg = state.ffmpeg_path.clone();
    let ctrl = Arc::clone(&state.ai_control);
    tokio::task::spawn_blocking(move || {
        run_beat_detection_blocking(
            Some(&app),
            &ffmpeg,
            &ctrl,
            &source_path,
            in_sec,
            out_sec,
            clip_start_sec,
            clip_speed,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cancel_ai_job_cmd(state: State<'_, AppState>) -> Result<(), String> {
    state.ai_control.cancel_job();
    Ok(())
}

#[tauri::command]
async fn get_app_settings_cmd(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.app_settings.lock().unwrap().clone())
}

#[tauri::command]
async fn save_app_settings_cmd(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    save_app_settings_to_disk(&state.paths, &settings)?;
    {
        let mut s = state.app_settings.lock().unwrap();
        *s = settings.clone();
    }
    let cache_path = PathBuf::from(&settings.cache_dir);
    *state.cache_root.lock().unwrap() = cache_path.clone();
    {
        let mut pr = state.proxy_runtime.lock().unwrap();
        pr.proxy_dir = cache_path.join("proxies");
        pr.quality = settings.proxy_quality.clone();
    }
    let working = state.encoder_info.lock().unwrap().working_encoders.clone();
    let active_enc = if settings.preferred_encoder != "auto"
        && working.contains(&settings.preferred_encoder)
    {
        settings.preferred_encoder.clone()
    } else {
        state.encoder_info.lock().unwrap().active_encoder.clone()
    };
    *state.active_encoder.lock().unwrap() = active_enc;
    Ok(settings)
}

#[tauri::command]
async fn rerun_encoder_check_cmd(state: State<'_, AppState>) -> Result<EncoderProbeInfo, String> {
    let ffmpeg = state.ffmpeg_path.clone();
    let probe_dir = state.cache_root.lock().unwrap().join("proxies");
    let info = tokio::task::spawn_blocking(move || detect_encoders(&ffmpeg, &probe_dir))
        .await
        .map_err(|e| e.to_string())?;
    *state.encoder_info.lock().unwrap() = info.clone();
    let pref = state.app_settings.lock().unwrap().preferred_encoder.clone();
    let active = if pref != "auto" && info.working_encoders.contains(&pref) {
        pref
    } else {
        info.active_encoder.clone()
    };
    *state.active_encoder.lock().unwrap() = active;
    Ok(info)
}

#[tauri::command]
async fn get_cache_stats_cmd(state: State<'_, AppState>) -> Result<CacheStats, String> {
    let root = state.cache_root.lock().unwrap().clone();
    let exp = state.paths.data_dir.join("export_tmp");
    Ok(compute_cache_stats(&root, &exp))
}

#[tauri::command]
async fn clear_app_caches_cmd(state: State<'_, AppState>) -> Result<CacheStats, String> {
    let root = state.cache_root.lock().unwrap().clone();
    let exp = state.paths.data_dir.join("export_tmp");
    clear_cache_directories(&root, &exp)
}

#[tauri::command]
async fn get_diagnostics_report_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let sys_metrics = get_system_metrics(state.clone()).await?;
    let (brand, cores) = {
        let sys = state.sys.lock().unwrap();
        let b = sys
            .cpus()
            .first()
            .map(|c| c.brand().to_string())
            .unwrap_or_else(|| "Unknown CPU".into());
        (b, sys.cpus().len().max(1))
    };
    let settings = state.app_settings.lock().unwrap().clone();
    let enc_info = state.encoder_info.lock().unwrap().clone();
    let installed_models: Vec<String> = list_ai_models(&state.paths.models_dir)
        .into_iter()
        .filter(|m| m.installed)
        .map(|m| m.id)
        .collect();
    Ok(build_diagnostics_text(
        env!("CARGO_PKG_VERSION"),
        &settings,
        &enc_info,
        &brand,
        cores,
        sys_metrics.total_ram_mb,
        sys_metrics.sys_avail_ram_mb,
        sys_metrics.total_app_ram_mb,
        &installed_models,
        &state.paths,
    ))
}

#[tauri::command]
async fn report_opt_in_crash_cmd(state: State<'_, AppState>, message: String) -> Result<(), String> {
    let opted_in = state.app_settings.lock().unwrap().opt_in_crash_reports;
    append_opt_in_crash_log(&state.paths, opted_in, &message);
    Ok(())
}

#[tauri::command]
async fn check_paths_exist(paths: Vec<String>) -> Result<Vec<bool>, String> {
    Ok(paths
        .into_iter()
        .map(|p| path_utils::path_exists_safe(&p))
        .collect())
}

#[tauri::command]
async fn get_system_metrics(state: State<'_, AppState>) -> Result<SystemMetrics, String> {
    let mut sys = state.sys.lock().unwrap();
    sys.refresh_memory();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cpu().with_memory(),
    );

    let root_pid = Pid::from_u32(std::process::id());
    let procs = sys.processes();
    let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
    for (pid, p) in procs {
        if let Some(parent) = p.parent() {
            children.entry(parent).or_default().push(*pid);
        }
    }

    let mut tree = HashSet::new();
    let mut q = VecDeque::new();
    tree.insert(root_pid);
    q.push_back(root_pid);
    while let Some(cur) = q.pop_front() {
        if let Some(kids) = children.get(&cur) {
            for k in kids {
                if tree.insert(*k) {
                    q.push_back(*k);
                }
            }
        }
    }

    let mut total_bytes = 0u64;
    let mut cpu_sum = 0.0f32;
    for pid in &tree {
        if let Some(p) = procs.get(pid) {
            total_bytes += p.memory();
            cpu_sum += p.cpu_usage();
        }
    }

    let logical = sys.cpus().len().max(1) as f64;
    let to_mb = |b: u64| ((b as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0;

    Ok(SystemMetrics {
        total_app_ram_mb: to_mb(total_bytes),
        sys_avail_ram_mb: to_mb(sys.available_memory()),
        total_ram_mb: to_mb(sys.total_memory()),
        total_app_cpu_pct: (((cpu_sum as f64) / logical) * 10.0).round() / 10.0,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let paths = AppPaths::resolve();
            let loaded_settings = load_app_settings(&paths);
            let pending_recovery = detect_unclean_recovery(&paths);
            mark_session_active(&paths);

            let ffmpeg_path = resolve_sidecar(app.handle(), "ffmpeg");
            let ffprobe_path = resolve_sidecar(app.handle(), "ffprobe");
            let encoder_info = detect_encoders(&ffmpeg_path, &paths.proxy_dir);
            let initial_active = if loaded_settings.preferred_encoder != "auto"
                && encoder_info
                    .working_encoders
                    .contains(&loaded_settings.preferred_encoder)
            {
                loaded_settings.preferred_encoder.clone()
            } else {
                encoder_info.active_encoder.clone()
            };
            let active_encoder = Arc::new(Mutex::new(initial_active));
            let cache_root_path = PathBuf::from(&loaded_settings.cache_dir);
            let _ = std::fs::create_dir_all(cache_root_path.join("thumbs"));
            let thumb_root = Arc::new(Mutex::new(cache_root_path.join("thumbs")));
            let cache_root = Arc::new(Mutex::new(cache_root_path.clone()));
            let proxy_runtime = Arc::new(Mutex::new(ProxyRuntimeConfig {
                proxy_dir: cache_root_path.join("proxies"),
                quality: loaded_settings.proxy_quality.clone(),
            }));
            let app_settings = Arc::new(Mutex::new(loaded_settings));

            // Install strictly local opt-in panic hook
            let hook_paths = paths.clone();
            let hook_settings = Arc::clone(&app_settings);
            std::panic::set_hook(Box::new(move |info| {
                let opted = hook_settings.lock().map(|s| s.opt_in_crash_reports).unwrap_or(false);
                append_opt_in_crash_log(&hook_paths, opted, &format!("PANIC: {info}"));
            }));

            let media_registry = Arc::new(Mutex::new(HashMap::new()));
            let http_port = tauri::async_runtime::block_on(start_asset_server(
                thumb_root,
                Arc::clone(&media_registry),
            ));

            let proxy_queue = ProxyQueue::start(
                app.handle().clone(),
                ffmpeg_path.clone(),
                ffprobe_path.clone(),
                Arc::clone(&proxy_runtime),
                Arc::clone(&active_encoder),
            );

            let mut sys = System::new_all();
            sys.refresh_all();

            let initial_project_path = std::env::args()
                .skip(1)
                .find(|a| a.to_ascii_lowercase().ends_with(".vproj"));

            app.manage(AppState {
                ffmpeg_path,
                ffprobe_path,
                paths,
                http_port,
                media_registry,
                encoder_info: Mutex::new(encoder_info),
                active_encoder,
                app_settings,
                cache_root,
                proxy_runtime,
                proxy_queue,
                export_control: Arc::new(ExportControl::default()),
                ai_control: Arc::new(AiControl::default()),
                pending_recovery: Mutex::new(pending_recovery),
                initial_project_path: Mutex::new(initial_project_path),
                sys: Mutex::new(sys),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_startup_info,
            validate_project_model,
            save_project,
            open_project,
            autosave_project,
            discard_recovery,
            probe_media_batch,
            enqueue_proxy,
            cancel_proxy,
            get_thumbnail_url,
            get_waveform_peaks,
            get_media_url,
            rust_ffmpeg_preview_frame,
            save_voiceover_wav,
            read_utf8_file,
            write_utf8_file,
            prepare_export_workdir,
            save_export_png,
            start_export,
            cancel_export,
            prepare_speed_reverse_audio,
            prepare_playable_audio_m4a,
            list_ai_models_cmd,
            download_ai_model_cmd,
            cancel_ai_download_cmd,
            delete_ai_model_cmd,
            ai_transcribe_clip,
            ai_auto_reframe_clip,
            ai_detect_beats,
            cancel_ai_job_cmd,
            get_app_settings_cmd,
            save_app_settings_cmd,
            rerun_encoder_check_cmd,
            get_cache_stats_cmd,
            clear_app_caches_cmd,
            get_diagnostics_report_cmd,
            report_opt_in_crash_cmd,
            check_paths_exist,
            get_system_metrics,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<AppState>();
            state.proxy_queue.shutdown();
            state.export_control.cancel();
            state.ai_control.cancel_download();
            state.ai_control.cancel_job();
            clear_recovery_snapshot(&state.paths, true);
        }
    });
}
