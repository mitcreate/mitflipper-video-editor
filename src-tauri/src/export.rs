use crate::media::new_cmd;
use crate::path_utils::{safe_filename, to_ffmpeg_arg, to_fs_path};
use crate::project::{Clip, ProjectDocument, Track};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOverlayAsset {
    pub clip_id: String,
    pub png_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCaptionSegment {
    pub start: f64,
    pub end: f64,
    pub png_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub project: ProjectDocument,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub quality: String, // "high" | "standard" | "compact"
    pub output_path: String,
    pub preferred_encoder: Option<String>,
    pub temp_dir: String,
    pub text_overlays: Vec<ExportOverlayAsset>,
    pub caption_segments: Vec<ExportCaptionSegment>,
    pub blank_png_path: Option<String>,
    #[serde(default)]
    pub rnnoise_model_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub status: String, // "preparing" | "encoding" | "fallback" | "completed" | "cancelled" | "error"
    pub progress_pct: f64,
    pub speed: String,
    pub eta_sec: Option<f64>,
    pub encoder: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOutcome {
    pub output_path: String,
    pub encoder_used: String,
    pub fallback_notes: Vec<String>,
    pub elapsed_sec: f64,
}

pub struct ExportControl {
    cancelled: Arc<AtomicBool>,
    active_child: Mutex<Option<Arc<Mutex<Option<Child>>>>>,
}

impl Default for ExportControl {
    fn default() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
            active_child: Mutex::new(None),
        }
    }
}

