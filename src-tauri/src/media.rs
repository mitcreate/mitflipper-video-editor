use crate::path_utils::{to_ffmpeg_arg, to_fs_path};
use crate::project::Asset;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;
use uuid::Uuid;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;

pub fn new_cmd(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn new_bg_cmd(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    cmd
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderProbeInfo {
    pub active_encoder: String,
    pub working_encoders: Vec<String>,
    pub is_lgpl_compliant: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyProgressEvent {
    pub asset_id: String,
    pub status: String, // "queued" | "generating" | "ready" | "cancelled" | "error"
    pub progress_pct: f64,
    pub speed: String,
    pub proxy_path: Option<String>,
    pub duration: Option<f64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProxyJob {
    pub asset_id: String,
    pub source_path: String,
    pub hash: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub target_fps: u32,
}

#[derive(Debug, Clone)]
pub struct ProxyRuntimeConfig {
    pub proxy_dir: PathBuf,
    pub quality: String, // "fast-360p" | "balanced-540p" | "crisp-720p"
}

pub struct ProxyQueue {
    state: Arc<(Mutex<QueueInner>, Condvar)>,
    thumb_sem: Arc<Semaphore>,
    preview_sem: Arc<Semaphore>,
    waveform_sem: Arc<Semaphore>,
    audio_cache_sem: Arc<Semaphore>,
}

struct QueueInner {
    pending: VecDeque<ProxyJob>,
    cancelled: HashSet<String>,
    active_asset_id: Option<String>,
    active_child: Option<Arc<Mutex<Option<Child>>>>,
    shutdown: bool,
}

impl ProxyQueue {
    pub fn start(
        app: AppHandle,
        ffmpeg_path: PathBuf,
        ffprobe_path: PathBuf,
        runtime_cfg: Arc<Mutex<ProxyRuntimeConfig>>,
        encoder: Arc<Mutex<String>>,
    ) -> Self {
        let pair = Arc::new((
            Mutex::new(QueueInner {
                pending: VecDeque::new(),
                cancelled: HashSet::new(),
                active_asset_id: None,
                active_child: None,
                shutdown: false,
            }),
            Condvar::new(),
        ));

        let pair_bg = Arc::clone(&pair);
        std::thread::spawn(move || {
            worker_loop(app, ffmpeg_path, ffprobe_path, runtime_cfg, encoder, pair_bg);
        });

        Self {
            state: pair,
            thumb_sem: Arc::new(Semaphore::new(4)),
            preview_sem: Arc::new(Semaphore::new(2)),
            waveform_sem: Arc::new(Semaphore::new(1)),
            audio_cache_sem: Arc::new(Semaphore::new(1)),
        }
    }

    pub fn enqueue(&self, job: ProxyJob) {
        let (lock, cvar) = &*self.state;
        let mut inner = lock.lock().unwrap();
        inner.cancelled.remove(&job.asset_id);
        inner.pending.retain(|j| j.asset_id != job.asset_id);
        inner.pending.push_back(job);
        cvar.notify_one();
    }

    pub fn cancel(&self, asset_id: &str) {
        let (lock, cvar) = &*self.state;
        let mut inner = lock.lock().unwrap();
        inner.cancelled.insert(asset_id.to_string());
        inner.pending.retain(|j| j.asset_id != asset_id);
        if inner.active_asset_id.as_deref() == Some(asset_id) {
            if let Some(child_arc) = &inner.active_child {
                if let Ok(mut guard) = child_arc.lock() {
                    if let Some(ref mut ch) = *guard {
                        let _ = ch.kill();
                    }
                }
            }
        }
        cvar.notify_all();
    }

    pub fn shutdown(&self) {
        let (lock, cvar) = &*self.state;
        let mut inner = lock.lock().unwrap();
        inner.shutdown = true;
        inner.pending.clear();
        if let Some(child_arc) = &inner.active_child {
            if let Ok(mut guard) = child_arc.lock() {
                if let Some(ref mut ch) = *guard {
                    let _ = ch.kill();
                }
            }
        }
        cvar.notify_all();
    }

    pub fn thumb_semaphore(&self) -> Arc<Semaphore> {
        Arc::clone(&self.thumb_sem)
    }

    pub fn preview_semaphore(&self) -> Arc<Semaphore> {
        Arc::clone(&self.preview_sem)
    }

    pub fn waveform_semaphore(&self) -> Arc<Semaphore> {
        Arc::clone(&self.waveform_sem)
    }

    pub fn audio_cache_semaphore(&self) -> Arc<Semaphore> {
        Arc::clone(&self.audio_cache_sem)
    }
}

pub fn proxy_target_short_side(quality: &str) -> (u32, &'static str) {
    match quality {
        "fast-360p" => (360, "360p"),
        "crisp-720p" => (720, "720p"),
        _ => (540, "540p"),
    }
}

pub fn compute_proxy_dimensions_for_quality(src_w: u32, src_h: u32, quality: &str) -> (u32, u32) {
    let (target_short, _) = proxy_target_short_side(quality);
    if src_w == 0 || src_h == 0 {
        let w = ((target_short as f64) * 16.0 / 9.0).round() as u32 & !1;
        return (w.max(2), target_short);
    }
    let min_side = src_w.min(src_h);
    if min_side <= target_short {
        return ((src_w & !1).max(2), (src_h & !1).max(2));
    }
    if src_w >= src_h {
        let out_h = target_short;
        let out_w = ((src_w as f64 * (target_short as f64) / src_h as f64).round() as u32) & !1;
        (out_w.max(2), out_h)
    } else {
        let out_w = target_short;
        let out_h = ((src_h as f64 * (target_short as f64) / src_w as f64).round() as u32) & !1;
        (out_w, out_h.max(2))
    }
}

#[allow(dead_code)]
pub fn compute_proxy_dimensions(src_w: u32, src_h: u32) -> (u32, u32) {
    compute_proxy_dimensions_for_quality(src_w, src_h, "balanced-540p")
}

fn worker_loop(
    app: AppHandle,
    ffmpeg_path: PathBuf,
    ffprobe_path: PathBuf,
    runtime_cfg: Arc<Mutex<ProxyRuntimeConfig>>,
    encoder_lock: Arc<Mutex<String>>,
    pair: Arc<(Mutex<QueueInner>, Condvar)>,
) {
    let (lock, cvar) = &*pair;
    loop {
        let job = {
            let mut inner = lock.lock().unwrap();
            while inner.pending.is_empty() && !inner.shutdown {
                inner = cvar.wait(inner).unwrap();
            }
            if inner.shutdown {
                break;
            }
            let next = inner.pending.pop_front().unwrap();
            if inner.cancelled.remove(&next.asset_id) {
                let _ = app.emit(
                    "proxy-progress",
                    ProxyProgressEvent {
                        asset_id: next.asset_id,
                        status: "cancelled".into(),
                        progress_pct: 0.0,
                        speed: String::new(),
                        proxy_path: None,
                        duration: None,
                        error: None,
                    },
                );
                continue;
            }
            inner.active_asset_id = Some(next.asset_id.clone());
            next
        };

        let (proxy_dir, proxy_quality) = {
            let cfg = runtime_cfg.lock().unwrap();
            (cfg.proxy_dir.clone(), cfg.quality.clone())
        };
        let _ = std::fs::create_dir_all(&proxy_dir);
        let (_, q_tag) = proxy_target_short_side(&proxy_quality);
        let target_fps = if matches!(job.target_fps, 24 | 30 | 60) {
            job.target_fps
        } else {
            30
        };
        let out_file = proxy_dir.join(format!("{}_{}fps_{q_tag}.mp4", job.hash, target_fps));
        if out_file.exists()
            && std::fs::metadata(&out_file).map(|m| m.len()).unwrap_or(0) > 1024
        {
            let probed_dur = probe_simple_duration(&ffprobe_path, &out_file);
            {
                let mut inner = lock.lock().unwrap();
                inner.active_asset_id = None;
            }
            let _ = app.emit(
                "proxy-progress",
                ProxyProgressEvent {
                    asset_id: job.asset_id,
                    status: "ready".into(),
                    progress_pct: 100.0,
                    speed: "cached".into(),
                    proxy_path: Some(out_file.to_string_lossy().to_string()),
                    duration: probed_dur,
                    error: None,
                },
            );
            continue;
        }

        let enc = encoder_lock.lock().unwrap().clone();
        let tmp_file = proxy_dir.join(format!("{}_{}fps_{q_tag}.tmp.mp4", job.hash, target_fps));
        let _ = std::fs::remove_file(&tmp_file);

        let (out_w, out_h) = compute_proxy_dimensions_for_quality(job.width, job.height, &proxy_quality);
        let pix_fmt = if enc == "h264_qsv" || enc == "h264_mf" {
            "nv12"
        } else {
            "yuv420p"
        };
        let src_arg = to_ffmpeg_arg(&to_fs_path(&job.source_path));

        let mut args = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-i".into(),
            src_arg,
            "-vf".into(),
            format!("scale={out_w}:{out_h}:flags=bilinear,format={pix_fmt}"),
            "-r".into(),
            target_fps.to_string(),
            "-fps_mode".into(),
            "cfr".into(),
            "-c:v".into(),
            enc.clone(),
            "-g".into(),
            "12".into(),
        ];

        if enc == "h264_qsv" {
            args.extend([
                "-bf".into(),
                "0".into(),
                "-preset".into(),
                "veryfast".into(),
                "-b:v".into(),
                "2500k".into(),
            ]);
        } else if enc == "libopenh264" {
            args.extend([
                "-b:v".into(),
                "2500k".into(),
                "-allow_skip_frames".into(),
                "0".into(),
            ]);
        } else {
            args.extend(["-bf".into(), "0".into(), "-b:v".into(), "2500k".into()]);
        }

        if job.has_audio {
            args.extend([
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "128k".into(),
                "-ar".into(),
                "48000".into(),
                "-ac".into(),
                "2".into(),
            ]);
        } else {
            args.push("-an".into());
        }

        args.extend([
            "-movflags".into(),
            "+faststart".into(),
            "-progress".into(),
            "pipe:1".into(),
            "-nostats".into(),
            tmp_file.to_string_lossy().to_string(),
        ]);

        let _ = app.emit(
            "proxy-progress",
            ProxyProgressEvent {
                asset_id: job.asset_id.clone(),
                status: "generating".into(),
                progress_pct: 0.0,
                speed: String::new(),
                proxy_path: None,
                duration: None,
                error: None,
            },
        );

        let child_res = new_bg_cmd(&ffmpeg_path)
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();

        let mut child = match child_res {
            Ok(c) => c,
            Err(e) => {
                {
                    let mut inner = lock.lock().unwrap();
                    inner.active_asset_id = None;
                }
                let _ = app.emit(
                    "proxy-progress",
                    ProxyProgressEvent {
                        asset_id: job.asset_id,
                        status: "error".into(),
                        progress_pct: 0.0,
                        speed: String::new(),
                        proxy_path: None,
                        duration: None,
                        error: Some(format!("Failed launching ffmpeg: {e}")),
                    },
                );
                continue;
            }
        };

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let child_arc = Arc::new(Mutex::new(Some(child)));

        {
            let mut inner = lock.lock().unwrap();
            inner.active_child = Some(Arc::clone(&child_arc));
        }

        if let Some(out) = stdout {
            let reader = BufReader::new(out);
            let mut last_emit = Instant::now();
            let mut speed_str = String::new();
            let mut out_us: f64 = 0.0;

            for line in reader.lines().map_while(Result::ok) {
                if let Some(val) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = val.trim().parse::<f64>() {
                        out_us = us;
                    }
                } else if let Some(val) = line.strip_prefix("speed=") {
                    speed_str = val.trim().to_string();
                } else if line.starts_with("progress=") {
                    let pct = if job.duration > 0.0 {
                        ((out_us / 1_000_000.0) / job.duration * 100.0).clamp(0.0, 99.0)
                    } else {
                        0.0
                    };
                    if last_emit.elapsed().as_millis() >= 220 {
                        last_emit = Instant::now();
                        let _ = app.emit(
                            "proxy-progress",
                            ProxyProgressEvent {
                                asset_id: job.asset_id.clone(),
                                status: "generating".into(),
                                progress_pct: (pct * 10.0).round() / 10.0,
                                speed: speed_str.clone(),
                                proxy_path: None,
                                duration: None,
                                error: None,
                            },
                        );
                    }
                }
            }
        }

        let status = {
            let mut guard = child_arc.lock().unwrap();
            guard.as_mut().and_then(|c| c.wait().ok())
        };

        let was_cancelled = {
            let mut inner = lock.lock().unwrap();
            inner.active_asset_id = None;
            inner.active_child = None;
            inner.cancelled.remove(&job.asset_id)
        };

        if was_cancelled {
            let _ = std::fs::remove_file(&tmp_file);
            let _ = app.emit(
                "proxy-progress",
                ProxyProgressEvent {
                    asset_id: job.asset_id,
                    status: "cancelled".into(),
                    progress_pct: 0.0,
                    speed: String::new(),
                    proxy_path: None,
                    duration: None,
                    error: None,
                },
            );
            continue;
        }

        if status.map(|s| s.success()).unwrap_or(false) && tmp_file.exists() {
            if out_file.exists() {
                let _ = std::fs::remove_file(&out_file);
            }
            match std::fs::rename(&tmp_file, &out_file) {
                Ok(()) => {
                    let probed_dur = probe_simple_duration(&ffprobe_path, &out_file);
                    let _ = app.emit(
                        "proxy-progress",
                        ProxyProgressEvent {
                            asset_id: job.asset_id,
                            status: "ready".into(),
                            progress_pct: 100.0,
                            speed: "done".into(),
                            proxy_path: Some(out_file.to_string_lossy().to_string()),
                            duration: probed_dur,
                            error: None,
                        },
                    );
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp_file);
                    let _ = app.emit(
                        "proxy-progress",
                        ProxyProgressEvent {
                            asset_id: job.asset_id,
                            status: "error".into(),
                            progress_pct: 0.0,
                            speed: String::new(),
                            proxy_path: None,
                            duration: None,
                            error: Some(format!("Failed moving proxy: {e}")),
                        },
                    );
                }
            }
        } else {
            let _ = std::fs::remove_file(&tmp_file);
            let mut err_msg = String::new();
            if let Some(mut se) = stderr {
                let _ = se.read_to_string(&mut err_msg);
            }
            let _ = app.emit(
                "proxy-progress",
                ProxyProgressEvent {
                    asset_id: job.asset_id,
                    status: "error".into(),
                    progress_pct: 0.0,
                    speed: String::new(),
                    proxy_path: None,
                    duration: None,
                    error: Some(
                        err_msg
                            .lines()
                            .last()
                            .unwrap_or("Proxy encode failed")
                            .to_string(),
                    ),
                },
            );
        }
    }
}

pub fn detect_encoders(ffmpeg: &Path, probe_dir: &Path) -> EncoderProbeInfo {
    let _ = std::fs::create_dir_all(probe_dir);
    let ver_str = new_cmd(ffmpeg)
        .arg("-version")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let enc_list = new_cmd(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();

    let is_lgpl_compliant = !ver_str.contains("--enable-gpl")
        && !ver_str.contains("--enable-libx264")
        && !ver_str.contains("--enable-libx265")
        && !enc_list.contains(" libx264")
        && !enc_list.contains(" libx265");

    let candidates = ["h264_qsv", "h264_amf", "h264_nvenc", "libopenh264", "h264_mf"];
    let mut working = Vec::new();
    for enc in candidates {
        let tmp = probe_dir.join(format!("startup_probe_{enc}.mp4"));
        let pf = if enc == "h264_qsv" || enc == "h264_mf" {
            "nv12"
        } else {
            "yuv420p"
        };
        let ok = new_cmd(ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=640x360:r=30:d=0.2",
                "-vf",
                &format!("format={pf}"),
                "-c:v",
                enc,
                "-f",
                "mp4",
            ])
            .arg(&tmp)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        let _ = std::fs::remove_file(&tmp);
        if ok {
            working.push(enc.to_string());
        }
    }

    let active_encoder = working
        .first()
        .cloned()
        .unwrap_or_else(|| "libopenh264".to_string());

    EncoderProbeInfo {
        active_encoder,
        working_encoders: working,
        is_lgpl_compliant,
    }
}

pub fn fast_file_hash(raw_path: &str) -> Result<String, String> {
    let fs_path = to_fs_path(raw_path);
    let mut file = std::fs::File::open(&fs_path)
        .map_err(|e| format!("Failed opening {}: {e}", fs_path.display()))?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut hasher = Sha256::new();
    hasher.update(len.to_le_bytes());

    let mut head = vec![0u8; 65536.min(len as usize)];
    if !head.is_empty() {
        file.read_exact(&mut head).map_err(|e| e.to_string())?;
        hasher.update(&head);
    }

    if len > 65536 {
        let tail_len = (len - 65536).min(65536) as usize;
        file.seek(SeekFrom::End(-(tail_len as i64)))
            .map_err(|e| e.to_string())?;
        let mut tail = vec![0u8; tail_len];
        file.read_exact(&mut tail).map_err(|e| e.to_string())?;
        hasher.update(&tail);
    }

    let digest = hasher.finalize();
    let hex: String = digest.iter().take(12).map(|b| format!("{b:02x}")).collect();
    Ok(hex)
}

fn parse_rational(raw: &str) -> f64 {
    let mut parts = raw.trim().split('/');
    let num = parts.next().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
    let den = parts.next().and_then(|s| s.parse::<f64>().ok()).unwrap_or(1.0);
    if den > 0.0 {
        num / den
    } else {
        0.0
    }
}

fn parse_hms_duration(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(sec) = trimmed.parse::<f64>() {
        return if sec > 0.0 { Some(sec) } else { None };
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() == 3 {
        let h = parts[0].parse::<f64>().ok()?;
        let m = parts[1].parse::<f64>().ok()?;
        let s = parts[2].parse::<f64>().ok()?;
        let total = h * 3600.0 + m * 60.0 + s;
        return if total > 0.0 { Some(total) } else { None };
    }
    None
}

fn probe_simple_duration(ffprobe: &Path, path: &Path) -> Option<f64> {
    let arg = to_ffmpeg_arg(path);
    let out = new_cmd(ffprobe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            &arg,
        ])
        .output()
        .ok()?;
    let txt = String::from_utf8_lossy(&out.stdout);
    txt.trim()
        .parse::<f64>()
        .ok()
        .filter(|&d| d > 0.0)
        .map(|d| (d * 1000.0).round() / 1000.0)
}

fn probe_duration_via_packets(ffprobe: &Path, src_arg: &str) -> Option<f64> {
    let out = new_cmd(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "packet=pts_time,duration_time",
            "-of",
            "csv=p=0",
            src_arg,
        ])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut max_end = 0.0f64;
    for line in text.lines() {
        let mut cols = line.trim().split(',');
        let pts = cols.next().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let dur = cols.next().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let end = pts + dur;
        if end > max_end {
            max_end = end;
        }
    }
    if max_end > 0.0 {
        Some((max_end * 1000.0).round() / 1000.0)
    } else {
        None
    }
}

