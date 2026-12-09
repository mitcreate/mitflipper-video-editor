# Windows Code Signing, SmartScreen & Signed Auto-Updater Guide

## 1. What Happens Without Windows Code Signing (SmartScreen Warnings)
- Windows builds two distinct trust layers around desktop `.exe` installers:
  1. **Executable Reputation (Authenticode / EV Certificate):** Identifies *who* published `Video Editor_0.1.0_x64-setup.exe`.
  2. **Updater Payload Integrity (Tauri Ed25519 / Minisign):** Ensures an auto-update download genuinely came from your private release key (`tauri-plugin-updater`).
- **If the installer is unsigned (`no Authenticode cert`):**
  - Windows Defender SmartScreen displays *"Windows protected your PC — Microsoft Defender SmartScreen prevented an unrecognized app from starting"* until enough users click **More info -> Run anyway**, OR until you sign releases with a trusted certificate.
  - Note: Unsigned builds are completely fine for personal use and trusted friends (they simply click **More info -> Run anyway** once).
- **Recommended Signing Paths Before Public Website Launch:**
  - **Azure Trusted Signing** (~US\$9.99/month for individual/organization): Immediately gives Microsoft SmartScreen trust cleanly integrated with Tauri `signCommand`.
  - **DigiCert / Sectigo EV Code Signing** (HSM token / cloud KMS): Instant SmartScreen reputation.

---

## 2. How the Signed Auto-Updater Works
`Video Editor` uses `@tauri-apps/plugin-updater` + `"createUpdaterArtifacts": true`:
1. Your **Public Key** (`pubkey`) sits inside `src-tauri/tauri.conf.json`.
2. Your **Private Key** lives strictly outside the repository (e.g., `C:\Users\sende\.tauri_updater_vault\videoeditor.key`) and is passed ONLY at release build time via:
   ```powershell
   $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content "C:\Users\sende\.tauri_updater_vault\videoeditor.key" -Raw
   npx tauri build --bundles msi
   ```
3. Tauri outputs:
   - `src-tauri/target/release/bundle/msi/MitFlipper Video Editor_<ver>_x64_en-US.msi`
   - `src-tauri/target/release/bundle/msi/MitFlipper Video Editor_<ver>_x64_en-US.msi.sig`
4. Copy the exact contents of `.sig` into `latest.json` (see `docs/updates/latest.json.example`) and upload both files to a static host or GitHub Releases.
5. When a user clicks **Check Signed Updates** in Settings, `tauri-plugin-updater` downloads `latest.json`, verifies the Ed25519 `.sig` cryptographic signature against the embedded `pubkey`, and refuses to install any tampered or unverified binary.