impl ExportControl {
    pub fn reset(&self) {
        self.cancelled.store(false, Ordering::SeqCst);
        *self.active_child.lock().unwrap() = None;
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(child_arc) = self.active_child.lock().unwrap().as_ref() {
            if let Some(mut ch) = child_arc.lock().unwrap().take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }
}

pub fn aspect_fit_dimensions(src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> (u32, u32) {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return (dst_w.max(2), dst_h.max(2));
    }
    let src_ratio = src_w as f64 / src_h as f64;
    let dst_ratio = dst_w as f64 / dst_h as f64;
    let (mut w, mut h) = (dst_w as f64, dst_h as f64);
    if src_ratio > dst_ratio {
        h = w / src_ratio;
    } else {
        w = h * src_ratio;
    }
    let ew = ((w.round() as u32).max(2) / 2) * 2;
    let eh = ((h.round() as u32).max(2) / 2) * 2;
    (ew.max(2), eh.max(2))
}

pub fn build_atempo_chain(speed: f64) -> Vec<String> {
    let mut s = speed.clamp(0.125, 16.0);
    let mut parts = Vec::new();
    while s > 2.0 + 1e-6 {
        parts.push("atempo=2.0".to_string());
        s /= 2.0;
    }
    while s < 0.5 - 1e-6 {
        parts.push("atempo=0.5".to_string());
        s *= 2.0;
    }
    if (s - 1.0).abs() > 1e-4 {
        if (s - 2.0).abs() < 1e-4 {
            parts.push("atempo=2.0".to_string());
        } else if (s - 0.5).abs() < 1e-4 {
            parts.push("atempo=0.5".to_string());
        } else {
            parts.push(format!("atempo={s:.4}"));
        }
    }
    parts
}

pub fn compute_project_timeline_duration(project: &ProjectDocument) -> f64 {
    let mut max_end = 0.0f64;
    for tr in &project.tracks {
        for c in &tr.clips {
            let spd = if c.speed > 0.0 { c.speed } else { 1.0 };
            let end = c.start + (c.out - c.in_point) / spd;
            if end > max_end {
                max_end = end;
            }
        }
    }
    for cap in &project.captions {
        if cap.end > max_end {
            max_end = cap.end;
        }
    }
    max_end.max(0.1)
}

pub fn build_encoder_candidate_chain(
    working_encoders: &[String],
    preferred: Option<&str>,
) -> Vec<String> {
    let priority = ["h264_qsv", "h264_amf", "h264_nvenc", "h264_mf", "libopenh264"];
    let mut chain = Vec::new();
    let mut seen = HashSet::new();

    if let Some(pref) = preferred {
        if !pref.is_empty() && pref != "auto" && working_encoders.iter().any(|e| e == pref) {
            seen.insert(pref.to_string());
            chain.push(pref.to_string());
        }
    }

    for cand in priority {
        if working_encoders.iter().any(|e| e == cand) && seen.insert(cand.to_string()) {
            chain.push(cand.to_string());
        }
    }

    if chain.is_empty() {
        chain.push("libopenh264".to_string());
    }
    chain
}

pub fn build_video_encoder_args(encoder: &str, quality: &str, fps: u32, w: u32, h: u32) -> Vec<String> {
    let base_kbps = match quality {
        "high" => 12000,
        "compact" => 4000,
        _ => 8000,
    };
    let res_scale = ((w as f64 * h as f64) / (1920.0 * 1080.0)).clamp(0.4, 2.0);
    let fps_scale = if fps >= 50 { 1.35 } else { 1.0 };
    let target_kbps = ((base_kbps as f64 * res_scale * fps_scale).round() as u32).max(1500);
    let gop = fps.max(1).to_string();

    let mut args = vec!["-c:v".to_string(), encoder.to_string()];
    let pix_fmt = match encoder {
        "h264_qsv" => {
            // ICQ avoids QSV VBR macroblock starvation after static UI spans or mid-GOP scene cuts
            let icq = match quality {
                "high" => "18",
                "compact" => "25",
                _ => "21",
            };
            args.extend([
                "-preset".to_string(),
                "medium".to_string(),
                "-global_quality".to_string(),
                icq.to_string(),
                "-forced_idr".to_string(),
                "1".to_string(),
                "-g".to_string(),
                gop,
            ]);
            "nv12"
        }
        "h264_mf" => {
            let mf_q = match quality {
                "high" => "90",
                "compact" => "70",
                _ => "80",
            };
            args.extend([
                "-rate_control".to_string(),
                "quality".to_string(),
                "-quality".to_string(),
                mf_q.to_string(),
                "-g".to_string(),
                gop,
            ]);
            "nv12"
        }
        "h264_nvenc" => {
            let cq = match quality {
                "high" => "18",
                "compact" => "26",
                _ => "22",
            };
            args.extend([
                "-preset".to_string(),
                "p4".to_string(),
                "-rc".to_string(),
                "vbr".to_string(),
                "-cq".to_string(),
                cq.to_string(),
                "-b:v".to_string(),
                format!("{target_kbps}k"),
                "-maxrate".to_string(),
                format!("{}k", target_kbps * 2),
                "-bufsize".to_string(),
                format!("{}k", target_kbps * 2),
                "-g".to_string(),
                gop,
            ]);
            "yuv420p"
        }
        "h264_amf" => {
            let qvbr = match quality {
                "high" => "18",
                "compact" => "26",
                _ => "22",
            };
            args.extend([
                "-usage".to_string(),
                "high_quality".to_string(),
                "-quality".to_string(),
                "quality".to_string(),
                "-rc".to_string(),
                "qvbr".to_string(),
                "-qvbr_quality_level".to_string(),
                qvbr.to_string(),
                "-b:v".to_string(),
                format!("{target_kbps}k"),
                "-maxrate".to_string(),
                format!("{}k", target_kbps * 2),
                "-g".to_string(),
                gop,
            ]);
            "yuv420p"
        }
        "libopenh264" => {
            args.extend([
                "-profile".to_string(),
                "high".to_string(),
                "-coder".to_string(),
                "cabac".to_string(),
                "-rc_mode".to_string(),
                "bitrate".to_string(),
                "-b:v".to_string(),
                format!("{target_kbps}k"),
                "-maxrate".to_string(),
                format!("{}k", target_kbps * 2),
                "-g".to_string(),
                gop,
            ]);
            "yuv420p"
        }
        _ => {
            args.extend([
                "-b:v".to_string(),
                format!("{target_kbps}k"),
                "-g".to_string(),
                gop,
            ]);
            "yuv420p"
        }
    };
    args.extend(["-pix_fmt".to_string(), pix_fmt.to_string()]);
    args
}

pub struct BuiltFfmpegPlan {
    pub input_args: Vec<String>,
    pub filter_script: String,
    pub total_duration: f64,
    pub warnings: Vec<String>,
}

fn write_captions_ffconcat(
    temp_dir: &Path,
    segments: &[ExportCaptionSegment],
    blank_png: &str,
) -> Result<PathBuf, String> {
    let concat_path = temp_dir.join("captions.ffconcat");
    let mut text = String::from("ffconcat version 1.0\n");
    let mut last_file = blank_png.to_string();

    for seg in segments {
        let dur = (seg.end - seg.start).max(0.02);
        let chosen = seg.png_path.as_deref().unwrap_or(blank_png);
        let safe_p = chosen.replace('\\', "/").replace('\'', "\\'");
        text.push_str(&format!("file '{safe_p}'\n"));
        text.push_str(&format!("duration {dur:.4}\n"));
        last_file = safe_p;
    }
    // Repeat final file entry per ffmpeg ffconcat spec so last duration takes effect cleanly
    text.push_str(&format!("file '{last_file}'\n"));
    std::fs::write(&concat_path, text.as_bytes()).map_err(|e| format!("ffconcat write failed: {e}"))?;
    Ok(concat_path)
}

#[derive(Clone)]
struct ParsedKeyframe {
    time: f64,
    value: f64,
    easing: String,
}

fn extract_keyframes_for_prop(clip: &Clip, prop: &str) -> Vec<ParsedKeyframe> {
    let mut list: Vec<ParsedKeyframe> = clip
        .keyframes
        .iter()
        .filter(|v| v["prop"].as_str() == Some(prop))
        .filter_map(|v| {
            Some(ParsedKeyframe {
                time: v["time"].as_f64()?,
                value: v["value"].as_f64()?,
                easing: v["easing"].as_str().unwrap_or("linear").to_string(),
            })
        })
        .collect();
    list.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    list
}

/// Builds a pure FFmpeg timeline expression (using global `t`) with easing curves.
fn build_piecewise_ff_expr(
    keys: &[ParsedKeyframe],
    clip_start: f64,
    scale_mul: f64,
    _fallback: f64,
) -> Option<String> {
    if keys.is_empty() {
        return None;
    }
    if keys.len() == 1 {
        return Some(format!("{:.4}", keys[0].value * scale_mul));
    }
    // Nested if(lt(t, t_{i+1}), seg_i, ...)
    let mut expr = format!("{:.4}", keys[keys.len() - 1].value * scale_mul);
    for i in (0..keys.len() - 1).rev() {
        let a = &keys[i];
        let b = &keys[i + 1];
        let t0 = clip_start + a.time;
        let t1 = clip_start + b.time;
        let span = (t1 - t0).max(0.001);
        let v0 = a.value * scale_mul;
        let dv = (b.value - a.value) * scale_mul;
        let u = format!("clip((t-{t0:.4})/{span:.4},0,1)");
        let eased = match b.easing.as_str() {
            "ease-in" => format!("({u}*{u})"),
            "ease-out" => format!("(1-(1-{u})*(1-{u}))"),
            "ease-in-out" => format!("if(lt({u},0.5),2*{u}*{u},1-pow(-2*{u}+2,2)/2)"),
            _ => u,
        };
        let seg = format!("({v0:.4}+({dv:.4})*{eased})");
        expr = format!("if(lt(t,{t1:.4}),{seg},{expr})");
    }
    let first_t = clip_start + keys[0].time;
    Some(format!("if(lt(t,{first_t:.4}),{:.4},{expr})", keys[0].value * scale_mul))
}

fn clip_requires_rgba(clip: &Clip, is_text: bool) -> bool {
    if is_text
        || clip.transform.rotation.abs() > 0.05
        || clip.transform.opacity < 0.999
        || clip.fade_in > 0.005
        || clip.fade_out > 0.005
    {
        return true;
    }
    if let Some(tr_in) = clip.transition_in.as_ref() {
        let t_type = tr_in["type"].as_str().unwrap_or("none");
        let t_dur = tr_in["duration"].as_f64().unwrap_or(0.0);
        if t_dur > 0.01 && matches!(t_type, "cross-dissolve" | "zoom-in") {
            return true;
        }
    }
    if let Some(color) = clip.color.as_ref() {
        let brightness = color["brightness"].as_f64().unwrap_or(0.0);
        let contrast = color["contrast"].as_f64().unwrap_or(1.0);
        let temperature = color["temperature"].as_f64().unwrap_or(0.0);
        let vignette = color["vignette"].as_f64().unwrap_or(0.0);
        if brightness.abs() > 0.005
            || (contrast - 1.0).abs() > 0.005
            || temperature.abs() > 0.01
            || vignette > 0.01
        {
            return true;
        }
    }
    false
}

fn append_color_filters(chain: &mut Vec<String>, clip: &Clip) {
    let Some(color) = clip.color.as_ref() else {
        return;
    };
    let brightness = color["brightness"].as_f64().unwrap_or(0.0).clamp(-0.5, 0.5);
    let contrast = color["contrast"].as_f64().unwrap_or(1.0).clamp(0.2, 2.5);
    let saturation = color["saturation"].as_f64().unwrap_or(1.0).clamp(0.0, 2.5);
    let temperature = color["temperature"].as_f64().unwrap_or(0.0).clamp(-1.0, 1.0);
    let vignette = color["vignette"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0);

    if (saturation - 1.0).abs() > 0.005 {
        chain.push(format!("hue=s={saturation:.4}"));
    }
    if brightness.abs() > 0.005 || (contrast - 1.0).abs() > 0.005 {
        let b_mult = (1.0 + brightness).clamp(0.2, 2.0);
        let lut_c = format!("clip((val*{b_mult:.4}-128)*{contrast:.4}+128,0,255)");
        chain.push(format!(
            "lutrgb=r='{lut_c}':g='{lut_c}':b='{lut_c}':a='val'"
        ));
    }
    if temperature.abs() > 0.01 {
        let rm = (temperature * 0.22).clamp(-0.4, 0.4);
        let bm = (-rm).clamp(-0.4, 0.4);
        chain.push(format!("colorbalance=rm={rm:.3}:bm={bm:.3}"));
    }
    if vignette > 0.01 {
        let angle = (0.35 + vignette * 0.95).clamp(0.2, 1.5);
        chain.push(format!("vignette=angle={angle:.4}"));
    }
}

pub fn build_export_filter_plan(req: &ExportRequest, temp_dir: &Path) -> Result<BuiltFfmpegPlan, String> {
    let project = &req.project;
    let total_dur = compute_project_timeline_duration(project);
    let w = (req.width.max(16) / 2) * 2;
    let h = (req.height.max(16) / 2) * 2;
    let fps = req.fps.max(1);
    let mut warnings = Vec::new();

    let asset_map: HashMap<&str, &crate::project::Asset> =
        project.assets.iter().map(|a| (a.id.as_str(), a)).collect();
    let overlay_map: HashMap<&str, &str> = req
        .text_overlays
        .iter()
        .map(|o| (o.clip_id.as_str(), o.png_path.as_str()))
        .collect();

    // Order video tracks bottom-to-top (v1 then v2)
    let mut video_tracks: Vec<&Track> = project
        .tracks
        .iter()
        .filter(|t| t.kind == "video" && !t.muted)
        .collect();
    video_tracks.sort_by_key(|t| if t.id == "v1" { 0 } else { 1 });

    // Extract voiceover intervals on unmuted a2 for optional A1 ducking
    let duck_enabled = project
        .audio_mix
        .as_ref()
        .and_then(|m| m["duckingEnabled"].as_bool())
        .unwrap_or(false);
    let duck_db = project
        .audio_mix
        .as_ref()
        .and_then(|m| m["duckAmountDb"].as_f64())
        .unwrap_or(-10.0)
        .clamp(-36.0, 0.0);
    let duck_linear = 10f64.powf(duck_db / 20.0);

    let mut duck_windows: Vec<(f64, f64)> = Vec::new();
    if duck_enabled {
        if let Some(a2) = project.tracks.iter().find(|t| t.id == "a2" && !t.muted) {
            for c in &a2.clips {
                let dur = (c.out - c.in_point) / c.speed.max(0.05);
                duck_windows.push(((c.start - 0.12).max(0.0), c.start + dur + 0.12));
            }
        }
    }

    let mut input_args: Vec<String> = Vec::new();
    let mut next_input_idx = 0usize;

    struct ClipInputRef<'a> {
        track: &'a Track,
        clip: &'a Clip,
        input_idx: usize,
        has_video: bool,
        has_audio: bool,
        is_text: bool,
    }

