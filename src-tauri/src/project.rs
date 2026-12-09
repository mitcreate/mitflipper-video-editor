use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub const CURRENT_PROJECT_VERSION: u32 = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub name: String,
    pub preset: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(rename = "type")]
    pub asset_type: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    #[serde(default)]
    pub is_vfr: bool,
    #[serde(default = "default_true")]
    pub has_audio: bool,
    pub proxy_path: Option<String>,
    #[serde(default = "default_pending")]
    pub proxy_status: String,
    pub hash: String,
}

fn default_true() -> bool {
    true
}

fn default_pending() -> String {
    "pending".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransform {
    pub x: f64,
    pub y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub rotation: f64,
    pub opacity: f64,
    #[serde(default)]
    pub crop_top: f64,
    #[serde(default)]
    pub crop_right: f64,
    #[serde(default)]
    pub crop_bottom: f64,
    #[serde(default)]
    pub crop_left: f64,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipEffect {
    pub id: String,
    #[serde(rename = "type")]
    pub effect_type: String,
    pub enabled: bool,
    pub params: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    pub asset_id: String,
    #[serde(default = "default_media")]
    pub clip_type: String,
    #[serde(default)]
    pub text_data: Option<serde_json::Value>,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default)]
    pub transition_in: Option<serde_json::Value>,
    #[serde(default)]
    pub color: Option<serde_json::Value>,
    #[serde(default)]
    pub reversed: bool,
    #[serde(default)]
    pub audio_pitch_mode: Option<String>,
    #[serde(default)]
    pub denoise: bool,
    #[serde(default)]
    pub keyframes: Vec<serde_json::Value>,
    #[serde(rename = "in")]
    pub in_point: f64,
    pub out: f64,
    pub start: f64,
    pub speed: f64,
    pub volume: f64,
    pub transform: ClipTransform,
    #[serde(default)]
    pub effects: Vec<ClipEffect>,
}

