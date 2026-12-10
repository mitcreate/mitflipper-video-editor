use crate::media::EncoderProbeInfo;
use crate::persistence::{atomic_write_bytes, AppPaths};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

fn default_auto_proxy_mode() -> String {
    "smart".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub cache_dir: String,
    pub proxy_quality: String,      // "fast-360p" | "balanced-540p" | "crisp-720p"
    #[serde(default = "default_auto_proxy_mode")]
    pub auto_proxy_mode: String,    // "smart" | "always" | "manual"
    pub preferred_encoder: String,  // "auto" | "h264_qsv" | "h264_amf" | "h264_nvenc" | "h264_mf" | "libopenh264"
    pub language: String,           // "en" | "hi"
    pub opt_in_crash_reports: bool, // strictly opt-in (default false)
    pub first_run_completed: bool,
}

impl AppSettings {
    pub fn default_for_paths(paths: &AppPaths) -> Self {
        Self {
            cache_dir: paths.data_dir.join("cache").to_string_lossy().to_string(),
            proxy_quality: "balanced-540p".to_string(),
            auto_proxy_mode: default_auto_proxy_mode(),
            preferred_encoder: "auto".to_string(),
            language: "en".to_string(),
            opt_in_crash_reports: false,
            first_run_completed: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub cache_dir: String,
    pub total_bytes: u64,
    pub total_mb: f64,
}

pub fn settings_file_path(paths: &AppPaths) -> PathBuf {
    paths.data_dir.join("settings.json")
}

pub fn load_app_settings(paths: &AppPaths) -> AppSettings {
    let f = settings_file_path(paths);
    let mut def = AppSettings::default_for_paths(paths);
    if let Ok(raw) = std::fs::read_to_string(&f) {
        if let Ok(parsed) = serde_json::from_str::<AppSettings>(&raw) {
            if !parsed.cache_dir.trim().is_empty() {
                def.cache_dir = parsed.cache_dir;
            }
            if matches!(
                parsed.proxy_quality.as_str(),
                "fast-360p" | "balanced-540p" | "crisp-720p"
            ) {
                def.proxy_quality = parsed.proxy_quality;
            }
            if matches!(
                parsed.auto_proxy_mode.as_str(),
                "smart" | "always" | "manual"
            ) {
                def.auto_proxy_mode = parsed.auto_proxy_mode;
            }
            if !parsed.preferred_encoder.trim().is_empty() {
                def.preferred_encoder = parsed.preferred_encoder;
            }
            if matches!(parsed.language.as_str(), "en" | "hi") {
                def.language = parsed.language;
            }
            def.opt_in_crash_reports = parsed.opt_in_crash_reports;
            def.first_run_completed = parsed.first_run_completed;
        }
    }
    def
}

pub fn save_app_settings_to_disk(paths: &AppPaths, s: &AppSettings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    atomic_write_bytes(&settings_file_path(paths), json.as_bytes())?;
    let cdir = PathBuf::from(&s.cache_dir);
    for sub in ["proxies", "thumbs", "waveforms"] {
        let _ = std::fs::create_dir_all(cdir.join(sub));
    }
    Ok(())
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p));
            } else if let Ok(md) = ent.metadata() {
                total = total.saturating_add(md.len());
            }
        }
    }
    total
}