    let mut media_video_refs: Vec<ClipInputRef> = Vec::new();
    let mut audio_refs: Vec<ClipInputRef> = Vec::new();

    // Helper to register inputs cleanly in track order
    for track in &video_tracks {
        for clip in &track.clips {
            let dur = (clip.out - clip.in_point) / clip.speed.max(0.05);
            if dur <= 0.01 {
                continue;
            }
            if clip.clip_type == "text" {
                if let Some(&png_path) = overlay_map.get(clip.id.as_str()) {
                    let png_fs = to_fs_path(png_path);
                    if png_fs.exists() {
                        input_args.extend([
                            "-framerate".into(),
                            fps.to_string(),
                            "-loop".into(),
                            "1".into(),
                            "-t".into(),
                            format!("{dur:.4}"),
                            "-i".into(),
                            to_ffmpeg_arg(&png_fs),
                        ]);
                        media_video_refs.push(ClipInputRef {
                            track,
                            clip,
                            input_idx: next_input_idx,
                            has_video: true,
                            has_audio: false,
                            is_text: true,
                        });
                        next_input_idx += 1;
                    }
                }
                continue;
            }

            let Some(asset) = asset_map.get(clip.asset_id.as_str()) else {
                warnings.push(format!("Skipped missing asset for clip {}", clip.id));
                continue;
            };
            let fs_src = to_fs_path(&asset.path);
            if !fs_src.exists() {
                warnings.push(format!("Skipped missing source file {}", asset.path));
                continue;
            }
            let src_span = (clip.out - clip.in_point).max(0.02);
            if asset.asset_type == "image" {
                input_args.extend([
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    fps.to_string(),
                    "-t".into(),
                    format!("{dur:.4}"),
                    "-i".into(),
                    to_ffmpeg_arg(&fs_src),
                ]);
            } else {
                input_args.extend([
                    "-ss".into(),
                    format!("{:.6}", clip.in_point.max(0.0)),
                    "-t".into(),
                    format!("{src_span:.6}"),
                    "-i".into(),
                    to_ffmpeg_arg(&fs_src),
                ]);
            }
            let muted_speed = clip.audio_pitch_mode.as_deref() == Some("mute");
            let r = ClipInputRef {
                track,
                clip,
                input_idx: next_input_idx,
                has_video: asset.asset_type != "audio",
                has_audio: !muted_speed && (asset.has_audio || asset.asset_type == "audio"),
                is_text: false,
            };
            if r.has_audio {
                audio_refs.push(ClipInputRef {
                    track,
                    clip,
                    input_idx: next_input_idx,
                    has_video: false,
                    has_audio: true,
                    is_text: false,
                });
            }
            if r.has_video {
                media_video_refs.push(r);
            }
            next_input_idx += 1;
        }
    }

    // Audio-only tracks (a1..a4)
    for track in project.tracks.iter().filter(|t| t.kind == "audio" && !t.muted) {
        for clip in &track.clips {
            if clip.audio_pitch_mode.as_deref() == Some("mute") {
                continue;
            }
            let dur = (clip.out - clip.in_point) / clip.speed.max(0.05);
            if dur <= 0.01 {
                continue;
            }
            let Some(asset) = asset_map.get(clip.asset_id.as_str()) else {
                continue;
            };
            if !asset.has_audio && asset.asset_type != "audio" {
                continue;
            }
            let fs_src = to_fs_path(&asset.path);
            if !fs_src.exists() {
                warnings.push(format!("Skipped missing audio source {}", asset.path));
                continue;
            }
            let src_span = (clip.out - clip.in_point).max(0.02);
            input_args.extend([
                "-ss".into(),
                format!("{:.6}", clip.in_point.max(0.0)),
                "-t".into(),
                format!("{src_span:.6}"),
                "-i".into(),
                to_ffmpeg_arg(&fs_src),
            ]);
            audio_refs.push(ClipInputRef {
                track,
                clip,
                input_idx: next_input_idx,
                has_video: false,
                has_audio: true,
                is_text: false,
            });
            next_input_idx += 1;
        }
    }

    // Optional Captions concat stream
    let caption_input_idx = if !req.caption_segments.is_empty() {
        if let Some(blank) = req.blank_png_path.as_deref() {
            let concat_path = write_captions_ffconcat(temp_dir, &req.caption_segments, blank)?;
            input_args.extend([
                "-f".into(),
                "concat".into(),
                "-safe".into(),
                "0".into(),
                "-i".into(),
                to_ffmpeg_arg(&concat_path),
            ]);
            Some(next_input_idx)
        } else {
            None
        }
    } else {
        None
    };

    let use_rgb_canvas = caption_input_idx.is_some()
        || media_video_refs
            .iter()
            .any(|item| clip_requires_rgba(item.clip, item.is_text));

    let mut filter_lines: Vec<String> = Vec::new();
    filter_lines.push(format!(
        "color=c=black:s={w}x{h}:r={fps}:d={total_dur:.6},format={}[v_0]",
        if use_rgb_canvas { "rgba" } else { "yuv420p" }
    ));
    let mut cur_v = "v_0".to_string();

    for (k, item) in media_video_refs.iter().enumerate() {
        let clip = item.clip;
        let speed = clip.speed.max(0.05);
        let dur = (clip.out - clip.in_point) / speed;
        let clip_end = clip.start + dur;
        let step_label = format!("v_clip_{k}");
        let next_v = format!("v_{}", k + 1);
        let is_image = !item.is_text
            && asset_map
                .get(clip.asset_id.as_str())
                .is_some_and(|a| a.asset_type == "image");

        let mut chain = Vec::new();
        chain.push("setpts=PTS-STARTPTS".to_string());
        if clip.reversed && !item.is_text {
            chain.push("reverse".to_string());
            chain.push("setpts=PTS-STARTPTS".to_string());
        }
        if !item.is_text && (speed - 1.0).abs() > 1e-4 {
            chain.push(format!("setpts=PTS/{speed:.6}"));
        }
        chain.push(format!("fps={fps}:round=near"));
        if !item.is_text && !is_image {
            // Guard VFR tail gaps so last frame clones cleanly up to clip end instead of flashing black
            chain.push(format!(
                "tpad=stop_mode=clone:stop_duration=0.35,trim=start=0:duration={dur:.6},setpts=PTS-STARTPTS"
            ));
        }

        if item.is_text {
            chain.push(format!(
                "scale={w}:{h}:flags=lanczos+accurate_rnd+full_chroma_int,setsar=1,format=rgba"
            ));
        } else if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            let tr = &clip.transform;
            let cl = tr.crop_left.clamp(0.0, 0.45);
            let cr = tr.crop_right.clamp(0.0, 0.45);
            let ct = tr.crop_top.clamp(0.0, 0.45);
            let cb = tr.crop_bottom.clamp(0.0, 0.45);
            let crop_w = (1.0 - cl - cr).max(0.05);
            let crop_h = (1.0 - ct - cb).max(0.05);
            if cl > 0.001 || cr > 0.001 || ct > 0.001 || cb > 0.001 {
                chain.push(format!(
                    "crop=iw*{crop_w:.4}:ih*{crop_h:.4}:iw*{cl:.4}:ih*{ct:.4}"
                ));
            }
            let eff_w = ((asset.width as f64 * crop_w).round() as u32).max(2);
            let eff_h = ((asset.height as f64 * crop_h).round() as u32).max(2);
            let (fit_w, fit_h) = aspect_fit_dimensions(eff_w, eff_h, w, h);

            if tr.flip_h || tr.scale_x < 0.0 {
                chain.push("hflip".to_string());
            }
            if tr.flip_v || tr.scale_y < 0.0 {
                chain.push("vflip".to_string());
            }
            let sx_keys = extract_keyframes_for_prop(clip, "scaleX");
            let avg_sx = if sx_keys.is_empty() { tr.scale_x.abs() } else { tr.scale_x.abs() };
            let sy_keys = extract_keyframes_for_prop(clip, "scaleY");
            let avg_sy = if sy_keys.is_empty() { tr.scale_y.abs() } else { tr.scale_y.abs() };
            let sw = ((fit_w as f64 * avg_sx).round() as u32).max(2);
            let sh = ((fit_h as f64 * avg_sy).round() as u32).max(2);
            let even_sw = (sw / 2) * 2;
            let even_sh = (sh / 2) * 2;
            chain.push(format!(
                "scale={}:{}:flags=lanczos+accurate_rnd+full_chroma_int,setsar=1",
                even_sw.max(2),
                even_sh.max(2)
            ));
            chain.push(format!(
                "format={}",
                if use_rgb_canvas { "rgba" } else { "yuv420p" }
            ));

            append_color_filters(&mut chain, clip);

            if tr.rotation.abs() > 0.05 {
                let rad = tr.rotation.to_radians();
                chain.push(format!("rotate={rad:.6}:ow=rotw({rad:.6}):oh=roth({rad:.6}):c=black@0"));
            }
            if tr.opacity < 0.999 {
                chain.push(format!("colorchannelmixer=aa={:.4}", tr.opacity.clamp(0.0, 1.0)));
            }
        }