fn default_media() -> String {
    "media".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub muted: bool,
    pub locked: bool,
    pub volume: f64,
    #[serde(default)]
    pub clips: Vec<Clip>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMarker {
    pub id: String,
    pub time: f64,
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionCue {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default)]
    pub original_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDocument {
    pub version: u32,
    pub id: String,
    pub created_at: String,
    pub updated_at: String,
    pub settings: ProjectSettings,
    #[serde(default)]
    pub assets: Vec<Asset>,
    #[serde(default)]
    pub tracks: Vec<Track>,
    #[serde(default)]
    pub markers: Vec<TimelineMarker>,
    #[serde(default)]
    pub captions: Vec<CaptionCue>,
    #[serde(default)]
    pub caption_style: Option<serde_json::Value>,
    #[serde(default)]
    pub audio_mix: Option<serde_json::Value>,
}

pub fn validate_project(project: &ProjectDocument) -> Result<(), Vec<String>> {
    let mut errors = Vec::new();

    if project.version < 1 || project.version > CURRENT_PROJECT_VERSION {
        errors.push(format!("Unsupported project version: {}", project.version));
    }
    if project.id.trim().is_empty() {
        errors.push("Project id is required".to_string());
    }
    if project.settings.name.trim().is_empty() {
        errors.push("Project name cannot be empty".to_string());
    }
    if !matches!(project.settings.preset.as_str(), "9:16" | "16:9" | "1:1") {
        errors.push(format!("Invalid canvas preset: {}", project.settings.preset));
    }
    if project.settings.width == 0 || project.settings.height == 0 {
        errors.push("Project canvas width and height must be > 0".to_string());
    }
    if !matches!(project.settings.fps, 24 | 30 | 60) {
        errors.push(format!(
            "Unsupported constant frame rate fps: {} (expected 24, 30, or 60)",
            project.settings.fps
        ));
    }

    let mut asset_map: HashMap<&str, &Asset> = HashMap::new();
    for asset in &project.assets {
        if asset.id.trim().is_empty() {
            errors.push("Asset missing id".to_string());
            continue;
        }
        if asset_map.insert(asset.id.as_str(), asset).is_some() {
            errors.push(format!("Duplicate asset id: {}", asset.id));
        }
        if asset.path.trim().is_empty() {
            errors.push(format!("Asset {} has empty path", asset.id));
        }
        if !matches!(asset.asset_type.as_str(), "video" | "audio" | "image") {
            errors.push(format!(
                "Asset {} has invalid type: {}",
                asset.id, asset.asset_type
            ));
        }
        if !asset.duration.is_finite() || asset.duration < 0.0 {
            errors.push(format!("Asset {} has invalid duration", asset.id));
        }
        if !asset.fps.is_finite() || asset.fps < 0.0 {
            errors.push(format!("Asset {} has invalid fps", asset.id));
        }
    }

    let video_tracks = project.tracks.iter().filter(|t| t.kind == "video").count();
    let audio_tracks = project.tracks.iter().filter(|t| t.kind == "audio").count();
    if video_tracks != 2 || !(2..=4).contains(&audio_tracks) {
        errors.push(format!(
            "Expected 2 video and 2..4 audio tracks, found {video_tracks} video / {audio_tracks} audio"
        ));
    }

    let mut track_ids = HashSet::new();
    let mut clip_ids = HashSet::new();

    for track in &project.tracks {
        if track.id.trim().is_empty() {
            errors.push("Track missing id".to_string());
            continue;
        }
        if !track_ids.insert(track.id.as_str()) {
            errors.push(format!("Duplicate track id: {}", track.id));
        }
        if !matches!(track.kind.as_str(), "video" | "audio") {
            errors.push(format!("Track {} has invalid kind {}", track.id, track.kind));
        }
        if !track.volume.is_finite() || track.volume < 0.0 {
            errors.push(format!("Track {} has invalid volume", track.id));
        }

        for clip in &track.clips {
            if clip.id.trim().is_empty() {
                errors.push(format!("Clip on track {} missing id", track.id));
                continue;
            }
            if !clip_ids.insert(clip.id.as_str()) {
                errors.push(format!("Duplicate clip id: {}", clip.id));
            }
            if clip.clip_type != "text" && !asset_map.contains_key(clip.asset_id.as_str()) {
                errors.push(format!(
                    "Clip {} references missing assetId {}",
                    clip.id, clip.asset_id
                ));
            }
            if clip.clip_type == "text" && clip.text_data.is_none() {
                errors.push(format!("Text clip {} missing textData", clip.id));
            }
            if !clip.fade_in.is_finite() || clip.fade_in < 0.0 || !clip.fade_out.is_finite() || clip.fade_out < 0.0 {
                errors.push(format!("Clip {} has negative fade", clip.id));
            }
            if !clip.in_point.is_finite() || clip.in_point < 0.0 {
                errors.push(format!("Clip {} has invalid in point", clip.id));
            }
            if !clip.out.is_finite() || clip.out <= clip.in_point {
                errors.push(format!("Clip {} out must be > in", clip.id));
            }
            if !clip.start.is_finite() || clip.start < 0.0 {
                errors.push(format!("Clip {} has negative start", clip.id));
            }
            if !clip.speed.is_finite() || clip.speed <= 0.0 {
                errors.push(format!("Clip {} speed must be > 0", clip.id));
            }
            if !clip.volume.is_finite() || clip.volume < 0.0 {
                errors.push(format!("Clip {} volume must be >= 0", clip.id));
            }
            let t = &clip.transform;
            if !t.x.is_finite()
                || !t.y.is_finite()
                || !t.scale_x.is_finite()
                || !t.scale_y.is_finite()
                || !t.rotation.is_finite()
                || !t.opacity.is_finite()
                || !(0.0..=1.0).contains(&t.opacity)
            {
                errors.push(format!("Clip {} has invalid transform", clip.id));
            }
        }
    }

    for marker in &project.markers {
        if marker.id.trim().is_empty() {
            errors.push("Marker missing id".to_string());
        }
        if !marker.time.is_finite() || marker.time < 0.0 {
            errors.push(format!("Marker {} has invalid time", marker.id));
        }
    }

    for cap in &project.captions {
        if cap.id.trim().is_empty() {
            errors.push("Caption missing id".to_string());
        }
        if !cap.start.is_finite() || cap.start < 0.0 || !cap.end.is_finite() || cap.end <= cap.start {
            errors.push(format!("Caption {} has invalid start/end range", cap.id));
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_project() -> ProjectDocument {
        ProjectDocument {
            version: 2,
            id: "proj_1".into(),
            created_at: "2026-12-09T00:00:00Z".into(),
            updated_at: "2026-12-09T00:00:00Z".into(),
            settings: ProjectSettings {
                name: "हिन्दी रील".into(),
                preset: "9:16".into(),
                width: 1080,
                height: 1920,
                fps: 30,
            },
            assets: vec![Asset {
                id: "a1".into(),
                name: "शॉट 1.mp4".into(),
                path: r"C:\Clips\शॉट 1.mp4".into(),
                asset_type: "video".into(),
                duration: 15.0,
                width: 1080,
                height: 1920,
                fps: 30.0,
                is_vfr: false,
                has_audio: true,
                proxy_path: None,
                proxy_status: "pending".into(),
                hash: "abc".into(),
            }],
            tracks: vec![
                Track {
                    id: "v2".into(),
                    name: "Video 2".into(),
                    kind: "video".into(),
                    muted: false,
                    locked: false,
                    volume: 1.0,
                    clips: vec![],
                },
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
                        fade_in: 0.0,
                        fade_out: 0.0,
                        in_point: 0.0,
                        out: 10.0,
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
                },
                Track {
                    id: "a1".into(),
                    name: "Audio 1".into(),
                    kind: "audio".into(),
                    muted: false,
                    locked: false,
                    volume: 1.0,
                    clips: vec![],
                },
                Track {
                    id: "a2".into(),
                    name: "Audio 2".into(),
                    kind: "audio".into(),
                    muted: false,
                    locked: false,
                    volume: 1.0,
                    clips: vec![],
                },
            ],
            markers: vec![],
            captions: vec![],
            caption_style: None,
            audio_mix: None,
        }
    }

    #[test]
    fn accepts_valid_project() {
        let p = sample_project();
        assert!(validate_project(&p).is_ok());
    }

    #[test]
    fn rejects_bad_fps_dangling_asset_and_track_count() {
        let mut p = sample_project();
        p.settings.fps = 25;
        p.tracks[1].clips[0].asset_id = "missing".into();
        p.tracks.pop();
        let err = validate_project(&p).unwrap_err();
        assert!(err.len() >= 3);
    }
}
