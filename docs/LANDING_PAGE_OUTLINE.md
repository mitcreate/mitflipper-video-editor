# Website Landing Page Outline — MitFlipper Video Editor

## 1. Hero Section
- **Headline:** *MitFlipper Video Editor — Edit Reels, Shorts & YouTube Videos Without Watermarks, Even on an 8 GB Laptop.*
- **Subheadline:** Lightweight Windows 10/11 desktop video editor powered by hardware-accelerated H.264 proxies and offline AI tools. Free for creators, 100% offline, zero watermarks.
- **Primary CTA Button:** **Download for Windows (64-bit Installer)** (`MitFlipper Video Editor_0.1.0_x64_en-US.msi` · Installs per-user, no Admin rights needed)
- **Secondary Link:** View System Requirements · Changelog (`v0.1.0`)

---

## 2. Core Feature Highlights
1. **Built for Weak / Everyday Laptops (8 GB RAM):**
   - Automatic smart 540p CFR proxies + dual-stream hardware preview keep RAM around ~600–850 MB on integrated Intel/AMD graphics while exporting full 1080p directly from original source files.
2. **Reels, Shorts & Long-Form Ready:**
   - Instant `9:16` (1080x1920), `16:9` (1920x1080), and `1:1` presets, `9:16` safe-area guides, **1-Click Fill 9:16**, and customizable JSON Reel Templates.
3. **Hindi (Devanagari) & Hinglish Typography:**
   - Built-in SIL Open Font License fonts (`Noto Sans Devanagari`, `Hind Bold`, `Poppins Bold`, `Noto Sans`) render full Hindi conjuncts identically in Preview and MP4 Export, plus `.srt` caption import/export.
4. **Transitions, Keyframes, Color Grades & Audio Mix:**
   - Cross-dissolve/slide/zoom transitions, speed ramps (with pitch preservation or mute) & reverse playback, crop/rotate/flip, animated keyframes with easing, mic voice-over recorder, `-1.5 dB` master limiter, and automatic music ducking.
5. **100% Offline AI Creator Tools (On-Demand):**
   - **Auto Captions (`whisper.cpp`):** Supports Hindi, English & Auto Hinglish mix + VAD silence skip + instant Devanagari <-> Roman (Hinglish) script switch.
   - **RNNoise Voice Denoiser:** Removes laptop fan hum & background hiss in both preview & export.
   - **Auto Reframe (`16:9 -> 9:16`):** Generates editable face-tracked pan keyframes.
   - **Beat Detection:** Places rhythmic cut markers directly from music tracks.

---

## 3. System Requirements
| Component | Minimum Requirement | Recommended |
| :--- | :--- | :--- |
| **OS** | Windows 10 (64-bit, build 1903+) or Windows 11 | Windows 11 64-bit |
| **Processor** | Intel Core i3 (10th/11th Gen) / AMD Ryzen 3 | Intel Core i5 / Ryzen 5 |
| **Memory (RAM)** | **8 GB RAM** (runs under ~1.5 GB project budget) | 8–16 GB RAM |
| **Graphics** | Integrated GPU (Intel UHD / AMD Vega) with QuickSync / AMF / WMF | Hardware H.264 encoder GPU |
| **Storage** | 250 MB app install + cache / optional offline AI models (31–181 MB each) | 2 GB free SSD space |

---

## 4. Changelog — `v0.1.0` (Initial Desktop Release)
- Hardware-detected LGPL H.264 pipeline (`h264_qsv`, `h264_amf`, `h264_nvenc`, `h264_mf`, `libopenh264`), **never** any watermark.
- 6-track virtualized canvas timeline (`2V / 4A`), undo/redo history stack, autosave & crash recovery, `.vproj` Windows file association.
- Full Devanagari Hindi + English text & SRT caption engine with frame-accurate MP4 export parity.
- Phase 2 creative suite: transitions, speed/reverse, crop/flip, color LUT presets, eased keyframes, 1-click JSON templates.
- Phase 3 offline AI suite: on-demand `whisper.cpp` captions + Hinglish transliterator, RNNoise voice denoise, Auto Reframe, beat markers.
- Phase 4 distribution: per-user NSIS Windows installer, signed auto-updater manifest support, English / हिन्दी interface toggle, Settings & Cache Manager, First-Run encoder check, Copy Diagnostics.
