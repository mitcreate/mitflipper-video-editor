use crate::haar_reframe::{
    compute_fill_scale_and_pan_x, estimate_saliency_center_x, HaarCascade, ReframePoint,
};
use crate::path_utils::{to_ffmpeg_arg, to_fs_path};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;

fn new_low_prio_cmd(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    cmd
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelSpec {
    pub id: String,
    pub name: String,
    pub category: String, // "whisper" | "vad" | "denoise" | "face"
    pub filename: String,
    pub url: String,
    pub size_bytes: u64,
    pub size_label: String,
    pub description: String,
    pub recommended_8gb: bool,
    pub installed: bool,
    pub local_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDownloadProgressEvent {
    pub model_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub pct: f64,
    pub status: String, // "downloading" | "completed" | "cancelled" | "error"
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiJobProgressEvent {
    pub job: String, // "captions" | "reframe" | "beats"
    pub pct: f64,
    pub status: String, // "running" | "completed" | "cancelled" | "error"
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperSegmentItem {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperTranscribeResult {
    pub segments: Vec<WhisperSegmentItem>,
    pub detected_language: String,
    pub elapsed_ms: u64,
    pub audio_duration_sec: f64,
    pub realtime_factor: f64,
    pub vad_mode: String,
    pub model_id: String,
    pub skipped_pure_silence: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoReframeResult {
    pub points: Vec<ReframePoint>,
    pub method: String, // "haar-face" | "saliency-fallback"
    pub frames_analyzed: usize,
    pub faces_detected: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatDetectionResult {
    pub beat_times_sec: Vec<f64>,
    pub estimated_bpm: f64,
    pub audio_duration_sec: f64,
    pub elapsed_ms: u64,
}

pub struct AiControl {
    dl_cancelled: Arc<AtomicBool>,
    dl_child: Mutex<Option<Arc<Mutex<Option<Child>>>>>,
    job_cancelled: Arc<AtomicBool>,
    job_child: Mutex<Option<Arc<Mutex<Option<Child>>>>>,
}

impl Default for AiControl {
    fn default() -> Self {
        Self {
            dl_cancelled: Arc::new(AtomicBool::new(false)),
            dl_child: Mutex::new(None),
            job_cancelled: Arc::new(AtomicBool::new(false)),
            job_child: Mutex::new(None),
        }
    }
}

impl AiControl {
    pub fn cancel_download(&self) {
        self.dl_cancelled.store(true, Ordering::SeqCst);
        if let Some(ch_arc) = self.dl_child.lock().unwrap().as_ref() {
            if let Some(mut ch) = ch_arc.lock().unwrap().take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }

    pub fn cancel_job(&self) {
        self.job_cancelled.store(true, Ordering::SeqCst);
        if let Some(ch_arc) = self.job_child.lock().unwrap().as_ref() {
            if let Some(mut ch) = ch_arc.lock().unwrap().take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }
}

struct ModelCatalogEntry {
    id: &'static str,
    name: &'static str,
    category: &'static str,
    filename: &'static str,
    url: &'static str,
    size_bytes: u64,
    size_label: &'static str,
    description: &'static str,
    recommended_8gb: bool,
}

const AI_MODEL_CATALOG: &[ModelCatalogEntry] = &[
    ModelCatalogEntry {
        id: "whisper-tiny-q5",
        name: "Whisper Tiny (Q5_1)",
        category: "whisper",
        filename: "ggml-tiny-q5_1.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin",
        size_bytes: 32_152_673,
        size_label: "30.7 MB",
        description: "Fastest English & rough Hindi speech captions (~180 MB RAM)",
        recommended_8gb: false,
    },
    ModelCatalogEntry {
        id: "whisper-base-q5",
        name: "Whisper Base (Q5_1)",
        category: "whisper",
        filename: "ggml-base-q5_1.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin",
        size_bytes: 59_707_625,
        size_label: "56.9 MB",
        description: "Balanced speed & accuracy on 8 GB RAM (~240 MB RAM)",
        recommended_8gb: true,
    },
    ModelCatalogEntry {
        id: "whisper-tiny",
        name: "Whisper Tiny (FP16)",
        category: "whisper",
        filename: "ggml-tiny.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
        size_bytes: 77_691_713,
        size_label: "74.1 MB",
        description: "Unquantized Tiny multilingual model (~220 MB RAM)",
        recommended_8gb: false,
    },
    ModelCatalogEntry {
        id: "whisper-small-q5",
        name: "Whisper Small (Q5_1)",
        category: "whisper",
        filename: "ggml-small-q5_1.bin",
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        size_bytes: 190_085_487,
        size_label: "181.3 MB",
        description: "Best offline Hindi Devanagari & Hinglish accuracy (~390 MB RAM)",
        recommended_8gb: true,
    },
    ModelCatalogEntry {
        id: "silero-vad",
        name: "Silero VAD (Voice Activity)",
        category: "vad",
        filename: "ggml-silero-v5.1.2.bin",
        url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin",
        size_bytes: 885_098,
        size_label: "0.8 MB",
        description: "Neural speech detector to skip silent gaps before transcription",
        recommended_8gb: true,
    },
    ModelCatalogEntry {
        id: "rnnoise-bd",
        name: "RNNoise Voice Denoiser",
        category: "denoise",
        filename: "bd.rnnn",
        url: "https://raw.githubusercontent.com/GregorR/rnnoise-models/master/beguiling-drafter-2018-08-30/bd.rnnn",
        size_bytes: 299_693,
        size_label: "0.3 MB",
        description: "Lightweight neural voice denoiser for fan/mic hum removal via FFmpeg arnndn",
        recommended_8gb: true,
    },
    ModelCatalogEntry {
        id: "haar-face-alt2",
        name: "Face Cascade (Auto Reframe)",
        category: "face",
        filename: "haarcascade_frontalface_alt2.xml",
        url: "https://raw.githubusercontent.com/opencv/opencv/4.x/data/haarcascades/haarcascade_frontalface_alt2.xml",
        size_bytes: 540_616,
        size_label: "0.5 MB",
        description: "Lightweight Viola-Jones frontal face detector for 16:9 to 9:16 panning",
        recommended_8gb: true,
    },
];

pub fn list_ai_models(models_dir: &Path) -> Vec<AiModelSpec> {
    AI_MODEL_CATALOG
        .iter()
        .map(|m| {
            let p = models_dir.join(m.filename);
            let installed = p.exists()
                && std::fs::metadata(&p)
                    .map(|md| md.len() > (m.size_bytes / 2).max(1024))
                    .unwrap_or(false);
            AiModelSpec {
                id: m.id.to_string(),
                name: m.name.to_string(),
                category: m.category.to_string(),
                filename: m.filename.to_string(),
                url: m.url.to_string(),
                size_bytes: m.size_bytes,
                size_label: m.size_label.to_string(),
                description: m.description.to_string(),
                recommended_8gb: m.recommended_8gb,
                installed,
                local_path: if installed {
                    Some(p.to_string_lossy().to_string())
                } else {
                    None
                },
            }
        })
        .collect()
}

pub fn resolve_model_path(models_dir: &Path, model_id: &str) -> Option<PathBuf> {
    let spec = AI_MODEL_CATALOG.iter().find(|m| m.id == model_id)?;
    let p = models_dir.join(spec.filename);
    if p.exists()
        && std::fs::metadata(&p)
            .map(|md| md.len() > (spec.size_bytes / 2).max(1024))
            .unwrap_or(false)
    {
        Some(p)
    } else {
        None
    }
}

pub fn delete_ai_model(models_dir: &Path, model_id: &str) -> Result<(), String> {
    let spec = AI_MODEL_CATALOG
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("Unknown model id: {model_id}"))?;
    let p = models_dir.join(spec.filename);
    if p.exists() {
        std::fs::remove_file(&p).map_err(|e| format!("Failed deleting model: {e}"))?;
    }
    let part = models_dir.join(format!("{}.part", spec.filename));
    if part.exists() {
        let _ = std::fs::remove_file(&part);
    }
    Ok(())
}

pub fn download_ai_model_blocking(
    app: Option<&AppHandle>,
    models_dir: &Path,
    ctrl: &AiControl,
    model_id: &str,
) -> Result<AiModelSpec, String> {
    let spec = AI_MODEL_CATALOG
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("Unknown AI model: {model_id}"))?;

    std::fs::create_dir_all(models_dir).map_err(|e| format!("Failed creating models dir: {e}"))?;
    ctrl.dl_cancelled.store(false, Ordering::SeqCst);

    let target = models_dir.join(spec.filename);
    let part = models_dir.join(format!("{}.part", spec.filename));
    if part.exists() {
        let _ = std::fs::remove_file(&part);
    }

    let curl_exe = PathBuf::from("curl.exe");
    let mut child = new_low_prio_cmd(&curl_exe)
        .args(["-fL", "--retry", "2", "-sS", "-o"])
        .arg(&part)
        .arg(spec.url)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed launching curl.exe for download: {e}"))?;

    let stderr = child.stderr.take();
    let err_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut er) = stderr {
            let _ = er.read_to_string(&mut s);
        }
        s
    });

    let child_arc = Arc::new(Mutex::new(Some(child)));
    *ctrl.dl_child.lock().unwrap() = Some(Arc::clone(&child_arc));

    loop {
        if ctrl.dl_cancelled.load(Ordering::SeqCst) {
            if let Some(mut ch) = child_arc.lock().unwrap().take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
            let _ = std::fs::remove_file(&part);
            *ctrl.dl_child.lock().unwrap() = None;
            if let Some(a) = app {
                let _ = a.emit(
                    "ai-download-progress",
                    AiDownloadProgressEvent {
                        model_id: spec.id.to_string(),
                        downloaded_bytes: 0,
                        total_bytes: spec.size_bytes,
                        pct: 0.0,
                        status: "cancelled".into(),
                        message: Some("Download cancelled".into()),
                    },
                );
            }
            return Err("Download cancelled by user.".into());
        }

        let cur_bytes = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        let pct = ((cur_bytes as f64 / spec.size_bytes.max(1) as f64) * 100.0).clamp(0.0, 99.8);
        if let Some(a) = app {
            let _ = a.emit(
                "ai-download-progress",
                AiDownloadProgressEvent {
                    model_id: spec.id.to_string(),
                    downloaded_bytes: cur_bytes,
                    total_bytes: spec.size_bytes,
                    pct,
                    status: "downloading".into(),
                    message: None,
                },
            );
        }

        let finished_status = {
            let mut guard = child_arc.lock().unwrap();
            match guard.as_mut() {
                Some(ch) => ch.try_wait().map_err(|e| e.to_string())?,
                None => break,
            }
        };

        if let Some(st) = finished_status {
            *child_arc.lock().unwrap() = None;
            *ctrl.dl_child.lock().unwrap() = None;
            let err_txt = err_handle.join().unwrap_or_default();
            if !st.success() {
                let _ = std::fs::remove_file(&part);
                let msg = format!("Model download failed ({}): {}", spec.name, err_txt.trim());
                if let Some(a) = app {
                    let _ = a.emit(
                        "ai-download-progress",
                        AiDownloadProgressEvent {
                            model_id: spec.id.to_string(),
                            downloaded_bytes: 0,
                            total_bytes: spec.size_bytes,
                            pct: 0.0,
                            status: "error".into(),
                            message: Some(msg.clone()),
                        },
                    );
                }
                return Err(msg);
            }
            break;
        }
        std::thread::sleep(Duration::from_millis(180));
    }

    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&part, &target).map_err(|e| format!("Failed saving model file: {e}"))?;
    let final_bytes = std::fs::metadata(&target)
        .map(|m| m.len())
        .unwrap_or(spec.size_bytes);

    if let Some(a) = app {
        let _ = a.emit(
            "ai-download-progress",
            AiDownloadProgressEvent {
                model_id: spec.id.to_string(),
                downloaded_bytes: final_bytes,
                total_bytes: final_bytes,
                pct: 100.0,
                status: "completed".into(),
                message: Some(format!("{} ready offline", spec.name)),
            },
        );
    }

    list_ai_models(models_dir)
        .into_iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| "Model missing after download".to_string())
}

pub fn resolve_whisper_cli(app: Option<&AppHandle>) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let cand = dir.join("whisper").join("whisper-cli.exe");
            if cand.exists() {
                return cand;
            }
        }
    }
    if let Some(a) = app {
        if let Ok(res_dir) = a.path().resource_dir() {
            let cand = res_dir.join("whisper").join("whisper-cli.exe");
            if cand.exists() {
                return cand;
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("whisper")
        .join("whisper-cli.exe");
    if dev.exists() {
        return dev;
    }
    PathBuf::from("whisper-cli.exe")
}

fn check_pure_silence_with_ffmpeg(ffmpeg: &Path, wav_path: &Path) -> bool {
    let Ok(out) = new_low_prio_cmd(ffmpeg)
        .args([
            "-hide_banner",
            "-i",
        ])
        .arg(wav_path)
        .args(["-af", "silencedetect=noise=-38dB:d=0.65", "-f", "null", "-"])
        .output()
    else {
        return false;
    };
    let stderr = String::from_utf8_lossy(&out.stderr);
    // Check if there is at least one audible non-silent window
    let mut silence_start = false;
    let mut silence_dur = 0.0f64;
    let mut total_dur = 0.0f64;
    for line in stderr.lines() {
        if line.contains("silence_start:") {
            silence_start = true;
        }
        if let Some(pos) = line.find("silence_duration:") {
            if let Ok(d) = line[pos + "silence_duration:".len()..].trim().parse::<f64>() {
                silence_dur += d;
            }
        }
        if let Some(pos) = line.find("time=") {
            let chunk = line[pos + 5..].split_whitespace().next().unwrap_or("");
            let parts: Vec<&str> = chunk.split(':').collect();
            if parts.len() == 3 {
                if let (Ok(h), Ok(m), Ok(s)) = (
                    parts[0].parse::<f64>(),
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                ) {
                    total_dur = h * 3600.0 + m * 60.0 + s;
                }
            }
        }
    }
    silence_start && total_dur > 0.7 && silence_dur >= total_dur * 0.96
}

#[derive(Debug, Deserialize)]
struct WhisperJsonRoot {
    result: Option<WhisperJsonMeta>,
    transcription: Option<Vec<WhisperJsonEntry>>,
}

#[derive(Debug, Deserialize)]
struct WhisperJsonMeta {
    language: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WhisperJsonEntry {
    offsets: Option<WhisperJsonOffsets>,
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WhisperJsonOffsets {
    from: Option<i64>,
    to: Option<i64>,
}

pub fn run_whisper_transcribe_blocking(
    app: Option<&AppHandle>,
    ffmpeg: &Path,
    models_dir: &Path,
    ctrl: &AiControl,
    source_path: &str,
    in_sec: f64,
    out_sec: f64,
    clip_start_sec: f64,
    clip_speed: f64,
    model_id: &str,
    language: &str, // "hi" | "en" | "auto"
    use_vad: bool,
) -> Result<WhisperTranscribeResult, String> {
    let model_path = resolve_model_path(models_dir, model_id)
        .ok_or_else(|| format!("Whisper model `{model_id}` is not downloaded yet."))?;
    let whisper_cli = resolve_whisper_cli(app);
    if !whisper_cli.exists() {
        return Err(format!(
            "whisper-cli.exe not found at {}",
            whisper_cli.display()
        ));
    }

    ctrl.job_cancelled.store(false, Ordering::SeqCst);
    let started = Instant::now();
    let emit = |pct: f64, status: &str, message: &str| {
        if let Some(a) = app {
            let _ = a.emit(
                "ai-job-progress",
                AiJobProgressEvent {
                    job: "captions".into(),
                    pct,
                    status: status.into(),
                    message: message.into(),
                },
            );
        }
    };

    emit(10.0, "running", "Extracting 16 kHz speech audio...");

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!("ve_whisper_{}_{}", std::process::id(), ts));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let wav_path = tmp_dir.join("audio_16k.wav");
    let out_prefix = tmp_dir.join("transcript");
    let json_out_path = tmp_dir.join("transcript.json");

    let src_fs = to_fs_path(source_path);
    let span = (out_sec - in_sec).max(0.2);

    let wav_res = new_low_prio_cmd(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{:.4}", in_sec.max(0.0)),
            "-t",
            &format!("{span:.4}"),
            "-i",
            &to_ffmpeg_arg(&src_fs),
            "-vn",
            "-af",
            "aresample=16000,pan=mono|c0=0.5*c0+0.5*c1",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&wav_path)
        .output()
        .map_err(|e| format!("Failed extracting speech audio: {e}"))?;

    if !wav_res.status.success() || !wav_path.exists() {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err(format!(
            "FFmpeg audio extraction failed: {}",
            String::from_utf8_lossy(&wav_res.stderr)
        ));
    }

    if ctrl.job_cancelled.load(Ordering::SeqCst) {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        emit(0.0, "cancelled", "Transcription cancelled");
        return Err("Cancelled".into());
    }

    // VAD check: use Silero VAD if downloaded, else quick FFmpeg silencedetect check
    let silero_path = if use_vad {
        resolve_model_path(models_dir, "silero-vad")
    } else {
        None
    };

    let vad_mode = if use_vad && silero_path.is_some() {
        "silero-vad"
    } else if use_vad {
        "ffmpeg-silencedetect"
    } else {
        "off"
    };

    if use_vad && silero_path.is_none() && check_pure_silence_with_ffmpeg(ffmpeg, &wav_path) {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        emit(100.0, "completed", "Audio is silent — skipped Whisper inference.");
        return Ok(WhisperTranscribeResult {
            segments: Vec::new(),
            detected_language: language.to_string(),
            elapsed_ms: started.elapsed().as_millis() as u64,
            audio_duration_sec: span,
            realtime_factor: 0.0,
            vad_mode: vad_mode.into(),
            model_id: model_id.into(),
            skipped_pure_silence: true,
        });
    }

    emit(
        35.0,
        "running",
        &format!("Running Whisper ({model_id}, 2 threads, below-normal priority)..."),
    );

    let mut cmd = new_low_prio_cmd(&whisper_cli);
    cmd.args(["-m"])
        .arg(&model_path)
        .args(["-f"])
        .arg(&wav_path)
        .args(["-l", language, "-t", "2", "-p", "1", "-oj", "-of"])
        .arg(&out_prefix);

    if let Some(ref sp) = silero_path {
        cmd.args(["--vad", "-vm"]).arg(sp);
    }
    if let Some(dir) = whisper_cli.parent() {
        cmd.current_dir(dir);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed launching whisper-cli.exe: {e}"))?;
    let stderr = child.stderr.take();
    let err_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut er) = stderr {
            let _ = er.read_to_string(&mut s);
        }
        s
    });

    let ch_arc = Arc::new(Mutex::new(Some(child)));
    *ctrl.job_child.lock().unwrap() = Some(Arc::clone(&ch_arc));

    let status = loop {
        if ctrl.job_cancelled.load(Ordering::SeqCst) {
            if let Some(mut ch) = ch_arc.lock().unwrap().take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
            *ctrl.job_child.lock().unwrap() = None;
            let _ = std::fs::remove_dir_all(&tmp_dir);
            emit(0.0, "cancelled", "Transcription cancelled");
            return Err("Cancelled".into());
        }
        let waited = {
            let mut g = ch_arc.lock().unwrap();
            match g.as_mut() {
                Some(ch) => ch.try_wait().map_err(|e| e.to_string())?,
                None => break None,
            }
        };
        if let Some(st) = waited {
            *ch_arc.lock().unwrap() = None;
            *ctrl.job_child.lock().unwrap() = None;
            break Some(st);
        }
        std::thread::sleep(Duration::from_millis(200));
    };

    let err_txt = err_handle.join().unwrap_or_default();
    let ok = status.map(|s| s.success()).unwrap_or(false);
    if !ok || !json_out_path.exists() {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err(format!(
            "whisper-cli failed: {}",
            err_txt.chars().take(400).collect::<String>()
        ));
    }

    let raw_json = std::fs::read_to_string(&json_out_path)
        .map_err(|e| format!("Failed reading Whisper JSON: {e}"))?;
    let _ = std::fs::remove_dir_all(&tmp_dir);

    let parsed: WhisperJsonRoot = serde_json::from_str(&raw_json)
        .map_err(|e| format!("Invalid Whisper JSON output: {e}"))?;

    let speed = clip_speed.max(0.05);
    let mut segments = Vec::new();
    for item in parsed.transcription.unwrap_or_default() {
        let text = item.text.unwrap_or_default().trim().to_string();
        if text.is_empty()
            || text.eq_ignore_ascii_case("[BLANK_AUDIO]")
            || text.eq_ignore_ascii_case("[SILENCE]")
            || (text.starts_with('(') && text.ends_with(')'))
        {
            continue;
        }
        let from_ms = item.offsets.as_ref().and_then(|o| o.from).unwrap_or(0).max(0) as f64;
        let to_ms = item.offsets.as_ref().and_then(|o| o.to).unwrap_or(0).max(0) as f64;
        let rel_start = (from_ms / 1000.0) / speed;
        let rel_end = ((to_ms / 1000.0) / speed).max(rel_start + 0.35);
        segments.push(WhisperSegmentItem {
            start_sec: ((clip_start_sec + rel_start) * 100.0).round() / 100.0,
            end_sec: ((clip_start_sec + rel_end) * 100.0).round() / 100.0,
            text,
        });
    }

    let elapsed_ms = started.elapsed().as_millis() as u64;
    let rt_factor = if elapsed_ms > 0 {
        (span / (elapsed_ms as f64 / 1000.0) * 100.0).round() / 100.0
    } else {
        0.0
    };
    let detected = parsed
        .result
        .and_then(|r| r.language)
        .unwrap_or_else(|| language.to_string());

    emit(
        100.0,
        "completed",
        &format!("Generated {} caption lines ({rt_factor}x RT)", segments.len()),
    );

    Ok(WhisperTranscribeResult {
        segments,
        detected_language: detected,
        elapsed_ms,
        audio_duration_sec: span,
        realtime_factor: rt_factor,
        vad_mode: vad_mode.into(),
        model_id: model_id.into(),
        skipped_pure_silence: false,
    })
}

pub fn run_auto_reframe_blocking(
    app: Option<&AppHandle>,
    ffmpeg: &Path,
    models_dir: &Path,
    ctrl: &AiControl,
    source_path: &str,
    src_w: u32,
    src_h: u32,
    target_w: u32,
    target_h: u32,
    in_sec: f64,
    out_sec: f64,
    clip_speed: f64,
) -> Result<AutoReframeResult, String> {
    ctrl.job_cancelled.store(false, Ordering::SeqCst);
    let started = Instant::now();
    let span = (out_sec - in_sec).max(0.2);
    let sample_fps = if span > 90.0 { 1.0 } else { 2.0 };
    let sample_w = 320usize;
    let sample_h = 180usize;
    let frame_bytes = sample_w * sample_h;

    let cascade = resolve_model_path(models_dir, "haar-face-alt2")
        .and_then(|p| HaarCascade::from_xml_file(&p).ok());
    let method = if cascade.is_some() {
        "haar-face"
    } else {
        "saliency-fallback"
    };

    if let Some(a) = app {
        let _ = a.emit(
            "ai-job-progress",
            AiJobProgressEvent {
                job: "reframe".into(),
                pct: 15.0,
                status: "running".into(),
                message: format!("Scanning frames ({method})..."),
            },
        );
    }

    let src_fs = to_fs_path(source_path);
    let mut cmd = new_low_prio_cmd(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        &format!("{:.4}", in_sec.max(0.0)),
        "-t",
        &format!("{span:.4}"),
        "-i",
        &to_ffmpeg_arg(&src_fs),
        "-an",
        "-vf",
        &format!("fps={sample_fps},scale={sample_w}:{sample_h}"),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "pipe:1",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("ffmpeg reframe spawn: {e}"))?;
    let stdout = child.stdout.take().ok_or("missing stdout")?;
    let mut reader = std::io::BufReader::new(stdout);
    let mut frame_buf = vec![0u8; frame_bytes];
    let mut prev_frame: Option<Vec<u8>> = None;
    let mut raw_centers: Vec<(f64, f64, bool)> = Vec::new(); // (local_tl_sec, norm_x, had_face)
    let speed = clip_speed.max(0.05);

    let mut idx = 0usize;
    while reader.read_exact(&mut frame_buf).is_ok() {
        if ctrl.job_cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Cancelled".into());
        }
        let local_tl = ((idx as f64) / sample_fps) / speed;
        let det = cascade
            .as_ref()
            .and_then(|c| c.detect_best_face_center_x(&frame_buf, sample_w, sample_h));
        let (cx, had_face) = if let Some((fx, _)) = det {
            (fx, true)
        } else {
            let sal = estimate_saliency_center_x(&frame_buf, prev_frame.as_deref(), sample_w, sample_h);
            // Keep previous locked face center if no face but only gentle shift
            let blended = raw_centers
                .last()
                .map(|last| last.1 * 0.75 + sal * 0.25)
                .unwrap_or(sal);
            (blended, false)
        };
        raw_centers.push((local_tl, cx, had_face));
        prev_frame = Some(frame_buf.clone());
        idx += 1;
    }
    let _ = child.wait();

    if raw_centers.is_empty() {
        let (fill_scale, x0) = compute_fill_scale_and_pan_x(src_w, src_h, target_w, target_h, 0.5);
        return Ok(AutoReframeResult {
            points: vec![ReframePoint {
                time_sec: 0.0,
                x: x0,
                scale_x: fill_scale,
                scale_y: fill_scale,
                confidence: 0.5,
                had_face: false,
            }],
            method: method.into(),
            frames_analyzed: 0,
            faces_detected: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
        });
    }

    let faces_detected = raw_centers.iter().filter(|x| x.2).count();
    let mut ema_x = raw_centers[0].1;
    let mut smoothed: Vec<(f64, f64, bool)> = Vec::with_capacity(raw_centers.len());
    for (t, cx, had_face) in &raw_centers {
        let alpha = if *had_face { 0.4 } else { 0.18 };
        ema_x = ema_x * (1.0 - alpha) + (*cx) * alpha;
        smoothed.push((*t, ema_x, *had_face));
    }

    // Reduce into crisp keyframes when pan x changes >= 14px (plus first/last)
    let mut points = Vec::new();
    let mut last_kept_x: Option<f64> = None;
    for (i, &(t, cx, had_face)) in smoothed.iter().enumerate() {
        let (fill_scale, pan_x) = compute_fill_scale_and_pan_x(src_w, src_h, target_w, target_h, cx);
        let is_edge = i == 0 || i + 1 == smoothed.len();
        let moved_enough = last_kept_x
            .map(|px| (pan_x - px).abs() >= 14.0)
            .unwrap_or(true);
        if is_edge || moved_enough {
            points.push(ReframePoint {
                time_sec: (t * 100.0).round() / 100.0,
                x: pan_x,
                scale_x: fill_scale,
                scale_y: fill_scale,
                confidence: if had_face { 0.9 } else { 0.45 },
                had_face,
            });
            last_kept_x = Some(pan_x);
        }
    }

    if let Some(a) = app {
        let _ = a.emit(
            "ai-job-progress",
            AiJobProgressEvent {
                job: "reframe".into(),
                pct: 100.0,
                status: "completed".into(),
                message: format!(
                    "Generated {} reframe keyframes ({} face hits)",
                    points.len(),
                    faces_detected
                ),
            },
        );
    }

    Ok(AutoReframeResult {
        points,
        method: method.into(),
        frames_analyzed: raw_centers.len(),
        faces_detected,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// Core onset-flux beat detector on mono i16 PCM samples at sample_rate (e.g. 22050 Hz).
pub fn detect_beats_from_pcm_i16(
    samples: &[i16],
    sample_rate: u32,
    clip_start_sec: f64,
    clip_speed: f64,
) -> (Vec<f64>, f64) {
    if samples.len() < 1024 || sample_rate == 0 {
        return (Vec::new(), 0.0);
    }

    let win = 512usize;
    let hop = 256usize;
    let frame_dt = (hop as f64) / (sample_rate as f64);

    // 1-pole low-pass emphasizing kick/bass drum energy (~180 Hz) + total RMS
    let mut lp = 0.0f64;
    let lp_alpha = 0.05f64;
    let mut onset_flux: Vec<f64> = Vec::new();
    let mut prev_energy = 0.0f64;

    let mut pos = 0usize;
    while pos + win <= samples.len() {
        let mut sum_sq = 0.0f64;
        for &s in &samples[pos..pos + win] {
            let x = (s as f64) / 32768.0;
            lp += lp_alpha * (x - lp);
            let emphasis = x * 0.45 + lp * 1.35;
            sum_sq += emphasis * emphasis;
        }
        let rms = (sum_sq / (win as f64)).sqrt();
        let flux = (rms - prev_energy).max(0.0);
        onset_flux.push(flux);
        prev_energy = rms;
        pos += hop;
    }

    let n = onset_flux.len();
    if n < 8 {
        return (Vec::new(), 0.0);
    }

    let half_w = ((0.45 / frame_dt).round() as usize).clamp(4, 40);
    let min_gap_frames = ((0.30 / frame_dt).round() as usize).max(1); // max ~200 BPM
    let speed = clip_speed.max(0.05);

    let mut local_times = Vec::new();
    let mut last_peak_frame: Option<usize> = None;

    for i in 1..n.saturating_sub(1) {
        let cur = onset_flux[i];
        if cur < 0.012 || cur <= onset_flux[i - 1] || cur < onset_flux[i + 1] {
            continue;
        }
        let w0 = i.saturating_sub(half_w);
        let w1 = (i + half_w + 1).min(n);
        let cnt = (w1 - w0) as f64;
        let mean: f64 = onset_flux[w0..w1].iter().sum::<f64>() / cnt;
        let var: f64 = onset_flux[w0..w1]
            .iter()
            .map(|&v| (v - mean) * (v - mean))
            .sum::<f64>()
            / cnt;
        let thresh = mean + 1.4 * var.sqrt();
        if cur > thresh {
            let far_enough = last_peak_frame
                .map(|lp_i| i - lp_i >= min_gap_frames)
                .unwrap_or(true);
            if far_enough {
                local_times.push((i as f64) * frame_dt);
                last_peak_frame = Some(i);
            }
        }
    }

    // Estimate median BPM from consecutive IOIs in [0.30s .. 1.5s]
    let mut iois: Vec<f64> = local_times
        .windows(2)
        .map(|w| w[1] - w[0])
        .filter(|&d| (0.30..=1.50).contains(&d))
        .collect();
    let bpm = if !iois.is_empty() {
        iois.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let med = iois[iois.len() / 2];
        ((60.0 / med) * 10.0).round() / 10.0
    } else {
        0.0
    };

    let tl_times = local_times
        .into_iter()
        .map(|t| ((clip_start_sec + t / speed) * 100.0).round() / 100.0)
        .collect();

    (tl_times, bpm)
}

pub fn run_beat_detection_blocking(
    app: Option<&AppHandle>,
    ffmpeg: &Path,
    ctrl: &AiControl,
    source_path: &str,
    in_sec: f64,
    out_sec: f64,
    clip_start_sec: f64,
    clip_speed: f64,
) -> Result<BeatDetectionResult, String> {
    ctrl.job_cancelled.store(false, Ordering::SeqCst);
    let started = Instant::now();
    let span = (out_sec - in_sec).max(0.2);

    if let Some(a) = app {
        let _ = a.emit(
            "ai-job-progress",
            AiJobProgressEvent {
                job: "beats".into(),
                pct: 25.0,
                status: "running".into(),
                message: "Extracting music waveform for beat onset detection...".into(),
            },
        );
    }

    let src_fs = to_fs_path(source_path);
    let out = new_low_prio_cmd(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{:.4}", in_sec.max(0.0)),
            "-t",
            &format!("{span:.4}"),
            "-i",
            &to_ffmpeg_arg(&src_fs),
            "-vn",
            "-af",
            "aresample=22050,pan=mono|c0=0.5*c0+0.5*c1",
            "-f",
            "s16le",
            "-c:a",
            "pcm_s16le",
            "pipe:1",
        ])
        .output()
        .map_err(|e| format!("Failed extracting audio for beats: {e}"))?;

    if !out.status.success() {
        return Err(format!(
            "FFmpeg beat decode failed: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    if ctrl.job_cancelled.load(Ordering::SeqCst) {
        return Err("Cancelled".into());
    }

    let samples: Vec<i16> = out
        .stdout
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();
    let (beat_times_sec, estimated_bpm) =
        detect_beats_from_pcm_i16(&samples, 22050, clip_start_sec, clip_speed);

    if let Some(a) = app {
        let _ = a.emit(
            "ai-job-progress",
            AiJobProgressEvent {
                job: "beats".into(),
                pct: 100.0,
                status: "completed".into(),
                message: format!(
                    "Detected {} beats (~{} BPM)",
                    beat_times_sec.len(),
                    estimated_bpm
                ),
            },
        );
    }

    Ok(BeatDetectionResult {
        beat_times_sec,
        estimated_bpm,
        audio_duration_sec: span,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_120_bpm_synthetic_pulse_beats() {
        let sr = 22050usize;
        let dur_sec = 4usize;
        let mut pcm = vec![0i16; sr * dur_sec];
        // Generate strong 80Hz percussive pulses every 0.50s (120 BPM) at t = 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5
        for k in 1..8 {
            let start_idx = (k * sr) / 2;
            for i in 0..1600 {
                if start_idx + i < pcm.len() {
                    let env = 1.0 - (i as f64) / 1600.0;
                    let val = ((i as f64) * 2.0 * std::f64::consts::PI * 90.0 / sr as f64).sin();
                    pcm[start_idx + i] = (val * env * 28000.0) as i16;
                }
            }
        }

        let (beats, bpm) = detect_beats_from_pcm_i16(&pcm, 22050, 10.0, 1.0);
        assert!(beats.len() >= 5, "expected >=5 beats, got {:?}", beats);
        assert!((bpm - 120.0).abs() < 6.0, "expected ~120 BPM, got {bpm}");
        assert!((beats[0] - 10.5).abs() < 0.06, "first shifted beat ~10.5: {:?}", beats);
    }

    #[test]
    fn model_catalog_lists_exact_sizes_and_8gb_recommendations() {
        let tmp = std::env::temp_dir().join(format!("ve_models_list_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let list = list_ai_models(&tmp);
        assert!(list.iter().any(|m| m.id == "whisper-base-q5" && m.recommended_8gb));
        assert!(list.iter().any(|m| m.id == "rnnoise-bd" && !m.installed));
        assert!(list.iter().any(|m| m.id == "haar-face-alt2" && m.size_bytes > 500_000));
    }
}
