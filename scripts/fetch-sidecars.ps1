# Downloads official LGPL FFmpeg (BtbN n8.1) & MIT whisper.cpp x64 Windows sidecars
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$binDir = Join-Path $root 'src-tauri\binaries'
$whisperDir = Join-Path $root 'src-tauri\whisper'
$tmp = Join-Path $env:TEMP 'mitflipper_sidecar_dl'

New-Item -ItemType Directory -Force -Path $binDir, $whisperDir, $tmp | Out-Null

Write-Host '1/2 Fetching BtbN FFmpeg n8.1 LGPL Win64 build...'
$ffZip = Join-Path $tmp 'ffmpeg-lgpl.zip'
Invoke-WebRequest -Uri 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-lgpl-8.1.zip' -OutFile $ffZip -UseBasicParsing
Expand-Archive -Path $ffZip -DestinationPath (Join-Path $tmp 'ff') -Force
$ffExe = Get-ChildItem (Join-Path $tmp 'ff') -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
$fpExe = Get-ChildItem (Join-Path $tmp 'ff') -Recurse -Filter 'ffprobe.exe' | Select-Object -First 1
Copy-Item $ffExe.FullName (Join-Path $binDir 'ffmpeg-x86_64-pc-windows-msvc.exe') -Force
Copy-Item $fpExe.FullName (Join-Path $binDir 'ffprobe-x86_64-pc-windows-msvc.exe') -Force

Write-Host '2/2 Fetching whisper.cpp b5907 Win64 CPU binaries...'
$whZip = Join-Path $tmp 'whisper-bin-x64.zip'
Invoke-WebRequest -Uri 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip' -OutFile $whZip -UseBasicParsing
Expand-Archive -Path $whZip -DestinationPath (Join-Path $tmp 'wh') -Force
$relDir = Get-ChildItem (Join-Path $tmp 'wh') -Recurse -Filter 'whisper-cli.exe' | Select-Object -First 1
foreach ($pat in @('whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-*.dll')) {
  Copy-Item (Join-Path $relDir.DirectoryName $pat) $whisperDir -Force
}

Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
Write-Host 'Sidecars ready!'