pub fn compute_cache_stats(cache_root: &Path, export_tmp_dir: &Path) -> CacheStats {
    let bytes = dir_size_bytes(cache_root).saturating_add(dir_size_bytes(export_tmp_dir));
    CacheStats {
        cache_dir: cache_root.to_string_lossy().to_string(),
        total_bytes: bytes,
        total_mb: ((bytes as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0,
    }
}

pub fn clear_cache_directories(cache_root: &Path, export_tmp_dir: &Path) -> Result<CacheStats, String> {
    let before = compute_cache_stats(cache_root, export_tmp_dir);
    for sub in ["proxies", "thumbs", "waveforms"] {
        let target = cache_root.join(sub);
        if target.exists() {
            let _ = std::fs::remove_dir_all(&target);
        }
        std::fs::create_dir_all(&target)
            .map_err(|e| format!("Failed recreating cache dir {}: {e}", target.display()))?;
    }
    if export_tmp_dir.exists() {
        let _ = std::fs::remove_dir_all(export_tmp_dir);
    }
    Ok(before)
}

pub fn redact_sensitive_paths(input: &str) -> String {
    let mut out = input.to_string();
    if let Ok(up) = std::env::var("USERPROFILE") {
        if !up.is_empty() {
            out = out.replace(&up, "%USERPROFILE%");
            out = out.replace(&up.replace('\\', "/"), "%USERPROFILE%");
        }
    }
    out
}

pub fn crash_log_path(paths: &AppPaths) -> PathBuf {
    paths.data_dir.join("logs").join("crash.log")
}

pub fn append_opt_in_crash_log(paths: &AppPaths, opted_in: bool, entry: &str) {
    if !opted_in {
        return;
    }
    let log_file = crash_log_path(paths);
    if let Some(p) = log_file.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    let clean = redact_sensitive_paths(entry);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!("[{ts}] {clean}\n");
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_file)
    {
        let _ = f.write_all(line.as_bytes());
    }
}

pub fn build_diagnostics_text(
    app_version: &str,
    settings: &AppSettings,
    encoder_info: &EncoderProbeInfo,
    sys_cpu_brand: &str,
    logical_cores: usize,
    total_ram_mb: f64,
    avail_ram_mb: f64,
    app_ram_mb: f64,
    installed_models: &[String],
    paths: &AppPaths,
) -> String {
    let export_tmp = paths.data_dir.join("export_tmp");
    let cache = compute_cache_stats(Path::new(&settings.cache_dir), &export_tmp);
    let recent_crashes = if settings.opt_in_crash_reports {
        std::fs::read_to_string(crash_log_path(paths))
            .map(|s| {
                let lines: Vec<&str> = s.lines().collect();
                lines
                    .into_iter()
                    .rev()
                    .take(8)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_else(|_| "(none recorded)".into())
    } else {
        "(crash logging disabled - opt-in off)".into()
    };

    let raw = format!(
        "MitFlipper Video Editor Diagnostics Report\n\
         ===========================================\n\
         App Version: {app_version} (com.mitflipper.videoeditor)\n\
         OS: {} ({})\n\
         CPU: {sys_cpu_brand} ({logical_cores} logical cores)\n\
         RAM: {avail_ram_mb:.0} MB free / {total_ram_mb:.0} MB total (App tree: {app_ram_mb:.1} MB)\n\
         FFmpeg LGPL Compliant: {}\n\
         Active Encoder: {}\n\
         Working Encoders: {:?}\n\
         Settings: language={}, proxyQuality={}, preferredEncoder={}, cacheSize={} MB\n\
         Installed Offline AI Models: {}\n\
         Crash Log (Opt-In={}):\n{recent_crashes}\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        encoder_info.is_lgpl_compliant,
        encoder_info.active_encoder,
        encoder_info.working_encoders,
        settings.language,
        settings.proxy_quality,
        settings.preferred_encoder,
        cache.total_mb,
        if installed_models.is_empty() {
            "none".to_string()
        } else {
            installed_models.join(", ")
        },
        settings.opt_in_crash_reports,
    );

    redact_sensitive_paths(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_settings_and_clears_cache_cleanly() {
        let base = std::env::temp_dir().join(format!("ve_settings_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let paths = AppPaths {
            data_dir: base.clone(),
            autosave_dir: base.join("autosave"),
            proxy_dir: base.join("cache").join("proxies"),
            thumb_dir: base.join("cache").join("thumbs"),
            waveform_dir: base.join("cache").join("waveforms"),
            models_dir: base.join("models"),
        };

        let mut s = load_app_settings(&paths);
        assert_eq!(s.language, "en");
        assert!(!s.opt_in_crash_reports);
        s.language = "hi".into();
        s.proxy_quality = "fast-360p".into();
        s.opt_in_crash_reports = true;
        save_app_settings_to_disk(&paths, &s).unwrap();

        let reloaded = load_app_settings(&paths);
        assert_eq!(reloaded.language, "hi");
        assert_eq!(reloaded.proxy_quality, "fast-360p");
        assert!(reloaded.opt_in_crash_reports);

        let dummy_proxy = Path::new(&s.cache_dir).join("proxies").join("p1.mp4");
        std::fs::write(&dummy_proxy, vec![0u8; 4096]).unwrap();
        let before = compute_cache_stats(Path::new(&s.cache_dir), &base.join("export_tmp"));
        assert!(before.total_bytes >= 4096);

        let freed = clear_cache_directories(Path::new(&s.cache_dir), &base.join("export_tmp")).unwrap();
        assert!(freed.total_bytes >= 4096);
        assert!(!dummy_proxy.exists());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn redacts_user_profile_paths_in_diagnostics() {
        if let Ok(up) = std::env::var("USERPROFILE") {
            let msg = format!("Error opening {up}\\Videos\\secret_name.mp4");
            let clean = redact_sensitive_paths(&msg);
            assert!(clean.contains("%USERPROFILE%"));
            assert!(!clean.contains(&up));
        }
    }
}