fn estimate_packet_fps(ffprobe: &Path, src_arg: &str) -> Option<f64> {
    let out = new_cmd(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-read_intervals",
            "%+#60",
            "-show_entries",
            "packet=pts_time",
            "-of",
            "csv=p=0",
            src_arg,
        ])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let pts: Vec<f64> = text
        .lines()
        .filter_map(|l| l.trim().split(',').next()?.parse::<f64>().ok())
        .collect();
    if pts.len() < 3 {
        return None;
    }
    let span = pts.last().unwrap() - pts.first().unwrap();
    if span > 0.0 {
        Some(((pts.len() - 1) as f64) / span)
    } else {
        None
    }
}

fn detect_packet_vfr(ffprobe: &Path, src_arg: &str) -> bool {
    let out = new_cmd(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-read_intervals",
            "%+#30",
            "-show_entries",
            "packet=pts_time,duration_time",
            "-of",
            "csv=p=0",
            src_arg,
        ])
        .output();
    let Ok(res) = out else { return false };
    let text = String::from_utf8_lossy(&res.stdout);
    let mut pts_list: Vec<f64> = Vec::new();
    let mut durs: Vec<f64> = Vec::new();

    for line in text.lines() {
        let mut cols = line.trim().split(',');
        if let Some(p) = cols.next().and_then(|s| s.parse::<f64>().ok()) {
            pts_list.push(p);
        }
        if let Some(d) = cols.next().and_then(|s| s.parse::<f64>().ok()) {
            if d > 0.0 {
                durs.push(d);
            }
        }
    }

    if durs.len() < 4 && pts_list.len() >= 5 {
        pts_list.sort_by(|a, b| a.total_cmp(b));
        durs = pts_list
            .windows(2)
            .map(|w| w[1] - w[0])
            .filter(|&d| d > 0.0)
            .collect();
    }

    if durs.len() < 4 {
        return false;
    }
    durs.sort_by(|a, b| a.total_cmp(b));
    let median = durs[durs.len() / 2];
    if median <= 0.0 {
        return false;
    }
    let min = durs[0];
    let max = durs[durs.len() - 1];
    (max - min) / median > 0.15
}