        // Transition entrance effects
        let mut trans_ox_prefix = String::new();
        if let Some(tr_in) = clip.transition_in.as_ref() {
            let t_type = tr_in["type"].as_str().unwrap_or("none");
            let t_dur = tr_in["duration"].as_f64().unwrap_or(0.0).clamp(0.0, dur * 0.95);
            if t_dur > 0.01 && t_type != "none" {
                match t_type {
                    "cross-dissolve" | "zoom-in" => {
                        chain.push(format!("fade=t=in:st=0:d={t_dur:.4}:alpha=1"));
                    }
                    "fade-black" => {
                        chain.push(format!("fade=t=in:st=0:d={t_dur:.4}"));
                    }
                    "slide-left" => {
                        trans_ox_prefix = format!(
                            "+if(lt(t-{:.4},{t_dur:.4}),(1-(t-{:.4})/{t_dur:.4})*{w},0)",
                            clip.start, clip.start
                        );
                    }
                    "slide-right" => {
                        trans_ox_prefix = format!(
                            "-if(lt(t-{:.4},{t_dur:.4}),(1-(t-{:.4})/{t_dur:.4})*{w},0)",
                            clip.start, clip.start
                        );
                    }
                    _ => {}
                }
            }
        }

        if clip.fade_in > 0.005 {
            chain.push(format!("fade=t=in:st=0:d={:.4}:alpha=1", clip.fade_in));
        }
        if clip.fade_out > 0.005 {
            let fo_st = (dur - clip.fade_out).max(0.0);
            chain.push(format!("fade=t=out:st={fo_st:.4}:d={:.4}:alpha=1", clip.fade_out));
        }
        chain.push(format!("setpts=PTS+{:.6}/TB", clip.start));

        filter_lines.push(format!("[{}:v]{}[{step_label}]", item.input_idx, chain.join(",")));

        let proj_w = project.settings.width.max(1) as f64;
        let proj_h = project.settings.height.max(1) as f64;
        let x_scale = w as f64 / proj_w;
        let y_scale = h as f64 / proj_h;

        let x_keys = extract_keyframes_for_prop(clip, "x");
        let y_keys = extract_keyframes_for_prop(clip, "y");

        let (ox, oy) = if item.is_text {
            ("0".to_string(), "0".to_string())
        } else {
            let x_expr = build_piecewise_ff_expr(&x_keys, clip.start, x_scale, clip.transform.x * x_scale)
                .unwrap_or_else(|| format!("{:.2}", clip.transform.x * x_scale));
            let y_expr = build_piecewise_ff_expr(&y_keys, clip.start, y_scale, clip.transform.y * y_scale)
                .unwrap_or_else(|| format!("{:.2}", clip.transform.y * y_scale));
            (
                format!("'(W-w)/2+({x_expr}){trans_ox_prefix}'"),
                format!("'(H-h)/2+({y_expr})'"),
            )
        };

        let overlay_fmt = if use_rgb_canvas { "rgb" } else { "yuv420" };
        filter_lines.push(format!(
            "[{cur_v}][{step_label}]overlay=x={ox}:y={oy}:enable='between(t,{:.6},{:.6})':eof_action=pass:format={overlay_fmt}[{next_v}]",
            clip.start, clip_end
        ));
        cur_v = next_v;
    }

    if let Some(c_idx) = caption_input_idx {
        let cap_chain = format!(
            "[{c_idx}:v]scale={w}:{h}:flags=lanczos+accurate_rnd+full_chroma_int,setsar=1,fps={fps},format=rgba[v_caps]"
        );
        filter_lines.push(cap_chain);
        filter_lines.push(format!(
            "[{cur_v}][v_caps]overlay=0:0:eof_action=pass:format=rgb[v_pre_fmt]"
        ));
        cur_v = "v_pre_fmt".to_string();
    }

    if use_rgb_canvas {
        filter_lines.push(format!(
            "[{cur_v}]scale=flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p[vout]"
        ));
    } else {
        filter_lines.push(format!("[{cur_v}]format=yuv420p[vout]"));
    }

    // Audio mix graph
    filter_lines.push(format!(
        "anullsrc=r=48000:cl=stereo:d={total_dur:.6}[a_base]"
    ));
    let mut audio_mix_labels = vec!["[a_base]".to_string()];

    for (k, item) in audio_refs.iter().enumerate() {
        let clip = item.clip;
        let speed = clip.speed.max(0.05);
        let dur = (clip.out - clip.in_point) / speed;
        let a_label = format!("a_clip_{k}");

        let mut achain = vec![
            "aresample=48000".to_string(),
            "aformat=sample_fmts=fltp:channel_layouts=stereo".to_string(),
            "asetpts=PTS-STARTPTS".to_string(),
        ];
        if clip.denoise {
            if let Some(ref mpath) = req.rnnoise_model_path {
                if let Some(fname) = Path::new(mpath).file_name() {
                    achain.push(format!("arnndn=m={}:mix=0.88", fname.to_string_lossy()));
                } else {
                    achain.push("afftdn=nf=-25".to_string());
                }
            } else {
                achain.push("afftdn=nf=-25".to_string());
            }
        }
        if clip.reversed {
            achain.push("areverse".to_string());
            achain.push("asetpts=PTS-STARTPTS".to_string());
        }
        if (speed - 1.0).abs() > 1e-4 {
            achain.extend(build_atempo_chain(speed));
        }

        let base_vol = (item.track.volume.max(0.0) * clip.volume.max(0.0)).clamp(0.0, 4.0);
        let vol_keys = extract_keyframes_for_prop(clip, "volume");
        if let Some(vol_expr) = build_piecewise_ff_expr(
            &vol_keys,
            0.0, // applied before adelay, so local time t in [0..dur]
            item.track.volume.max(0.0),
            base_vol,
        ) {
            achain.push(format!("volume='{vol_expr}':eval=frame"));
        } else if (base_vol - 1.0).abs() > 1e-4 {
            achain.push(format!("volume={base_vol:.4}"));
        }

        if clip.fade_in > 0.005 {
            achain.push(format!("afade=t=in:st=0:d={:.4}", clip.fade_in));
        }
        if clip.fade_out > 0.005 {
            let fo_st = (dur - clip.fade_out).max(0.0);
            achain.push(format!("afade=t=out:st={fo_st:.4}:d={:.4}", clip.fade_out));
        }

        let delay_ms = (clip.start * 1000.0).round() as u64;
        if delay_ms > 0 {
            achain.push(format!("adelay={delay_ms}|{delay_ms}"));
        }

        // Track A1 ducking expression in timeline time
        if item.track.id == "a1" && !duck_windows.is_empty() {
            let conds: Vec<String> = duck_windows
                .iter()
                .map(|(s, e)| format!("between(t,{s:.3},{e:.3})"))
                .collect();
            achain.push(format!(
                "volume='if({}, {duck_linear:.4}, 1)':eval=frame",
                conds.join("+")
            ));
        }

        filter_lines.push(format!("[{}:a]{}[{a_label}]", item.input_idx, achain.join(",")));
        audio_mix_labels.push(format!("[{a_label}]"));
    }

    let limiter_on = project
        .audio_mix
        .as_ref()
        .and_then(|m| m["limiterEnabled"].as_bool())
        .unwrap_or(true);

    if audio_mix_labels.len() == 1 {
        filter_lines.push("[a_base]acopy[aout]".to_string());
    } else if limiter_on {
        filter_lines.push(format!(
            "{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[a_mixed]",
            audio_mix_labels.join(""),
            audio_mix_labels.len()
        ));
        filter_lines.push(
            "[a_mixed]acompressor=threshold=-1.5dB:ratio=20:attack=2:release=80:makeup=1[aout]"
                .to_string(),
        );
    } else {
        filter_lines.push(format!(
            "{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[aout]",
            audio_mix_labels.join(""),
            audio_mix_labels.len()
        ));
    }

    let filter_script = filter_lines.join(";\n");
    Ok(BuiltFfmpegPlan {
        input_args,
        filter_script,
        total_duration: total_dur,
        warnings,
    })
}

