use crate::path_utils::{path_exists_safe, to_fs_path};
use crate::project::{validate_project, ProjectDocument};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AppPaths {
    #[allow(dead_code)]
    pub data_dir: PathBuf,
    pub autosave_dir: PathBuf,
    pub proxy_dir: PathBuf,
    #[allow(dead_code)]
    pub thumb_dir: PathBuf,
    #[allow(dead_code)]
    pub waveform_dir: PathBuf,
    pub models_dir: PathBuf,
}

impl AppPaths {
    pub fn resolve() -> Self {
        let base = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("com.mitflipper.videoeditor");
        let autosave_dir = base.join("autosave");
        let proxy_dir = base.join("cache").join("proxies");
        let thumb_dir = base.join("cache").join("thumbs");
        let waveform_dir = base.join("cache").join("waveforms");
        let models_dir = base.join("models");
        let _ = std::fs::create_dir_all(&autosave_dir);
        let _ = std::fs::create_dir_all(&proxy_dir);
        let _ = std::fs::create_dir_all(&thumb_dir);
        let _ = std::fs::create_dir_all(&waveform_dir);
        let _ = std::fs::create_dir_all(&models_dir);
        Self {
            data_dir: base,
            autosave_dir,
            proxy_dir,
            thumb_dir,
            waveform_dir,
            models_dir,
        }
    }

    pub fn recovery_file(&self) -> PathBuf {
        self.autosave_dir.join("recovery.vproj.json")
    }

