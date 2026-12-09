# Third-Party Licenses

This project strictly avoids GPL video encoders (such as `libx264` and `libx265`).

## FFmpeg & FFprobe (Sidecar Binaries)
- **Source**: BtbN/FFmpeg-Builds (`ffmpeg-n8.1-latest-win64-lgpl-8.1.zip`, version `n8.1.4-6-gb017be31ff-20261208`)
- **License**: GNU Lesser General Public License (LGPL) v3 (built with `--enable-version3`, `--disable-libx264`, `--disable-libx265`, without `--enable-gpl`; see `FFMPEG_LICENSE.txt`)
- **H.264 Encoding Strategy**:
  - Hardware encoders detected at runtime: `h264_qsv` (Intel Quick Sync), `h264_amf` (AMD AMF), `h264_nvenc` (NVIDIA NVENC)
  - OS / LGPL-compatible software fallbacks: `h264_mf` (Windows Media Foundation), `libopenh264` (Cisco OpenH264, BSD-2-Clause)
  - GPL libraries (`libx264`, `libx265`) are **NOT** included or linked.

## Bundled Fonts (SIL Open Font License 1.1)
All bundled fonts are open-license typefaces allowing free redistribution inside commercial and non-commercial software. Full license text is bundled at `public/fonts/OFL.txt` and `src-tauri/fonts/OFL.txt`.

- **Noto Sans Devanagari** (`NotoSansDevanagari.ttf`) — Google Noto Fonts — SIL Open Font License 1.1 (supports Hindi/Devanagari conjuncts and Latin)
- **Noto Sans** (`NotoSans.ttf`) — Google Noto Fonts — SIL Open Font License 1.1
- **Hind Bold** (`Hind-Bold.ttf`) — Indian Type Foundry (Google Fonts) — SIL Open Font License 1.1 (Hindi/Devanagari + Latin display titles)
- **Poppins Bold** (`Poppins-Bold.ttf`) — Indian Type Foundry (Google Fonts) — SIL Open Font License 1.1 (Hindi/Devanagari + Latin bold titles)

## Offline AI Sidecars & On-Demand Models (Phase 3)
All AI features are optional and run strictly offline on local hardware after user-initiated on-demand model downloads.
- **whisper.cpp** (`whisper-cli.exe`, `whisper.dll`, `ggml.dll`, `ggml-base.dll`, `ggml-cpu-*.dll`, release `b5907`) — MIT License — Local speech-to-text transcription and captioning
- **Whisper GGML Quantized Models** (`ggml-tiny-q5_1.bin`, `ggml-tiny.bin`, `ggml-base-q5_1.bin`, `ggml-small-q5_1.bin` from `ggerganov/whisper.cpp` on Hugging Face) — MIT License — Downloaded on demand with exact file sizes displayed prior to download
- **Silero VAD GGML** (`ggml-silero-v5.1.2.bin` from `ggml-org/whisper-vad`) — MIT License — Downloaded on demand for Voice Activity Detection
- **RNNoise Neural Models** (`bd.rnnn` from `GregorR/rnnoise-models`) — Uncopyrightable neural network weights / public domain (`README.md`) — Used via LGPL FFmpeg's `arnndn` speech denoiser filter
- **OpenCV Haar Frontal Face Cascade** (`haarcascade_frontalface_alt2.xml` from `opencv/opencv`) — Intel License Agreement for Open Source Computer Vision Library — Downloaded on demand for 16:9 to 9:16 face-centered Auto Reframe

## Application Framework & Libraries
- **Tauri 2 (`tauri`, `tauri-plugin-dialog`, `tauri-plugin-updater`)** — Apache-2.0 / MIT
- **React 19, Lucide Icons (`lucide-react`), MP4Box.js (`mp4box`), Tailwind CSS** — MIT / BSD-3-Clause
- **Rust Crates (`tokio`, `serde`, `serde_json`, `sysinfo`, `sha2`, `uuid`, `dirs`)** — MIT / Apache-2.0 (see Cargo lockfile for full transitive tree; zero GPL video encoder libraries linked)
