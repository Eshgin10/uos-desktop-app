Unicode true
; Release builds must sign both the generated uninstaller and final installer.
!ifdef SIGN_RELEASE
!uninstfinalize 'powershell.exe -NoProfile -NonInteractive -File "sign-release.ps1" -Artifact "%1"' = 0
!finalize 'powershell.exe -NoProfile -NonInteractive -File "sign-release.ps1" -Artifact "%1"' = 0
!endif
!define MUI_ICON "..\src\app\assets\utopia.ico"
!define MUI_UNICON "..\src\app\assets\utopia.ico"
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"
Name "Utopia"
OutFile "../downloads/Utopia-Setup.exe"
InstallDir "$LOCALAPPDATA\UOS\Desktop"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 16
BrandingText "Utopia - Your world, a little lighter"
VIProductVersion "0.19.10.0"
VIAddVersionKey /LANG=1033 "ProductName" "Utopia"
VIAddVersionKey /LANG=1033 "FileDescription" "Utopia Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "0.19.10"
VIAddVersionKey /LANG=1033 "ProductVersion" "0.19.10"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Utopia"
!define MUI_CUSTOMFUNCTION_GUIINIT ConfirmUpdateReady
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to Utopia"
!define MUI_WELCOMEPAGE_TEXT "A little room for possibility.$\r$\n$\r$\nSetup will install Utopia on your computer. It downloads the required runtime (about 150 MB) on the first installation.$\r$\n$\r$\nConnect to the internet and quit any running copy of Utopia before continuing.$\r$\n$\r$\nEach installation starts a fresh UOS session. Your files and saved reports are kept."
!define MUI_COMPONENTSPAGE_TEXT_TOP "Choose your shortcuts, then click Install. Utopia will download what it needs."
!define MUI_FINISHPAGE_TITLE "Utopia is ready"
!define MUI_FINISHPAGE_TEXT "Utopia is installed.$\r$\n$\r$\nOpen Utopia and continue where you left off."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open Utopia now"
!define MUI_FINISHPAGE_RUN_FUNCTION "LaunchUtopia"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Utopia requires 64-bit Windows 10 or newer."
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "Utopia requires Windows 10 or newer."
    Abort
  ${EndIf}
FunctionEnd
Function ConfirmUpdateReady
  ; Only acknowledge once the actual setup UI is initialized. A blocked or
  ; missing installer must never cause the running app to quit.
  ${GetParameters} $2
  ClearErrors
  ${GetOptions} $2 "/UTOPIA_READY=" $0
  ${If} ${Errors}
    ReadEnvStr $0 "UTOPIA_UPDATE_READY"
  ${EndIf}
  ; Preserve the update marker for the runtime's bounded wait for app exit.
  ${If} $0 != ""
    System::Call 'kernel32::SetEnvironmentVariable(t "UTOPIA_UPDATE_READY", t r0) i .r3'
  ${EndIf}
  ${If} $0 != ""
    ClearErrors
    FileOpen $1 "$0" w
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "The update request expired. Close this setup and try updating again from Utopia."
      Abort
    ${EndIf}
    FileWrite $1 "ready"
    FileClose $1
  ${EndIf}
FunctionEnd
Function LaunchUtopia
  Exec '"$INSTDIR\Runtime-45.3.2\electron.exe" "$INSTDIR\app"'
FunctionEnd
Section "Utopia app and Chrome companion (required)" SEC_APP
  SectionIn RO
  SetShellVarContext current
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "install-runtime.ps1"
  DetailPrint "Installing Utopia for your Windows account..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-runtime.ps1" -InstallRoot "$INSTDIR" -DownloadPath "$PLUGINSDIR\runtime.zip"'
  Pop $0
  ${If} $0 != 0
    ${If} $0 == 20
      MessageBox MB_OK|MB_ICONEXCLAMATION "Utopia is running. Right-click its system-tray icon and choose Quit, then run setup again."
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Setup could not prepare Utopia. Check your internet connection and the installation details, then try again."
    ${EndIf}
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR\app"
  ClearErrors
  File /r "..\src\app\*.*"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Some files could not be installed. Quit Utopia and run setup again."
    SetErrorLevel 1
    Abort
  ${EndIf}
  ; A new installation starts a fresh UOS session, even for the same version.
  ${GetTime} "" "L" $1 $2 $3 $4 $5 $6 $7
  System::Call 'kernel32::GetTickCount() i .r0'
  ClearErrors
  FileOpen $8 "$INSTDIR\app\install-generation" w
  FileWrite $8 "$3-$2-$1-$5-$6-$7-$0"
  FileClose $8
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Setup could not prepare a fresh profile. Please run Setup again."
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall Utopia.exe"
  CreateDirectory "$SMPROGRAMS\Utopia"
  CreateShortcut "$SMPROGRAMS\Utopia\Utopia.lnk" "$INSTDIR\Runtime-45.3.2\electron.exe" '"$INSTDIR\app"' "$INSTDIR\app\assets\utopia.ico" 0
  CreateShortcut "$SMPROGRAMS\Utopia\Uninstall Utopia.lnk" "$INSTDIR\Uninstall Utopia.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "DisplayName" "Utopia"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "DisplayVersion" "0.19.10"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "Publisher" "Utopia"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "DisplayIcon" "$INSTDIR\app\assets\utopia.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "UninstallString" '"$INSTDIR\Uninstall Utopia.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia" "NoRepair" 1
SectionEnd
Section "Desktop shortcut" SEC_DESKTOP
  CreateShortcut "$DESKTOP\Utopia.lnk" "$INSTDIR\Runtime-45.3.2\electron.exe" '"$INSTDIR\app"' "$INSTDIR\app\assets\utopia.ico" 0
SectionEnd
!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_APP} "Utopia and the Chrome companion. The required runtime is downloaded if missing."
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_DESKTOP} "Add Utopia to your desktop so it is easy to open."
!insertmacro MUI_FUNCTION_DESCRIPTION_END
Function un.onInit
  SetShellVarContext current
  MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Quit Utopia from its system-tray icon before uninstalling.$\r$\n$\r$\nYour conversations and saved settings will be kept." IDOK +2
  Abort
FunctionEnd
Section "Uninstall"
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\app\assets\utopia.ico"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Utopia is still running or its files are in use. Quit it from the system tray and try uninstalling again."
    Abort
  ${EndIf}
  Delete "$DESKTOP\Utopia.lnk"
  Delete "$SMPROGRAMS\Utopia\Utopia.lnk"
  Delete "$SMPROGRAMS\Utopia\Uninstall Utopia.lnk"
  RMDir "$SMPROGRAMS\Utopia"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\Runtime-45.3.2"
  Delete "$INSTDIR\Uninstall Utopia.exe"
  RMDir "$INSTDIR"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "UOS"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Utopia"
SectionEnd



