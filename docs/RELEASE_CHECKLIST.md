# Release Checklist & Legal / License Audit

## 1. Automated Build & Pre-Release Verification Checklist
- [ ] **GPL Exclusion Audit (Zero `libx264` / `libx265`):**
  - Verified FFmpeg `-buildconf` flags:
    - `--enable-version3` (NO `--enable-gpl` anywhere)
    - `--disable-libx264`
    - `--disable-libx265`
    - `--disable-libxavs2`, `--disable-libxvid`, `--disable-frei0r`, `--disable-librubberband`, `--disable-libvidstab`
    - Enabled H.264 codecs: `--enable-libvpl` (QSV), `--enable-amf` (AMD), `--enable-ffnvcodec` (NVIDIA), `--enable-libopenh264` (Cisco OpenH264 BSD-2-Clause), OS `h264_mf` (Windows Media Foundation).
  - App startup self-check verifies `!enc_list.contains("libx264") && !enc_list.contains("libx265")`.
- [ ] **Zero Secrets / Credentials Scan (Mandatory):**
  - Confirm ZERO `.key`, `.pem`, `.env`, private updater keys, or credentials exist inside project root, `dist/`, `src-tauri/`, or installer payload.
  - Only the Minisign **public key** string (`pubkey`) resides in `src-tauri/tauri.conf.json`. Private signing keys live strictly outside the workspace (`%USERPROFILE%\.tauri_updater_vault\`).
- [ ] **Watermark-Free Guarantee:**
  - Verified preview and 1080p MP4 export outputs carry zero watermarks in all modes (`9:16`, `16:9`, `1:1`).
- [ ] **Bundle & Uninstaller Check:**
  - Windows per-user MSI installer (`MitFlipper Video Editor_0.1.0_x64_en-US.msi` via `src-tauri/wix/per-user.wxs` with `ALLUSERS=2`, `MSIINSTALLPERUSER=1`) installs to `%LOCALAPPDATA%\Programs\MitFlipper Video Editor` without Administrator UAC prompt (NSIS `currentUser` config also retained in `tauri.conf.json`; note unsigned `nsis_tauri_utils.dll` can trigger Windows Defender PUA false positives, whereas WiX MSI builds cleanly without AV warnings).
  - `.vproj` file association registers under `HKCU\Software\Classes\.vproj` and opens the target `.vproj` when launched with file path argument.
  - Bundled `fonts/` (SIL OFL 1.1), `whisper/` (`whisper-cli.exe` + `whisper.dll` + `ggml*.dll`), and `binaries/` (`ffmpeg`, `ffprobe`) reside alongside installation resources.

---

## 2. Clean Windows Install Test Protocol
Perform this pass on a clean Windows 10/11 VM or non-admin standard user account before public download:
1. Double-click `MitFlipper Video Editor_0.1.0_x64_en-US.msi` from a standard non-admin account -> confirm installs to `%LOCALAPPDATA%\Programs\MitFlipper Video Editor` without Admin elevation.
2. Launch `MitFlipper Video Editor` -> confirm **First-Run Hardware & Encoder Check** dialog displays working H.264 encoders + LGPL badge.
3. Verify VC++ runtime check: ensure Microsoft Visual C++ 2015–2022 Redistributable (x64) is present (required by `whisper-cli.exe` / `ggml-base.dll`; note installer check or FAQ link if bare VM lacks `VCRUNTIME140.dll`).
4. Verify WebView2 Runtime is available (preinstalled on Windows 11 and modern Windows 10).
5. Save a test `.vproj`, close app, double-click the `.vproj` file in Explorer -> confirm Windows opens `Video Editor` directly with the project loaded.
6. Verify AI optional downloads show exact MB BEFORE download (`30.7 MB`, `56.9 MB`, `181.3 MB`, etc.) and cancel cleanly.
7. Run Windows Settings -> Installed Apps -> Uninstall `Video Editor` -> confirm clean shortcut & binary removal without breaking saved `.vproj` documents.

---

## 3. Items to Verify With a Lawyer Before Public Distribution
Review every point below with IP / open-source counsel before publishing publicly on a commercial website:
1. **LGPLv3 Compliance for FFmpeg (`ffmpeg-x86_64-pc-windows-msvc.exe` & `ffprobe`):**
   - We invoke FFmpeg strictly out-of-process as sidecar binaries compiled under LGPLv3 (no GPL flags). Verify bundled `FFMPEG_LICENSE.txt` and source-offer link to BtbN's exact build scripts/version (`n8.1.4-6-gb017be31ff-20261208`) satisfy LGPLv3 Section 4 reproduction/notice requirements.
2. **H.264 Codec Patent Licensing (MPEG-LA / Via LA):**
   - Cisco covers end-user binary distribution of OpenH264 (`libopenh264`) only when downloaded or bundled under Cisco's Binary License conditions, OR hardware encoders (`h264_qsv`, `h264_amf`, `h264_nvenc`, `h264_mf`) leverage vendor/Windows OS codecs. Confirm whether your distribution volume triggers patent pool royalties or whether Cisco OpenH264 / OS Media Foundation coverage applies to your commercial model.
3. **Microsoft VC++ Redistributable (`VCRUNTIME140.dll`, `MSVCP140.dll`) & Whisper CPU Backend:**
   - `whisper-cli.exe` dynamically links Microsoft VC++ 2015–2022 Runtime. Verify bundling/linking instructions or direct Microsoft redistributable download prompt cleanly meets Microsoft EULA terms.
4. **OpenCV Haar Cascade (`haarcascade_frontalface_alt2.xml`):**
   - Distributed on-demand under the Intel License Agreement for Open Source Computer Vision Library (notice the third clause restricting endorsement use of "Intel Corporation").
5. **Privacy Policy & India DPDP / GDPR Disclosure:**
   - Verify published `PRIVACY.md` matches actual behavior (`0` telemetry without explicit user opt-in; local AI downloads direct from Hugging Face / GitHub over HTTPS).

---

## 4. Final Manual Checklist (Owner Hand-Off Actions)
1. **Generate Production Updater Keypair (Offline Private Vault):**
   - Run `npx tauri signer generate -w C:\Users\sende\.tauri_updater_vault\prod.key` (set a strong password!), paste `.pub` into `src-tauri/tauri.conf.json`, keep `.key` strictly off GitHub & servers.
2. **Update Release Endpoint URL in `tauri.conf.json`:**
   - Verified `"https://github.com/mitcreate/mitflipper-video-editor/releases/latest/download/latest.json"` points to your public release feed.
3. **Optional Windows Code Signing Certificate (SmartScreen Fix):**
   - Purchase an Authenticode / EV / Azure Trusted Signing certificate if distributing broadly so Windows SmartScreen stops warning "Windows protected your PC". (See `docs/CODE_SIGNING_AND_UPDATER.md`).
4. **Host Update Manifest & Installer:**
   - Build release installer with `TAURI_SIGNING_PRIVATE_KEY` set -> upload `Video Editor_<ver>_x64-setup.exe`, `.sig`, and generated `latest.json` (template at `docs/updates/latest.json.example`) to your GitHub Release or static site.
5. **Legal Review Sign-Off:**
   - Complete Section 3 counsel check, customize contact email in `docs/PRIVACY.md`, and deploy website landing page (`docs/LANDING_PAGE_OUTLINE.md`).
