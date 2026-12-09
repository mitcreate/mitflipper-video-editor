use std::path::{Path, PathBuf};

/// Converts a user-supplied path into a `PathBuf` safe for Windows `std::fs` calls,
/// applying the `\\?\` extended-length prefix when paths are long (`>= 240` UTF-16 units)
/// while preserving spaces and Unicode (e.g. Hindi Devanagari) characters.
pub fn to_fs_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    #[cfg(windows)]
    {
        if trimmed.starts_with(r"\\?\") || trimmed.starts_with(r"\\.\") {
            return PathBuf::from(trimmed);
        }
        let normalized = trimmed.replace('/', r"\");
        if normalized.encode_utf16().count() >= 240 {
            if let Some(unc_tail) = normalized.strip_prefix(r"\\") {
                return PathBuf::from(format!(r"\\?\UNC\{unc_tail}"));
            }
            return PathBuf::from(format!(r"\\?\{normalized}"));
        }
        PathBuf::from(normalized)
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(trimmed)
    }
}

/// Converts a path for passing to external FFmpeg/FFprobe sidecar binaries.
/// Strips the `\\?\` prefix for normal paths because mingw-built FFmpeg opens
/// standard UTF-16/UTF-8 paths reliably when passed directly.
pub fn to_ffmpeg_arg(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{stripped}");
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return stripped.to_string();
        }
    }
    s
}

/// Sanitizes a file or project stem without stripping Unicode letters (including Hindi).
#[allow(dead_code)]
pub fn safe_filename(name: &str) -> String {
    let sanitized: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = sanitized.trim().trim_matches('.');
    if trimmed.is_empty() {
        "untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn path_exists_safe(raw: &str) -> bool {
    if raw.trim().is_empty() {
        return false;
    }
    to_fs_path(raw).exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_spaces_and_hindi_unicode() {
        let p = r"C:\Users\Test User\Videos\मेरा प्रोजेक्ट\हिन्दी वीडियो 1.mp4";
        let fs_p = to_fs_path(p);
        assert_eq!(fs_p.to_string_lossy(), p);
        assert_eq!(to_ffmpeg_arg(&fs_p), p);
    }

    #[test]
    fn applies_extended_prefix_for_long_windows_paths() {
        let long_seg = "वीडियो_".repeat(40);
        let p = format!(r"C:\Projects\{long_seg}\clip.mp4");
        assert!(p.encode_utf16().count() >= 240);
        let fs_p = to_fs_path(&p);
        #[cfg(windows)]
        {
            assert!(fs_p.to_string_lossy().starts_with(r"\\?\"));
            assert_eq!(to_ffmpeg_arg(&fs_p), p);
        }
    }

    #[test]
    fn safe_filename_keeps_hindi_and_replaces_reserved_chars() {
        assert_eq!(
            safe_filename(r#"रील: "हिन्दी" / टेस्ट?"#),
            "रील_ _हिन्दी_ _ टेस्ट_"
        );
        assert_eq!(safe_filename("..."), "untitled");
    }
}