fn summarize_video_packets(packets: Option<&Vec<serde_json::Value>>) -> Option<(bool, Option<f64>)> {
    let pkts = packets?;
    let mut pts_list: Vec<f64> = Vec::new();
    let mut durs: Vec<f64> = Vec::new();

    for p in pkts {
        if p["codec_type"].as_str() != Some("video") {
            continue;
        }
        if let Some(pts) = p["pts_time"].as_str().and_then(|s| s.parse::<f64>().ok()) {
            pts_list.push(pts);
        }
        if let Some(dur) = p["duration_time"].as_str().and_then(|s| s.parse::<f64>().ok()) {
            if dur > 0.0 {
                durs.push(dur);
            }
        }
        if pts_list.len() >= 45 && durs.len() >= 35 {
            break;
        }
    }

    if pts_list.len() < 4 && durs.len() < 4 {
        return None;
    }

    let est_fps = if pts_list.len() >= 3 {
        let mut sorted_pts = pts_list.clone();
        sorted_pts.sort_by(|a, b| a.total_cmp(b));
        let span = sorted_pts.last().unwrap() - sorted_pts.first().unwrap();
        if span > 0.0 {
            Some(((sorted_pts.len() - 1) as f64) / span)
        } else {
            None
        }
    } else {
        None
    };

    if durs.len() < 4 && pts_list.len() >= 5 {
        let mut sorted_pts = pts_list;
        sorted_pts.sort_by(|a, b| a.total_cmp(b));
        durs = sorted_pts
            .windows(2)
            .map(|w| w[1] - w[0])
            .filter(|&d| d > 0.0)
            .collect();
    }

    let is_vfr = if durs.len() >= 4 {
        durs.sort_by(|a, b| a.total_cmp(b));
        let median = durs[durs.len() / 2];
        if median > 0.0 {
            let min = durs[0];
            let max = durs[durs.len() - 1];
            (max - min) / median > 0.15
        } else {
            false
        }
    } else {
        false
    };

    Some((is_vfr, est_fps))
}