/// Normalizes user-provided output paths:
/// - Strips whitespace and surrounding quotes.
/// - If pointing to an existing directory (e.g. `D:\Download`) or ending with a separator,
///   appends `<safe project name>.mp4` inside that directory.
/// - Ensures a `.mp4` file extension is present.
pub fn resolve_export_output_path(
    raw_output_path: &str,
    project_name: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_output_path.trim();
    let cleaned = if (trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
    {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };

    if cleaned.is_empty() {
        return Err("Output file path is empty. Choose a destination .mp4 path or folder.".into());
    }

    let ends_with_sep = cleaned.ends_with('\\') || cleaned.ends_with('/');
    let stem = safe_filename(if project_name.trim().is_empty() {
        "export"
    } else {
        project_name
    });
    let fs_initial = to_fs_path(cleaned);

    let final_raw = if ends_with_sep || fs_initial.is_dir() {
        let sep_trimmed = cleaned.trim_end_matches(['\\', '/']);
        if sep_trimmed.is_empty() {
            format!("/{stem}.mp4")
        } else if sep_trimmed.ends_with(':') {
            format!("{sep_trimmed}\\{stem}.mp4")
        } else {
            to_ffmpeg_arg(&fs_initial.join(format!("{stem}.mp4")))
        }
    } else if !cleaned.to_ascii_lowercase().ends_with(".mp4") {
        let base = cleaned.trim_end_matches('.');
        if base.is_empty() {
            format!("{stem}.mp4")
        } else {
            format!("{base}.mp4")
        }
    } else {
        to_ffmpeg_arg(&fs_initial)
    };

    Ok(to_fs_path(&final_raw))
}

pub fn run_export_blocking(
    app: Option<&AppHandle>,
    ffmpeg_path: &Path,
    working_encoders: &[String],
    control: &ExportControl,
    req: &ExportRequest,
) -> Result<ExportOutcome, String> {
    control.reset();
    let temp_dir = to_fs_path(&req.temp_dir);
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("Export temp dir error: {e}"))?;

    let out_fs = resolve_export_output_path(&req.output_path, &req.project.settings.name)?;
    let resolved_output_str = to_ffmpeg_arg(&out_fs);
    if let Some(parent) = out_fs.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Output folder error: {e}"))?;
        }
    }
    if out_fs.is_dir() {
        return Err(format!(
            "Output path '{resolved_output_str}' is a directory, not an MP4 file."
        ));
    }

    let plan = build_export_filter_plan(req, &temp_dir)?;
    let filter_script_path = temp_dir.join("filter_graph.txt");
    std::fs::write(&filter_script_path, plan.filter_script.as_bytes())
        .map_err(|e| format!("Failed writing filter script: {e}"))?;

    let chain = build_encoder_candidate_chain(
        working_encoders,
        req.preferred_encoder.as_deref(),
    );

    let overall_start = Instant::now();
    let mut fallback_notes = plan.warnings;
    let total_us = (plan.total_duration * 1_000_000.0).max(1000.0);

    for (idx, enc) in chain.iter().enumerate() {
        if control.cancelled.load(Ordering::SeqCst) {
            return Err("Export cancelled".to_string());
        }

        if let Some(a) = app {
            let _ = a.emit(
                "export-progress",
                ExportProgressEvent {
                    status: if idx == 0 { "encoding".into() } else { "fallback".into() },
                    progress_pct: 0.0,
                    speed: "".into(),
                    eta_sec: None,
                    encoder: enc.clone(),
                    message: if idx > 0 {
                        Some(format!("Retrying with fallback encoder {enc}"))
                    } else {
                        Some(format!("Encoding with {enc}"))
                    },
                },
            );
        }

        let mut cmd = new_cmd(ffmpeg_path);
        if let Some(ref mpath) = req.rnnoise_model_path {
            if let Some(dir) = Path::new(mpath).parent() {
                cmd.current_dir(dir);
            }
        }
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
        for arg in &plan.input_args {
            cmd.arg(arg);
        }
        cmd.args([
            "-filter_complex_script",
            &to_ffmpeg_arg(&filter_script_path),
            "-map",
            "[vout]",
            "-map",
            "[aout]",
        ]);
        for arg in build_video_encoder_args(enc, &req.quality, req.fps, req.width, req.height) {
            cmd.arg(arg);
        }
        cmd.args([
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-fps_mode",
            "cfr",
            "-movflags",
            "+faststart",
            "-t",
            &format!("{:.6}", plan.total_duration),
            "-progress",
            "pipe:1",
            "-nostats",
            "-f",
            "mp4",
        ])
        .arg(&resolved_output_str)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed launching ffmpeg with {enc}: {e}"))?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let err_handle = std::thread::spawn(move || {
            let mut s = String::new();
            if let Some(er) = stderr {
                let _ = std::io::Read::read_to_string(&mut BufReader::new(er), &mut s);
            }
            s
        });

        let child_arc = Arc::new(Mutex::new(Some(child)));
        *control.active_child.lock().unwrap() = Some(Arc::clone(&child_arc));

        let attempt_start = Instant::now();
        let mut last_pct = 0.0f64;
        let mut cur_speed = String::new();

        if let Some(out_pipe) = stdout {
            let reader = BufReader::new(out_pipe);
            for line in reader.lines().map_while(Result::ok) {
                if control.cancelled.load(Ordering::SeqCst) {
                    break;
                }
                if let Some(val) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = val.trim().parse::<f64>() {
                        last_pct = ((us / total_us) * 100.0).clamp(0.0, 99.5);
                    }
                } else if let Some(spd) = line.strip_prefix("speed=") {
                    cur_speed = spd.trim().to_string();
                } else if line == "progress=continue" || line == "progress=end" {
                    let pct = if line == "progress=end" { 100.0 } else { last_pct };
                    let eta = if pct > 1.0 && pct < 100.0 {
                        let elapsed = attempt_start.elapsed().as_secs_f64();
                        Some(((elapsed / pct) * (100.0 - pct)).max(0.0))
                    } else {
                        None
                    };
                    if let Some(a) = app {
                        let _ = a.emit(
                            "export-progress",
                            ExportProgressEvent {
                                status: "encoding".into(),
                                progress_pct: pct,
                                speed: cur_speed.clone(),
                                eta_sec: eta,
                                encoder: enc.clone(),
                                message: None,
                            },
                        );
                    }
                }
            }
        }

        let status_res = child_arc.lock().unwrap().take().map(|mut c| c.wait());
        let stderr_txt = err_handle.join().unwrap_or_default();

        if control.cancelled.load(Ordering::SeqCst) {
            let _ = std::fs::remove_file(&out_fs);
            if let Some(a) = app {
                let _ = a.emit(
                    "export-progress",
                    ExportProgressEvent {
                        status: "cancelled".into(),
                        progress_pct: 0.0,
                        speed: "".into(),
                        eta_sec: None,
                        encoder: enc.clone(),
                        message: Some("Export cancelled by user".into()),
                    },
                );
            }
            return Err("Export cancelled".to_string());
        }

        let ok = matches!(status_res, Some(Ok(st)) if st.success())
            && out_fs.exists()
            && std::fs::metadata(&out_fs).map(|m| m.len()).unwrap_or(0) > 1000;

        if ok {
            let _ = std::fs::remove_dir_all(&temp_dir);
            if let Some(a) = app {
                let _ = a.emit(
                    "export-progress",
                    ExportProgressEvent {
                        status: "completed".into(),
                        progress_pct: 100.0,
                        speed: cur_speed,
                        eta_sec: Some(0.0),
                        encoder: enc.clone(),
                        message: Some(format!("Exported cleanly using {enc}")),
                    },
                );
            }
            return Ok(ExportOutcome {
                output_path: resolved_output_str.clone(),
                encoder_used: enc.clone(),
                fallback_notes,
                elapsed_sec: overall_start.elapsed().as_secs_f64(),
            });
        }

        let mut tail: Vec<&str> = stderr_txt
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .rev()
            .take(3)
            .collect();
        tail.reverse();
        let err_snip = if tail.is_empty() {
            "Unknown error".to_string()
        } else {
            tail.join(" | ")
        };
        fallback_notes.push(format!("Encoder {enc} failed ({err_snip}); trying next encoder."));
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
    let summary = fallback_notes.join(" | ");
    if let Some(a) = app {
        let _ = a.emit(
            "export-progress",
            ExportProgressEvent {
                status: "error".into(),
                progress_pct: 0.0,
                speed: "".into(),
                eta_sec: None,
                encoder: "".into(),
                message: Some(summary.clone()),
            },
        );
    }
    Err(format!("All video encoders failed: {summary}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{Asset, ClipTransform, ProjectSettings};

    #[test]
    fn builds_encoder_fallback_chain_with_priority_order() {
        let working = vec![
            "h264_mf".to_string(),
            "libopenh264".to_string(),
            "h264_qsv".to_string(),
        ];
        assert_eq!(
            build_encoder_candidate_chain(&working, None),
            vec!["h264_qsv", "h264_mf", "libopenh264"]
        );
        assert_eq!(
            build_encoder_candidate_chain(&working, Some("h264_mf")),
            vec!["h264_mf", "h264_qsv", "libopenh264"]
        );
    }

    #[test]
    fn chains_atempo_filters_across_wide_speed_ranges() {
        assert_eq!(build_atempo_chain(4.0), vec!["atempo=2.0", "atempo=2.0"]);
        assert_eq!(build_atempo_chain(0.25), vec!["atempo=0.5", "atempo=0.5"]);
        assert!(build_atempo_chain(1.0).is_empty());
    }

    #[test]
    fn builds_filter_graph_and_exports_with_hindi_output_path() {
        let bin_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let ffmpeg = bin_dir.join("ffmpeg-x86_64-pc-windows-msvc.exe");
        let ffprobe = bin_dir.join("ffprobe-x86_64-pc-windows-msvc.exe");
        if !ffmpeg.exists() || !ffprobe.exists() {
            return;
        }

        let dir = std::env::temp_dir().join(format!("ve_export_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let src = dir.join("इनपुट क्लिप.mp4");
        let gen = new_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2",
                "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2",
                "-c:v", "libopenh264", "-b:v", "800k",
                "-c:a", "aac",
            ])
            .arg(&src)
            .output()
            .unwrap();
        assert!(gen.status.success());

        let doc = ProjectDocument {
            version: 2,
            id: "p_exp".into(),
            created_at: "2026-12-09T00:00:00Z".into(),
            updated_at: "2026-12-09T00:00:00Z".into(),
            settings: ProjectSettings {
                name: "Test Export".into(),
                preset: "9:16".into(),
                width: 1080,
                height: 1920,
                fps: 30,
            },
            assets: vec![Asset {
                id: "a1".into(),
                name: "इनपुट क्लिप.mp4".into(),
                path: src.to_string_lossy().to_string(),
                asset_type: "video".into(),
                duration: 2.0,
                width: 640,
                height: 360,
                fps: 30.0,
                is_vfr: false,
                has_audio: true,
                proxy_path: None,
                proxy_status: "ready".into(),
                hash: "h1".into(),
            }],
            tracks: vec![
                Track { id: "v2".into(), name: "Video 2".into(), kind: "video".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track {
                    id: "v1".into(),
                    name: "Video 1".into(),
                    kind: "video".into(),
                    muted: false,
                    locked: false,
                    volume: 1.0,
                    clips: vec![Clip {
                        id: "c1".into(),
                        asset_id: "a1".into(),
                        clip_type: "media".into(),
                        text_data: None,
                        fade_in: 0.2,
                        fade_out: 0.2,
                        in_point: 0.0,
                        out: 2.0,
                        start: 0.5, // 0.5s opening black gap!
                        speed: 1.0,
                        volume: 0.9,
                        transform: ClipTransform { x: 0.0, y: 0.0, scale_x: 1.0, scale_y: 1.0, rotation: 0.0, opacity: 1.0, crop_top: 0.0, crop_right: 0.0, crop_bottom: 0.0, crop_left: 0.0, flip_h: false, flip_v: false },
                        transition_in: None,
                        color: None,
                        reversed: false,
                        audio_pitch_mode: None,
                        denoise: false,
                        keyframes: vec![],
                        effects: vec![],
                    }],
                },
                Track { id: "a1".into(), name: "Audio 1".into(), kind: "audio".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "a2".into(), name: "Audio 2".into(), kind: "audio".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
            ],
            markers: vec![],
            captions: vec![],
            caption_style: None,
            audio_mix: Some(serde_json::json!({ "limiterEnabled": true, "duckingEnabled": false, "duckAmountDb": -10 })),
        };

        let out_mp4 = dir.join("निर्यात आउटपुट.mp4");
        let work_dir = dir.join("work");
        let req = ExportRequest {
            project: doc.clone(),
            width: 540,
            height: 960,
            fps: 30,
            quality: "compact".into(),
            output_path: out_mp4.to_string_lossy().to_string(),
            preferred_encoder: Some("h264_nvenc".into()),
            temp_dir: work_dir.to_string_lossy().to_string(),
            text_overlays: vec![],
            caption_segments: vec![],
            blank_png_path: None,
            rnnoise_model_path: None,
        };

        let ctrl = ExportControl::default();
        let outcome = run_export_blocking(
            None,
            &ffmpeg,
            &["h264_nvenc".into(), "libopenh264".into()],
            &ctrl,
            &req,
        )
        .unwrap();
        assert_eq!(outcome.encoder_used, "libopenh264");
        assert!(out_mp4.exists());

        // Verify automatic runtime fallback when h264_nvenc failed on iGPU-only laptop
        assert!(outcome.fallback_notes.iter().any(|n| n.contains("h264_nvenc")));

        let probe = new_cmd(&ffprobe)
            .args(["-v", "error", "-show_entries", "stream=width,height,codec_type", "-of", "json"])
            .arg(&out_mp4)
            .output()
            .unwrap();
        let meta: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
        let streams = meta["streams"].as_array().unwrap();
        let v_stream = streams.iter().find(|s| s["codec_type"] == "video").unwrap();
        assert!(streams.iter().any(|s| s["codec_type"] == "audio"));
        assert_eq!(v_stream["width"], 540);
        assert_eq!(v_stream["height"], 960);

        // Export vs Preview frame regression check: opening gap t=0.2s must be black; t=1.2s must show content
        let gap_rgb = new_cmd(&ffmpeg)
            .args(["-y", "-hide_banner", "-loglevel", "error", "-ss", "0.2", "-i"])
            .arg(&out_mp4)
            .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .output()
            .unwrap()
            .stdout;
        assert!(gap_rgb.len() >= 540 * 960 * 3);
        let gap_max = gap_rgb.iter().copied().max().unwrap_or(255);
        assert!(gap_max <= 18, "opening gap should be black, max channel={gap_max}");

        let content_rgb = new_cmd(&ffmpeg)
            .args(["-y", "-hide_banner", "-loglevel", "error", "-ss", "1.2", "-i"])
            .arg(&out_mp4)
            .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .output()
            .unwrap()
            .stdout;
        let content_max = content_rgb.iter().copied().max().unwrap_or(0);
        assert!(content_max >= 120, "clip content should be vivid, max channel={content_max}");

        // Verify Phase 2 filtergraph export (crop, hflip, vivid color, reverse, transition, keyframes)
        let mut p2_doc = doc.clone();
        if let Some(c) = p2_doc.tracks[1].clips.first_mut() {
            c.reversed = true;
            c.transform.crop_left = 0.1;
            c.transform.crop_right = 0.1;
            c.transform.flip_h = true;
            c.transition_in = Some(serde_json::json!({ "type": "cross-dissolve", "duration": 0.3 }));
            c.color = Some(serde_json::json!({ "preset": "vivid", "brightness": 0.05, "contrast": 1.15, "saturation": 1.25, "temperature": 0.1, "vignette": 0.2 }));
            c.keyframes = vec![
                serde_json::json!({ "id": "k1", "prop": "x", "time": 0.0, "value": -40.0, "easing": "linear" }),
                serde_json::json!({ "id": "k2", "prop": "x", "time": 1.5, "value": 40.0, "easing": "ease-in-out" }),
            ];
        }
        let out_p2 = dir.join("phase2_fx_export.mp4");
        let req_p2 = ExportRequest {
            project: p2_doc,
            width: 540,
            height: 960,
            fps: 30,
            quality: "compact".into(),
            output_path: out_p2.to_string_lossy().to_string(),
            preferred_encoder: Some("libopenh264".into()),
            temp_dir: dir.join("work2").to_string_lossy().to_string(),
            text_overlays: vec![],
            caption_segments: vec![],
            blank_png_path: None,
            rnnoise_model_path: None,
        };
        let p2_res = run_export_blocking(None, &ffmpeg, &["libopenh264".into()], &ctrl, &req_p2).unwrap();
        assert_eq!(p2_res.encoder_used, "libopenh264");
        assert!(out_p2.exists());

        // Verify folder-only destination (e.g. user entering "D:\Download") auto-resolves to <project>.mp4 cleanly
        let folder_dest = dir.join("DownloadFolder");
        std::fs::create_dir_all(&folder_dest).unwrap();
        let req_folder = ExportRequest {
            project: doc.clone(),
            width: 540,
            height: 960,
            fps: 30,
            quality: "compact".into(),
            output_path: folder_dest.to_string_lossy().to_string(),
            preferred_encoder: Some("libopenh264".into()),
            temp_dir: dir.join("work_folder").to_string_lossy().to_string(),
            text_overlays: vec![],
            caption_segments: vec![],
            blank_png_path: None,
            rnnoise_model_path: None,
        };
        let folder_res =
            run_export_blocking(None, &ffmpeg, &["libopenh264".into()], &ctrl, &req_folder).unwrap();
        let expected_file = folder_dest.join("Test Export.mp4");
        assert!(expected_file.exists(), "expected folder export at {:?}", expected_file);
        assert!(folder_res.output_path.ends_with("Test Export.mp4"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_folder_and_extensionless_export_paths() {
        let dir = std::env::temp_dir().join(format!("ve_path_resolve_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let from_dir = resolve_export_output_path(&dir.to_string_lossy(), "My Reel").unwrap();
        assert_eq!(from_dir, dir.join("My Reel.mp4"));

        let from_slash = resolve_export_output_path(r"D:\Download\", "Untitled Project").unwrap();
        assert_eq!(from_slash, PathBuf::from(r"D:\Download\Untitled Project.mp4"));

        let from_no_ext = resolve_export_output_path(r"D:\Download\my_cut", "Ignored").unwrap();
        assert_eq!(from_no_ext, PathBuf::from(r"D:\Download\my_cut.mp4"));

        let from_quoted = resolve_export_output_path(r#""D:\Download\clip.mp4""#, "Ignored").unwrap();
        assert_eq!(from_quoted, PathBuf::from(r"D:\Download\clip.mp4"));

        assert!(resolve_export_output_path("   ", "Proj").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn encoder_args_use_icq_quality_and_direct_yuv_pipeline() {
        let qsv_high = build_video_encoder_args("h264_qsv", "high", 60, 1920, 1080);
        assert!(qsv_high.windows(2).any(|w| w == ["-preset", "medium"]));
        assert!(qsv_high.windows(2).any(|w| w == ["-global_quality", "18"]));
        assert!(qsv_high.windows(2).any(|w| w == ["-forced_idr", "1"]));
        assert!(qsv_high.windows(2).any(|w| w == ["-pix_fmt", "nv12"]));
        assert!(!qsv_high.iter().any(|a| a == "-look_ahead"));

        let mf_std = build_video_encoder_args("h264_mf", "standard", 30, 1920, 1080);
        assert!(mf_std.windows(2).any(|w| w == ["-rate_control", "quality"]));
        assert!(mf_std.windows(2).any(|w| w == ["-quality", "80"]));
        assert!(mf_std.windows(2).any(|w| w == ["-pix_fmt", "nv12"]));

        let oh_std = build_video_encoder_args("libopenh264", "standard", 30, 1920, 1080);
        assert!(oh_std.windows(2).any(|w| w == ["-profile", "high"]));
        assert!(oh_std.windows(2).any(|w| w == ["-coder", "cabac"]));
        assert!(oh_std.windows(2).any(|w| w == ["-rc_mode", "bitrate"]));
    }

    #[test]
    fn opaque_filter_plan_skips_rgba_roundtrip_and_uses_lanczos() {
        let dir = std::env::temp_dir().join(format!("ve_filter_plan_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let fake_src = dir.join("clip.webm");
        std::fs::write(&fake_src, b"dummy").unwrap();

        let doc = ProjectDocument {
            version: 2,
            id: "p_filt".into(),
            created_at: "2026-12-11T00:00:00Z".into(),
            updated_at: "2026-12-11T00:00:00Z".into(),
            settings: ProjectSettings {
                name: "Filter Check".into(),
                preset: "16:9".into(),
                width: 1920,
                height: 1080,
                fps: 60,
            },
            assets: vec![Asset {
                id: "a1".into(),
                name: "clip.webm".into(),
                path: fake_src.to_string_lossy().to_string(),
                asset_type: "video".into(),
                duration: 6.0,
                width: 1920,
                height: 1080,
                fps: 15.47,
                is_vfr: true,
                has_audio: true,
                proxy_path: None,
                proxy_status: "ready".into(),
                hash: "h1".into(),
            }],
            tracks: vec![Track {
                id: "v1".into(),
                name: "Video 1".into(),
                kind: "video".into(),
                muted: false,
                locked: false,
                volume: 1.0,
                clips: vec![Clip {
                    id: "c1".into(),
                    asset_id: "a1".into(),
                    clip_type: "media".into(),
                    text_data: None,
                    fade_in: 0.0,
                    fade_out: 0.0,
                    in_point: 1.35,
                    out: 4.5,
                    start: 0.0,
                    speed: 1.0,
                    volume: 1.0,
                    transform: ClipTransform {
                        x: 0.0,
                        y: 0.0,
                        scale_x: 1.0,
                        scale_y: 1.0,
                        rotation: 0.0,
                        opacity: 1.0,
                        crop_top: 0.0,
                        crop_right: 0.0,
                        crop_bottom: 0.0,
                        crop_left: 0.0,
                        flip_h: false,
                        flip_v: false,
                    },
                    transition_in: None,
                    color: None,
                    reversed: false,
                    audio_pitch_mode: None,
                    denoise: false,
                    keyframes: vec![],
                    effects: vec![],
                }],
            }],
            markers: vec![],
            captions: vec![],
            caption_style: None,
            audio_mix: None,
        };

        let req = ExportRequest {
            project: doc,
            width: 1920,
            height: 1080,
            fps: 60,
            quality: "high".into(),
            output_path: dir.join("out.mp4").to_string_lossy().to_string(),
            preferred_encoder: None,
            temp_dir: dir.join("tmp").to_string_lossy().to_string(),
            text_overlays: vec![],
            caption_segments: vec![],
            blank_png_path: None,
            rnnoise_model_path: None,
        };

        let plan = build_export_filter_plan(&req, &dir).unwrap();
        assert!(!plan.filter_script.contains("format=rgba"));
        assert!(plan.filter_script.contains("flags=lanczos+accurate_rnd+full_chroma_int"));
        assert!(plan.filter_script.contains("tpad=stop_mode=clone"));
        assert!(plan.filter_script.contains("format=yuv420"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn exports_vfr_midgop_cuts_with_high_ssim_fidelity() {
        let bin_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let ffmpeg = bin_dir.join("ffmpeg-x86_64-pc-windows-msvc.exe");
        if !ffmpeg.exists() {
            return;
        }

        let dir = std::env::temp_dir().join(format!("ve_ssim_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let src_webm = dir.join("vfr_ui_cut.webm");
        let gen = new_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-filter_complex",
                "color=c=#0f172a:s=1280x720:r=15:d=2.0[a];testsrc2=s=1280x720:r=30:d=2.5[b];[a][b]concat=n=2:v=1:a=0[v]",
                "-map", "[v]",
                "-c:v", "libvpx-vp9", "-g", "120", "-crf", "22", "-b:v", "0", "-pix_fmt", "yuv420p",
            ])
            .arg(&src_webm)
            .output()
            .unwrap();
        assert!(gen.status.success());

        let truth_mkv = dir.join("truth.mkv");
        let out_mp4 = dir.join("exported.mp4");
        let doc = ProjectDocument {
            version: 2,
            id: "p_ssim".into(),
            created_at: "2026-12-11T00:00:00Z".into(),
            updated_at: "2026-12-11T00:00:00Z".into(),
            settings: ProjectSettings {
                name: "SSIM Reg".into(),
                preset: "16:9".into(),
                width: 1280,
                height: 720,
                fps: 60,
            },
            assets: vec![Asset {
                id: "a1".into(),
                name: "vfr_ui_cut.webm".into(),
                path: src_webm.to_string_lossy().to_string(),
                asset_type: "video".into(),
                duration: 4.5,
                width: 1280,
                height: 720,
                fps: 22.0,
                is_vfr: true,
                has_audio: false,
                proxy_path: None,
                proxy_status: "ready".into(),
                hash: "h_ssim".into(),
            }],
            tracks: vec![Track {
                id: "v1".into(),
                name: "Video 1".into(),
                kind: "video".into(),
                muted: false,
                locked: false,
                volume: 1.0,
                clips: vec![
                    Clip {
                        id: "c1".into(),
                        asset_id: "a1".into(),
                        clip_type: "media".into(),
                        text_data: None,
                        fade_in: 0.0,
                        fade_out: 0.0,
                        in_point: 0.5,
                        out: 1.85,
                        start: 0.0,
                        speed: 1.0,
                        volume: 1.0,
                        transform: ClipTransform { x: 0.0, y: 0.0, scale_x: 1.0, scale_y: 1.0, rotation: 0.0, opacity: 1.0, crop_top: 0.0, crop_right: 0.0, crop_bottom: 0.0, crop_left: 0.0, flip_h: false, flip_v: false },
                        transition_in: None,
                        color: None,
                        reversed: false,
                        audio_pitch_mode: None,
                        denoise: false,
                        keyframes: vec![],
                        effects: vec![],
                    },
                    Clip {
                        id: "c2".into(),
                        asset_id: "a1".into(),
                        clip_type: "media".into(),
                        text_data: None,
                        fade_in: 0.0,
                        fade_out: 0.0,
                        in_point: 2.1,
                        out: 3.6,
                        start: 1.35,
                        speed: 1.0,
                        volume: 1.0,
                        transform: ClipTransform { x: 0.0, y: 0.0, scale_x: 1.0, scale_y: 1.0, rotation: 0.0, opacity: 1.0, crop_top: 0.0, crop_right: 0.0, crop_bottom: 0.0, crop_left: 0.0, flip_h: false, flip_v: false },
                        transition_in: None,
                        color: None,
                        reversed: false,
                        audio_pitch_mode: None,
                        denoise: false,
                        keyframes: vec![],
                        effects: vec![],
                    },
                ],
            }],
            markers: vec![],
            captions: vec![],
            caption_style: None,
            audio_mix: None,
        };

        let req = ExportRequest {
            project: doc,
            width: 1280,
            height: 720,
            fps: 60,
            quality: "high".into(),
            output_path: out_mp4.to_string_lossy().to_string(),
            preferred_encoder: None,
            temp_dir: dir.join("work").to_string_lossy().to_string(),
            text_overlays: vec![],
            caption_segments: vec![],
            blank_png_path: None,
            rnnoise_model_path: None,
        };

        let plan = build_export_filter_plan(&req, &dir).unwrap();
        let truth_cmd = new_cmd(&ffmpeg)
            .args(["-y", "-hide_banner", "-loglevel", "error"])
            .args(&plan.input_args)
            .args([
                "-filter_complex", &plan.filter_script,
                "-map", "[vout]",
                "-map", "[aout]",
                "-c:v", "ffv1",
                "-c:a", "aac",
                "-fps_mode", "cfr",
                "-t", &format!("{:.6}", plan.total_duration),
            ])
            .arg(&truth_mkv)
            .output()
            .unwrap();
        assert!(truth_cmd.status.success(), "truth build failed: {}", String::from_utf8_lossy(&truth_cmd.stderr));

        let ctrl = ExportControl::default();
        let outcome = run_export_blocking(
            None,
            &ffmpeg,
            &["h264_qsv".into(), "h264_mf".into(), "libopenh264".into()],
            &ctrl,
            &req,
        )
        .unwrap();
        assert!(out_mp4.exists());

        let ssim_out = new_cmd(&ffmpeg)
            .args(["-hide_banner", "-i"])
            .arg(&out_mp4)
            .arg("-i")
            .arg(&truth_mkv)
            .args(["-lavfi", "[0:v]settb=1/60,fps=60[a];[1:v]settb=1/60,fps=60[b];[a][b]ssim", "-f", "null", "-"])
            .output()
            .unwrap();
        let ssim_txt = format!(
            "{}{}",
            String::from_utf8_lossy(&ssim_out.stdout),
            String::from_utf8_lossy(&ssim_out.stderr)
        );
        let all_val = ssim_txt
            .split("All:")
            .nth(1)
            .and_then(|s| s.split_whitespace().next())
            .and_then(|n| n.parse::<f64>().ok())
            .unwrap_or(0.0);
        assert!(
            all_val >= 0.965,
            "Expected SSIM All >= 0.965 using {}, got {all_val} (log: {ssim_txt})",
            outcome.encoder_used
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
