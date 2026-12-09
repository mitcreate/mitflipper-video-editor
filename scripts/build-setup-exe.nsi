!include "MUI2.nsh"

!define PRODUCT_NAME "MitFlipper Video Editor"
!define PRODUCT_VERSION "0.1.0"
!define PRODUCT_PUBLISHER "MitCreate"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MitFlipperVideoEditor"

Name "${PRODUCT_NAME} ${PRODUCT_VERSION}"
OutFile "..\src-tauri\target\release\bundle\MitFlipper-Video-Editor-0.1.0-x64-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\MitFlipper Video Editor"
InstallDirRegKey HKCU "Software\MitCreate\MitFlipper Video Editor" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "..\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\src-tauri\icons\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\video-editor.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch MitFlipper Video Editor"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "MainApplication" SecMain
  SetOutPath "$INSTDIR"
  File "..\src-tauri\target\release\video-editor.exe"
  File "..\src-tauri\target\release\video_editor_lib.dll"
  File "..\src-tauri\target\release\ffmpeg.exe"
  File "..\src-tauri\target\release\ffprobe.exe"

  SetOutPath "$INSTDIR\fonts"
  File "..\src-tauri\fonts\*.*"

  SetOutPath "$INSTDIR\whisper"
  File "..\src-tauri\whisper\*.*"

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Start Menu & Desktop Shortcuts (Per-User)
  CreateDirectory "$SMPROGRAMS\${PRODUCT_NAME}"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk" "$INSTDIR\video-editor.exe"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}\Uninstall ${PRODUCT_NAME}.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\video-editor.exe"

  ; Registry & .vproj File Association (HKCU, No Admin Required)
  WriteRegStr HKCU "Software\MitCreate\MitFlipper Video Editor" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${PRODUCT_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\video-editor.exe"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  WriteRegStr HKCU "Software\Classes\.vproj" "" "MitFlipperVideoEditor.vproj"
  WriteRegStr HKCU "Software\Classes\MitFlipperVideoEditor.vproj" "" "MitFlipper Video Editor Project (.vproj)"
  WriteRegStr HKCU "Software\Classes\MitFlipperVideoEditor.vproj\DefaultIcon" "" '"$INSTDIR\video-editor.exe",0'
  WriteRegStr HKCU "Software\Classes\MitFlipperVideoEditor.vproj\shell\open\command" "" '"$INSTDIR\video-editor.exe" "%1"'
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${PRODUCT_NAME}"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\MitCreate\MitFlipper Video Editor"
  DeleteRegKey HKCU "Software\Classes\MitFlipperVideoEditor.vproj"
  RMDir /r "$INSTDIR\fonts"
  RMDir /r "$INSTDIR\whisper"
  Delete "$INSTDIR\video-editor.exe"
  Delete "$INSTDIR\video_editor_lib.dll"
  Delete "$INSTDIR\ffmpeg.exe"
  Delete "$INSTDIR\ffprobe.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