    pub fn session_lock_file(&self) -> PathBuf {
        self.autosave_dir.join("session.lock")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySnapshot {
    pub saved_at: String,
    pub source_path: Option<String>,
    pub project_json: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProjectPayload {
    pub raw_json: serde_json::Value,
    pub missing_asset_ids: Vec<String>,
    pub path: String,
}

pub fn atomic_write_bytes(target: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Failed creating directory: {e}"))?;
    }
    let tmp = target.with_extension("tmp");
    std::fs::write(&tmp, data).map_err(|e| format!("Failed writing temp file: {e}"))?;
    if target.exists() {
        let _ = std::fs::remove_file(target);
    }
    std::fs::rename(&tmp, target).map_err(|e| format!("Failed finalizing file write: {e}"))?;
    Ok(())
}

pub fn save_project_to_disk(raw_path: &str, json_str: &str) -> Result<String, String> {
    let doc: ProjectDocument =
        serde_json::from_str(json_str).map_err(|e| format!("Invalid project JSON: {e}"))?;
    if let Err(errs) = validate_project(&doc) {
        return Err(format!("Project validation failed: {}", errs.join("; ")));
    }
    let pretty = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    let fs_path = to_fs_path(raw_path);
    atomic_write_bytes(&fs_path, pretty.as_bytes())?;
    Ok(fs_path.to_string_lossy().to_string())
}

pub fn open_project_from_disk(raw_path: &str) -> Result<OpenedProjectPayload, String> {
    let fs_path = to_fs_path(raw_path);
    let content = std::fs::read_to_string(&fs_path)
        .map_err(|e| format!("Failed reading {}: {e}", fs_path.display()))?;
    let raw_json: serde_json::Value =
        serde_json::from_str(&content).map_err(|e| format!("Malformed .vproj JSON: {e}"))?;

    let mut missing_asset_ids = Vec::new();
    let asset_array = raw_json
        .get("assets")
        .and_then(|v| v.as_array())
        .or_else(|| raw_json.get("media").and_then(|v| v.as_array()));

    if let Some(arr) = asset_array {
        for item in arr {
            let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if !id.is_empty() && !path_exists_safe(path) {
                missing_asset_ids.push(id.to_string());
            }
        }
    }

    Ok(OpenedProjectPayload {
        raw_json,
        missing_asset_ids,
        path: raw_path.to_string(),
    })
}

pub fn detect_unclean_recovery(paths: &AppPaths) -> Option<RecoverySnapshot> {
    let lock = paths.session_lock_file();
    let rec = paths.recovery_file();
    if lock.exists() && rec.exists() {
        if let Ok(text) = std::fs::read_to_string(&rec) {
            if let Ok(snap) = serde_json::from_str::<RecoverySnapshot>(&text) {
                return Some(snap);
            }
        }
    }
    None
}

pub fn mark_session_active(paths: &AppPaths) {
    let _ = atomic_write_bytes(&paths.session_lock_file(), b"active");
}

pub fn write_autosave_snapshot(
    paths: &AppPaths,
    project_json_str: &str,
    source_path: Option<String>,
    saved_at: String,
) -> Result<(), String> {
    let project_json: serde_json::Value =
        serde_json::from_str(project_json_str).map_err(|e| e.to_string())?;
    let snap = RecoverySnapshot {
        saved_at,
        source_path,
        project_json,
    };
    let payload = serde_json::to_string_pretty(&snap).map_err(|e| e.to_string())?;
    atomic_write_bytes(&paths.recovery_file(), payload.as_bytes())?;
    mark_session_active(paths);
    Ok(())
}

pub fn clear_recovery_snapshot(paths: &AppPaths, remove_lock: bool) {
    let _ = std::fs::remove_file(paths.recovery_file());
    if remove_lock {
        let _ = std::fs::remove_file(paths.session_lock_file());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{Asset, ClipTransform, ProjectSettings, Track};

    fn test_paths(name: &str) -> AppPaths {
        let base = std::env::temp_dir().join(format!("video_editor_test_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let autosave_dir = base.join("autosave");
        let proxy_dir = base.join("proxies");
        let thumb_dir = base.join("thumbs");
        let waveform_dir = base.join("waveforms");
        let models_dir = base.join("models");
        std::fs::create_dir_all(&autosave_dir).unwrap();
        std::fs::create_dir_all(&proxy_dir).unwrap();
        std::fs::create_dir_all(&thumb_dir).unwrap();
        std::fs::create_dir_all(&waveform_dir).unwrap();
        std::fs::create_dir_all(&models_dir).unwrap();
        AppPaths {
            data_dir: base,
            autosave_dir,
            proxy_dir,
            thumb_dir,
            waveform_dir,
            models_dir,
        }
    }

    #[test]
    fn saves_and_opens_project_with_hindi_name_and_detects_missing_assets() {
        let paths = test_paths("save_open");
        let media_file = paths.data_dir.join("मौजूद क्लिप.mp4");
        std::fs::write(&media_file, b"dummy").unwrap();

        let doc = ProjectDocument {
            version: 1,
            id: "p1".into(),
            created_at: "2026-12-09T00:00:00Z".into(),
            updated_at: "2026-12-09T00:00:00Z".into(),
            settings: ProjectSettings {
                name: "हिन्दी प्रोजेक्ट".into(),
                preset: "9:16".into(),
                width: 1080,
                height: 1920,
                fps: 30,
            },
            assets: vec![
                Asset {
                    id: "ok_asset".into(),
                    name: "मौजूद क्लिप.mp4".into(),
                    path: media_file.to_string_lossy().to_string(),
                    asset_type: "video".into(),
                    duration: 5.0,
                    width: 1080,
                    height: 1920,
                    fps: 30.0,
                    is_vfr: false,
                    has_audio: true,
                    proxy_path: None,
                    proxy_status: "pending".into(),
                    hash: "h1".into(),
                },
                Asset {
                    id: "missing_asset".into(),
                    name: "missing.mp4".into(),
                    path: paths.data_dir.join("does_not_exist.mp4").to_string_lossy().to_string(),
                    asset_type: "video".into(),
                    duration: 5.0,
                    width: 1080,
                    height: 1920,
                    fps: 30.0,
                    is_vfr: false,
                    has_audio: true,
                    proxy_path: None,
                    proxy_status: "pending".into(),
                    hash: "h2".into(),
                },
            ],
            tracks: vec![
                Track { id: "v2".into(), name: "V2".into(), kind: "video".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "v1".into(), name: "V1".into(), kind: "video".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "a1".into(), name: "A1".into(), kind: "audio".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "a2".into(), name: "A2".into(), kind: "audio".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
            ],
            markers: vec![],
            captions: vec![],
            caption_style: None,
            audio_mix: None,
        };

        let proj_path = paths.data_dir.join("मेरा प्रोजेक्ट.vproj");
        let json = serde_json::to_string(&doc).unwrap();
        save_project_to_disk(&proj_path.to_string_lossy(), &json).unwrap();

        let opened = open_project_from_disk(&proj_path.to_string_lossy()).unwrap();
        assert_eq!(opened.missing_asset_ids, vec!["missing_asset".to_string()]);
        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }

    #[test]
    fn autosave_and_crash_recovery_detects_unclean_shutdown() {
        let paths = test_paths("crash");
        assert!(detect_unclean_recovery(&paths).is_none());

        let doc = ProjectDocument {
            version: 1,
            id: "p2".into(),
            created_at: "2026-12-09T00:00:00Z".into(),
            updated_at: "2026-12-09T00:00:00Z".into(),
            settings: ProjectSettings {
                name: "Recovery Test".into(),
                preset: "16:9".into(),
                width: 1920,
                height: 1080,
                fps: 30,
            },
            assets: vec![],
            tracks: vec![
                Track { id: "v2".into(), name: "V2".into(), kind: "video".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "v1".into(), name: "V1".into(), kind: "video".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "a1".into(), name: "A1".into(), kind: "audio".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
                Track { id: "a2".into(), name: "A2".into(), kind: "audio".into(), muted: false, locked: false, volume: 1.0, clips: vec![] },
            ],
            markers: vec![],
            captions: vec![],
            caption_style: None,
            audio_mix: None,
        };
        let _unused = ClipTransform { x: 0.0, y: 0.0, scale_x: 1.0, scale_y: 1.0, rotation: 0.0, opacity: 1.0, crop_top: 0.0, crop_right: 0.0, crop_bottom: 0.0, crop_left: 0.0, flip_h: false, flip_v: false };

        write_autosave_snapshot(&paths, &serde_json::to_string(&doc).unwrap(), None, "2026-12-09T10:00:00Z".into()).unwrap();
        let recovered = detect_unclean_recovery(&paths).expect("should detect crash snapshot");
        assert_eq!(recovered.saved_at, "2026-12-09T10:00:00Z");

        clear_recovery_snapshot(&paths, true);
        assert!(detect_unclean_recovery(&paths).is_none());
        let _ = std::fs::remove_dir_all(&paths.data_dir);
    }
}
