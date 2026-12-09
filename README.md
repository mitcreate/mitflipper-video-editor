# MitFlipper Video Editor

**Open-source, lightweight desktop video editor for Windows 10/11** — built for Reels, YouTube Shorts (`9:16`), and YouTube (`16:9`) creators running on everyday 8 GB RAM laptops with integrated graphics. **Zero watermarks, ever.**

> 🌐 **Web Page & Direct Download:** https://mitcreate.github.io/mitflipper-video-editor/
> 📦 **Windows Installer (`.exe` / `.msi`):** [Latest GitHub Release](https://github.com/mitcreate/mitflipper-video-editor/releases/latest)
> 💬 **Bug Report / Feature Request / DM:** WhatsApp **+91 7632008412** (*Talk to Owner*)

---

## Key Features
- **8 GB RAM Optimized Engine:** Automatic 540p constant-frame-rate proxies for snappy scrubbing (`~600–850 MB` RAM on a 10-min 1080p timeline) and full `1080p` MP4 exports directly from original source files.
- **Hardware-Accelerated LGPL Video Pipeline:** Auto-detects `h264_qsv` (Intel Quick Sync), `h264_amf`, `h264_nvenc`, `h264_mf`, and `libopenh264` at startup (**strictly zero GPL `libx264`/`libx265` binaries**).
- **Timeline & Editing:** `2V / 4A` virtualized canvas timeline, trim, split (`S`), ripple delete, snapping, multi-select copy/paste, track mute/lock, lazy thumbnails & audio waveforms, full Undo/Redo history, autosave & crash recovery (`.vproj`).
- **Hindi (Devanagari) Titles & Captions:** Bundled SIL OFL fonts (`Noto Sans Devanagari`, `Hind Bold`, `Poppins Bold`, `Noto Sans`) render Devanagari conjuncts identically in Preview and Export, plus `.srt` import/export and voice-over mic recording with master limiter & auto-ducking.
- **Effects, Keyframes & Reels Templates:** Transitions, speed ramps (pitch-preserved or muted) + reverse playback, crop/flip + `Fill 9:16`, color presets, eased keyframes, and 1-click JSON templates.
- **100% Offline AI Tools (On-Demand Models):** `whisper.cpp` Auto Captions (Hindi/English + Devanagari ↔ Roman Hinglish switch + Silero VAD), FFmpeg `arnndn` RNNoise voice denoising, Haar/saliency `16:9 → 9:16` Auto Reframe, and music Beat Detection markers.
- **Per-User Windows Installer & Bilingual UI:** No Admin rights needed, `.vproj` file association, English & हिन्दी (`Devanagari`) UI switch, Cache Manager, and signed auto-updater support.

## Building from Source (Windows)
1. Install Node.js 20+, Rust stable MSVC toolchain, and WebView2 runtime.
2. Download the LGPL FFmpeg + `whisper.cpp` Windows x64 sidecars into `src-tauri/binaries/` and `src-tauri/whisper/`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/fetch-sidecars.ps1
   ```
3. Install frontend dependencies and run tests or dev build:
   ```powershell
   npm install
   npm test
   npm run tauri dev
   ```
