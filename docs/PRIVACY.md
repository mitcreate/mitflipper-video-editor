# Privacy Policy Notes (Offline-First Desktop Editor)

**MitFlipper Video Editor (`com.mitflipper.videoeditor`)** is built as a local-first Windows desktop editor:
1. **No Account or Cloud Upload Required:** All video editing, proxy generation, waveform caching, text rendering, captions, audio mixing, and MP4 exports run strictly on your local CPU/GPU. Your video files never leave your computer.
2. **Optional On-Demand AI Models:** Speech-to-text (`whisper.cpp`), Voice Activity Detection (`Silero VAD`), voice denoising (`RNNoise`), and face tracking (`OpenCV Haar Cascade`) run 100% locally. Models are downloaded only when you explicitly click download in the AI panel directly from official Hugging Face / GitHub hosts.
3. **Strictly Opt-In Local Crash Logging:** Crash reporting is **OFF by default**. When opted in inside **Settings**, panic/error summaries (with Windows user profile folders scrubbed to `%USERPROFILE%`) are written ONLY to your local `%LOCALAPPDATA%\com.mitflipper.videoeditor\logs\crash.log` so you can review and manually attach them using **Copy Diagnostics** if filing a bug report. Zero silent telemetry is transmitted.
4. **Signed Update Checks:** Clicking **Check Signed Updates** (or checking configured update endpoints) performs a read-only HTTPS GET for `latest.json` without transmitting personal identifiers.