pub fn probe_media_file(ffprobe: &Path, raw_path: &str) -> Result<Asset, String> {
    let fs_path = to_fs_path(raw_path);
    if !fs_path.exists() {
        return Err(format!("File does not exist: {raw_path}"));
    }

    let name = fs_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| raw_path.to_string());
    let ext = fs_path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    let hash = fast_file_hash(raw_path)?;
    let src_arg = to_ffmpeg_arg(&fs_path);

    let is_image_ext = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "tif" | "tiff"
    );

    // Run a single fast ffprobe invocation returning format, streams, and initial packet timing
    let out = if is_image_ext {
        new_cmd(ffprobe)
            .args([
                "-v",
                "error",
                "-show_format",
                "-show_streams",
                "-of",
                "json",
                &src_arg,
            ])
            .output()
    } else {
        new_cmd(ffprobe)
            .args([
                "-v",
                "error",
                "-read_intervals",
                "%+#96",
                "-show_format",
                "-show_streams",
                "-show_packets",
                "-show_entries",
                "format=duration,format_name:format_tags:stream=index,codec_type,width,height,r_frame_rate,avg_frame_rate,duration:stream_tags:stream_disposition:packet=codec_type,pts_time,duration_time",
                "-of",
                "json",
                &src_arg,
            ])
            .output()
    }
    .map_err(|e| format!("ffprobe failed: {e}"))?;

    if !out.status.success() {
        return Err(format!(
            "ffprobe failed on {name}: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }

    let json: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("Invalid ffprobe JSON: {e}"))?;
    let streams = json["streams"].as_array().cloned().unwrap_or_default();

    let video_stream = streams
        .iter()
        .find(|s| s["codec_type"].as_str() == Some("video") && s["disposition"]["attached_pic"].as_i64() != Some(1));
    let audio_stream = streams
        .iter()
        .find(|s| s["codec_type"].as_str() == Some("audio"));

    let asset_type = if is_image_ext || (video_stream.is_some() && audio_stream.is_none() && json["format"]["format_name"].as_str().unwrap_or("").contains("image")) {
        "image"
    } else if video_stream.is_some() {
        "video"
    } else if audio_stream.is_some() {
        "audio"
    } else {
        return Err(format!("Unsupported or empty media file: {name}"));
    };

    let format_dur = json["format"]["duration"]
        .as_str()
        .and_then(parse_hms_duration);
    let stream_dur = video_stream
        .or(audio_stream)
        .and_then(|s| s["duration"].as_str())
        .and_then(parse_hms_duration);
    let tag_dur = video_stream
        .or(audio_stream)
        .and_then(|s| s["tags"]["DURATION"].as_str().or_else(|| s["tags"]["duration"].as_str()))
        .and_then(parse_hms_duration)
        .or_else(|| {
            json["format"]["tags"]["DURATION"]
                .as_str()
                .or_else(|| json["format"]["tags"]["duration"].as_str())
                .and_then(parse_hms_duration)
        });

    let duration = if asset_type == "image" {
        5.0
    } else if let Some(d) = format_dur.or(stream_dur).or(tag_dur) {
        (d * 1000.0).round() / 1000.0
    } else {
        probe_duration_via_packets(ffprobe, &src_arg).unwrap_or(0.0)
    };

    let width = video_stream
        .and_then(|s| s["width"].as_u64())
        .unwrap_or(0) as u32;
    let height = video_stream
        .and_then(|s| s["height"].as_u64())
        .unwrap_or(0) as u32;

    let (fps, is_vfr) = if asset_type == "video" {
        let vs = video_stream.unwrap();
        let r_fps = parse_rational(vs["r_frame_rate"].as_str().unwrap_or("30/1"));
        let avg_fps = parse_rational(vs["avg_frame_rate"].as_str().unwrap_or("0/1"));
        let mut nominal = if avg_fps > 0.0 && avg_fps <= 240.0 {
            avg_fps
        } else if r_fps > 0.0 && r_fps <= 240.0 {
            r_fps
        } else {
            30.0
        };
        let ratio_diff = if r_fps > 0.0 && avg_fps > 0.0 {
            (r_fps - avg_fps).abs() / r_fps > 0.015
        } else {
            false
        };
        let (packet_vfr, packet_fps) =
            if let Some(summary) = summarize_video_packets(json["packets"].as_array()) {
                summary
            } else {
                (detect_packet_vfr(ffprobe, &src_arg), None)
            };
        if avg_fps <= 0.0 || avg_fps > 240.0 || r_fps > 240.0 {
            if let Some(est) = packet_fps.or_else(|| estimate_packet_fps(ffprobe, &src_arg)) {
                nominal = est;
            }
        }
        let vfr = ratio_diff || packet_vfr || r_fps > 240.0;
        (((nominal * 100.0).round() / 100.0), vfr)
    } else {
        (0.0, false)
    };

    let proxy_status = if asset_type == "video" {
        "pending".to_string()
    } else {
        "skipped".to_string()
    };

    Ok(Asset {
        id: format!("asset_{}", &Uuid::new_v4().to_string()[..8]),
        name,
        path: raw_path.to_string(),
        asset_type: asset_type.to_string(),
        duration,
        width,
        height,
        fps,
        is_vfr,
        has_audio: audio_stream.is_some(),
        proxy_path: None,
        proxy_status,
        hash,
    })
}

pub async fn generate_thumbnail_file(
    ffmpeg: &Path,
    thumb_dir: &Path,
    sem: &Semaphore,
    raw_path: &str,
    hash: &str,
    time_sec: f64,
    asset_type: &str,
) -> Result<String, String> {
    if asset_type == "audio" {
        return Err("Audio assets have no video thumbnail".into());
    }
    let ms = (time_sec.max(0.0) * 1000.0).round() as u64;
    let filename = format!("{hash}_{ms}.jpg");
    let out_path = thumb_dir.join(&filename);
    if out_path.exists() && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 100 {
        return Ok(filename);
    }

    let _permit = sem.acquire().await.map_err(|e| e.to_string())?;
    if out_path.exists() && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 100 {
        return Ok(filename);
    }

    let ffmpeg_c = ffmpeg.to_path_buf();
    let src_arg = to_ffmpeg_arg(&to_fs_path(raw_path));
    let out_c = out_path.clone();
    let is_image = asset_type == "image";

    let res = tokio::task::spawn_blocking(move || {
        let mut cmd = new_bg_cmd(&ffmpeg_c);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
        if !is_image {
            cmd.args(["-noaccurate_seek", "-ss", &format!("{time_sec:.3}")]);
        }
        cmd.args([
            "-i",
            &src_arg,
            "-frames:v",
            "1",
            "-update",
            "1",
            "-vf",
            "scale=320:-2",
            "-q:v",
            "6",
        ])
        .arg(&out_c)
        .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Failed launching ffmpeg for thumbnail: {e}"))?;

    if !res.status.success() || !out_path.exists() {
        let err = String::from_utf8_lossy(&res.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Failed generating thumbnail".into()
        } else {
            format!("Failed generating thumbnail: {err}")
        });
    }
    Ok(filename)
}

/// Fallback single-frame JPEG extraction via FFmpeg for non-MP4 / unsupported-codec
/// originals (e.g. WebM VP9, MKV, or high-resolution still images) during Original
/// quality scrubbing or stepping.
pub async fn extract_preview_frame_jpeg(
    ffmpeg: &Path,
    sem: &Semaphore,
    raw_path: &str,
    time_sec: f64,
    max_w: u32,
) -> Result<Vec<u8>, String> {
    let fs_path = to_fs_path(raw_path);
    if !fs_path.exists() {
        return Err(format!("Source file missing: {raw_path}"));
    }
    let _permit = sem.acquire().await.map_err(|e| e.to_string())?;

    let ffmpeg_c = ffmpeg.to_path_buf();
    let src_arg = to_ffmpeg_arg(&fs_path);
    let safe_t = time_sec.max(0.0);
    let clamped_w = max_w.clamp(160, 3840);
    let vf = format!("scale='min({clamped_w},iw)':-2");

    let res = tokio::task::spawn_blocking(move || {
        let mut cmd = new_cmd(&ffmpeg_c);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
        if safe_t > 0.0001 {
            cmd.args(["-ss", &format!("{safe_t:.4}")]);
        }
        cmd.args([
            "-i",
            &src_arg,
            "-frames:v",
            "1",
            "-vf",
            &vf,
            "-c:v",
            "mjpeg",
            "-q:v",
            "4",
            "-f",
            "image2pipe",
            "-",
        ])
        .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Failed launching ffmpeg preview decode: {e}"))?;

    if !res.status.success() || res.stdout.is_empty() {
        let err = String::from_utf8_lossy(&res.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Failed decoding preview frame".into()
        } else {
            format!("Failed decoding preview frame: {err}")
        });
    }
    Ok(res.stdout)
}

/// Writes 16-bit PCM RIFF WAV voiceover recording cleanly from little-endian f32 samples.
pub fn write_voiceover_wav(
    voiceover_dir: &Path,
    name: &str,
    sample_rate: u32,
    channels: u16,
    pcm_f32_le: &[u8],
) -> Result<String, String> {
    std::fs::create_dir_all(voiceover_dir).map_err(|e| e.to_string())?;
    let clean_name = crate::path_utils::safe_filename(name);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let filename = format!("{clean_name}_{ts}.wav");
    let out_path = voiceover_dir.join(&filename);

    let sr = sample_rate.clamp(8000, 96000);
    let ch = channels.clamp(1, 2);
    let sample_count = pcm_f32_le.len() / 4;
    let data_bytes = (sample_count * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = sr * (ch as u32) * 2;
    let block_align = ch * 2;

    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&ch.to_le_bytes());
    wav.extend_from_slice(&sr.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());

    for chunk in pcm_f32_le.chunks_exact(4) {
        let f = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]).clamp(-1.0, 1.0);
        let i = (f * 32767.0).round() as i16;
        wav.extend_from_slice(&i.to_le_bytes());
    }

    std::fs::write(&out_path, &wav).map_err(|e| format!("Failed writing voiceover WAV: {e}"))?;
    Ok(out_path.to_string_lossy().to_string())
}

/// Renders a cached speed/pitch-preserved (`atempo`), denoised (`arnndn`/`afftdn`), and/or
/// reversed (`areverse`) WAV slice for exact preview playback matching export.
pub async fn prepare_transformed_audio_wav(
    ffmpeg: &Path,
    cache_dir: &Path,
    sem: &Semaphore,
    raw_path: &str,
    hash: &str,
    in_sec: f64,
    out_sec: f64,
    speed: f64,
    reversed: bool,
    denoise: bool,
    rnnoise_model: Option<PathBuf>,
) -> Result<String, String> {
    std::fs::create_dir_all(cache_dir).map_err(|e| e.to_string())?;
    let denoise_tag = if denoise {
        if rnnoise_model.is_some() {
            "rnn"
        } else {
            "fft"
        }
    } else {
        "clean"
    };
    let key = format!(
        "{hash}_{}_{}_{}_{}_{}.wav",
        (in_sec * 100.0).round() as i64,
        (out_sec * 100.0).round() as i64,
        (speed * 100.0).round() as i64,
        if reversed { "rev" } else { "fwd" },
        denoise_tag
    );
    let out_path = cache_dir.join(key);
    if out_path.exists() && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 64 {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let _permit = sem.acquire().await.map_err(|e| e.to_string())?;
    if out_path.exists() && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 64 {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let ffmpeg_c = ffmpeg.to_path_buf();
    let src_arg = to_ffmpeg_arg(&to_fs_path(raw_path));
    let out_c = out_path.clone();
    let span = (out_sec - in_sec).max(0.05);

    let mut af_parts = Vec::new();
    let mut model_dir_for_cwd: Option<PathBuf> = None;
    if denoise {
        if let Some(ref mpath) = rnnoise_model {
            if let (Some(parent), Some(fname)) = (mpath.parent(), mpath.file_name()) {
                model_dir_for_cwd = Some(parent.to_path_buf());
                af_parts.push(format!(
                    "arnndn=m={}:mix=0.88",
                    fname.to_string_lossy()
                ));
            }
        } else {
            af_parts.push("afftdn=nf=-25".to_string());
        }
    }
    if reversed {
        af_parts.push("areverse".to_string());
    }
    af_parts.extend(crate::export::build_atempo_chain(speed));

    let af = if af_parts.is_empty() {
        "anull".to_string()
    } else {
        af_parts.join(",")
    };

    let res = tokio::task::spawn_blocking(move || {
        let mut cmd = new_cmd(&ffmpeg_c);
        if let Some(dir) = model_dir_for_cwd {
            cmd.current_dir(dir);
        }
        cmd.args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                &format!("{:.4}", in_sec.max(0.0)),
                "-t",
                &format!("{span:.4}"),
                "-i",
                &src_arg,
                "-vn",
                "-af",
                &af,
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "pcm_s16le",
            ])
            .arg(&out_c)
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("ffmpeg audio transform launch failed: {e}"))?;

    if !res.status.success() || !out_path.exists() {
        return Err(String::from_utf8_lossy(&res.stderr).to_string());
    }
    Ok(out_path.to_string_lossy().to_string())
}

/// Extracts a fast, seek-indexed constant-rate 48kHz stereo AAC `.m4a` cache file (`+faststart`)
/// for non-MP4 / VFR video files (such as MediaRecorder `.webm`, `.mkv`, `.avi`) or fallback MP4s
/// so preview audio never drops out or stalls mid-clip when seeking across clusters.
pub async fn prepare_audio_stream_m4a(
    ffmpeg: &Path,
    cache_dir: &Path,
    sem: &Semaphore,
    raw_path: &str,
    hash: &str,
) -> Result<String, String> {
    std::fs::create_dir_all(cache_dir).map_err(|e| e.to_string())?;
    let safe_hash = crate::path_utils::safe_filename(hash);
    let out_path = cache_dir.join(format!("{safe_hash}_audio.m4a"));
    if out_path.exists() && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 256 {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let _permit = sem.acquire().await.map_err(|e| e.to_string())?;
    if out_path.exists() && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 256 {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let src_fs = to_fs_path(raw_path);
    if !src_fs.exists() {
        return Err(format!("Source file missing: {raw_path}"));
    }

    let ffmpeg_c = ffmpeg.to_path_buf();
    let src_arg = to_ffmpeg_arg(&src_fs);
    let tmp_path = cache_dir.join(format!("{safe_hash}_audio.{}.tmp.m4a", Uuid::new_v4()));
    let tmp_c = tmp_path.clone();
    let out_c = out_path.clone();

    let res = tokio::task::spawn_blocking(move || {
        new_bg_cmd(&ffmpeg_c)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                &src_arg,
                "-vn",
                "-sn",
                "-dn",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
            ])
            .arg(&tmp_c)
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("ffmpeg audio stream cache launch failed: {e}"))?;

    if !res.status.success() || !tmp_path.exists() || std::fs::metadata(&tmp_path).map(|m| m.len()).unwrap_or(0) < 256 {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(String::from_utf8_lossy(&res.stderr).trim().to_string());
    }

    if out_c.exists() {
        let _ = std::fs::remove_file(&out_c);
    }
    if std::fs::rename(&tmp_path, &out_c).is_err() {
        let _ = std::fs::copy(&tmp_path, &out_c);
        let _ = std::fs::remove_file(&tmp_path);
    }
    Ok(out_c.to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformData {
    pub bins_per_sec: u32,
    pub duration_sec: f64,
    pub peaks: Vec<f32>,
}

pub async fn generate_waveform_peaks(
    ffmpeg: &Path,
    waveform_dir: &Path,
    sem: &Semaphore,
    raw_path: &str,
    hash: &str,
    bins_per_sec: u32,
) -> Result<WaveformData, String> {
    let bps = bins_per_sec.clamp(4, 50);
    let cache_file = waveform_dir.join(format!("{hash}_wf{bps}.json"));
    if cache_file.exists() {
        if let Ok(txt) = std::fs::read_to_string(&cache_file) {
            if let Ok(parsed) = serde_json::from_str::<WaveformData>(&txt) {
                return Ok(parsed);
            }
        }
    }

    let _permit = sem.acquire().await.map_err(|e| e.to_string())?;
    if cache_file.exists() {
        if let Ok(txt) = std::fs::read_to_string(&cache_file) {
            if let Ok(parsed) = serde_json::from_str::<WaveformData>(&txt) {
                return Ok(parsed);
            }
        }
    }

    let ffmpeg_c = ffmpeg.to_path_buf();
    let src_arg = to_ffmpeg_arg(&to_fs_path(raw_path));
    let cache_c = cache_file.clone();

    tokio::task::spawn_blocking(move || -> Result<WaveformData, String> {
        let sample_rate = 4000u32;
        let samples_per_bin = (sample_rate / bps).max(1) as usize;
        let mut child = new_bg_cmd(&ffmpeg_c)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                &src_arg,
                "-vn",
                "-ac",
                "1",
                "-ar",
                "4000",
                "-f",
                "s16le",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed spawning ffmpeg waveform: {e}"))?;

        let mut stdout = child.stdout.take().ok_or("Missing ffmpeg stdout")?;
        let mut buf = vec![0u8; samples_per_bin * 2 * 16];
        let mut peaks = Vec::new();
        let mut current_peak: f32 = 0.0;
        let mut count_in_bin = 0usize;
        let mut total_samples = 0u64;
        let mut leftover: Option<u8> = None;

        loop {
            let n = stdout.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            let mut idx = 0usize;
            if let Some(prev) = leftover.take() {
                let s = i16::from_le_bytes([prev, buf[0]]);
                let amp = (s as i32).abs() as f32 / 32768.0;
                if amp > current_peak {
                    current_peak = amp;
                }
                count_in_bin += 1;
                total_samples += 1;
                if count_in_bin >= samples_per_bin {
                    peaks.push((current_peak * 1000.0).round() / 1000.0);
                    current_peak = 0.0;
                    count_in_bin = 0;
                }
                idx = 1;
            }
            while idx + 1 < n {
                let s = i16::from_le_bytes([buf[idx], buf[idx + 1]]);
                let amp = (s as i32).abs() as f32 / 32768.0;
                if amp > current_peak {
                    current_peak = amp;
                }
                count_in_bin += 1;
                total_samples += 1;
                if count_in_bin >= samples_per_bin {
                    peaks.push((current_peak * 1000.0).round() / 1000.0);
                    current_peak = 0.0;
                    count_in_bin = 0;
                }
                idx += 2;
            }
            if idx < n {
                leftover = Some(buf[idx]);
            }
        }
        if count_in_bin > 0 {
            peaks.push((current_peak * 1000.0).round() / 1000.0);
        }

        let _ = child.wait();
        let wf = WaveformData {
            bins_per_sec: bps,
            duration_sec: ((total_samples as f64 / sample_rate as f64) * 1000.0).round() / 1000.0,
            peaks,
        };
        if let Ok(json) = serde_json::to_string(&wf) {
            let tmp = cache_c.with_extension("tmp");
            if std::fs::write(&tmp, json.as_bytes()).is_ok() {
                let _ = std::fs::rename(&tmp, &cache_c);
            }
        }
        Ok(wf)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_even_540p_proxy_dimensions_without_upscaling() {
        assert_eq!(compute_proxy_dimensions(1920, 1080), (960, 540));
        assert_eq!(compute_proxy_dimensions(1080, 1920), (540, 960));
        assert_eq!(compute_proxy_dimensions(1080, 1080), (540, 540));
        assert_eq!(compute_proxy_dimensions(480, 360), (480, 360));
    }

    #[test]
    fn parses_matroska_hms_duration_tags() {
        assert_eq!(parse_hms_duration("00:01:23.500000000"), Some(83.5));
        assert_eq!(parse_hms_duration("12.34"), Some(12.34));
        assert_eq!(parse_hms_duration("N/A"), None);
    }

    #[test]
    fn probes_unicode_hindi_video_detects_vfr_and_creates_thumbnail() {
        let bin_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let ffmpeg = bin_dir.join("ffmpeg-x86_64-pc-windows-msvc.exe");
        let ffprobe = bin_dir.join("ffprobe-x86_64-pc-windows-msvc.exe");
        if !ffmpeg.exists() || !ffprobe.exists() {
            return;
        }

        let dir = std::env::temp_dir().join(format!("ve_media_int_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let hindi_vfr = dir.join("हिन्दी टेस्ट वीडियो.mp4");
        // Create a short 2s 1080p clip with variable frame timing (setpts) to verify VFR detection
        let gen = new_cmd(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=1920x1080:r=30:d=2",
                "-f",
                "lavfi",
                "-i",
                "sine=f=440:r=48000:d=2",
                "-vf",
                "select='mod(n,3)',format=yuv420p",
                "-fps_mode",
                "passthrough",
                "-video_track_timescale",
                "1000",
                "-c:v",
                "libopenh264",
                "-b:v",
                "1500k",
                "-c:a",
                "aac",
            ])
            .arg(&hindi_vfr)
            .output()
            .unwrap();
        assert!(gen.status.success(), "ffmpeg failed: {}", String::from_utf8_lossy(&gen.stderr));

        let asset = probe_media_file(&ffprobe, &hindi_vfr.to_string_lossy()).unwrap();
        assert_eq!(asset.asset_type, "video");
        assert_eq!(asset.width, 1920);
        assert_eq!(asset.height, 1080);
        assert!(asset.is_vfr, "expected VFR detection on variable-PTS clip");
        assert!(asset.has_audio);
        assert!(!asset.hash.is_empty());

        let rt = tokio::runtime::Runtime::new().unwrap();
        let sem = Semaphore::new(2);
        let thumb = rt
            .block_on(generate_thumbnail_file(
                &ffmpeg,
                &dir,
                &sem,
                &asset.path,
                &asset.hash,
                0.5,
                &asset.asset_type,
            ))
            .unwrap();
        assert!(dir.join(&thumb).exists());

        let wf = rt
            .block_on(generate_waveform_peaks(
                &ffmpeg,
                &dir,
                &sem,
                &asset.path,
                &asset.hash,
                20,
            ))
            .unwrap();
        assert!(wf.peaks.len() >= 15);
        assert!(wf.peaks.iter().any(|&p| p > 0.08 && p <= 1.0));
        // Second call should hit disk cache cleanly
        let wf_cached = rt
            .block_on(generate_waveform_peaks(
                &ffmpeg,
                &dir,
                &sem,
                &asset.path,
                &asset.hash,
                20,
            ))
            .unwrap();
        assert_eq!(wf_cached.peaks.len(), wf.peaks.len());

        let jpeg_bytes = rt
            .block_on(extract_preview_frame_jpeg(
                &ffmpeg,
                &sem,
                &asset.path,
                0.5,
                960,
            ))
            .unwrap();
        assert!(jpeg_bytes.len() > 100);
        assert_eq!(&jpeg_bytes[0..2], &[0xFF, 0xD8]);

        // Test WAV voiceover writing with Hindi filename
        let dummy_pcm: Vec<u8> = (0..4800)
            .flat_map(|i| (((i as f32) * 0.05).sin() * 0.4).to_le_bytes())
            .collect();
        let wav_path = write_voiceover_wav(&dir, "आवाज़ रिकॉर्डिंग", 48000, 1, &dummy_pcm).unwrap();
        let wav_bytes = std::fs::read(&wav_path).unwrap();
        assert_eq!(&wav_bytes[0..4], b"RIFF");
        assert_eq!(&wav_bytes[8..12], b"WAVE");
        assert_eq!(wav_bytes.len(), 44 + 4800 * 2);

        // Verify seekable faststart .m4a audio cache generation on VFR Hindi clip
        let m4a_cache = rt
            .block_on(prepare_audio_stream_m4a(
                &ffmpeg,
                &dir.join("audio_cache"),
                &sem,
                &asset.path,
                &asset.hash,
            ))
            .unwrap();
        let m4a_path = PathBuf::from(&m4a_cache);
        assert!(m4a_path.exists());
        assert!(std::fs::metadata(&m4a_path).unwrap().len() > 1000);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
