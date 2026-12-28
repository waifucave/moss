; MOSS's additions to the NSIS installer electron-builder makes (apps/moss/electron-builder.yml, nsis.include); MOSS Code's are
; installer.nsh, its twin, which explains the steps. The two apps share ONE engine and ONE login start (spec §3.1: removing one app
; leaves the other working). A per-user install of each app lives in its own folder under %LOCALAPPDATA%\Programs, named by the app's
; package name (@waifucavemoss-desktop, @waifucavemoss-moss: electron-builder's per-user default).
;
; Before electron-builder's own check for running programs: an uninstall with MOSS Code installed stops the engine and the host
; (`autostart stop`) and hands login start to MOSS Code (`autostart refresh --leaving <this folder>`); the last app's uninstall removes
; it (`autostart remove`); an upgrade stops the engine and keeps login start (`autostart stop`).

; electron-builder includes these itself only when customCheckAppRunning is not defined; its own check (_CHECK_APP_RUNNING) needs them.
!include "getProcessInfo.nsh"
; The folder of this file, for unpack-and-move.nsh.
!define MOSS_NSH_DIR "${__FILEDIR__}"
Var pid

; The hook's paths are its own variables, never a $R register: electron-builder's flag tests (${isUpdated} writes $R9 "true"/"false")
; and its other macros use those freely. The other app's command is used only by the uninstaller (a variable never referenced fails the
; build: makensis runs with -WX).
Var mossCoreSelf
!ifdef BUILD_UNINSTALLER
  Var mossCoreOther
!endif

; One line in the home's log (%USERPROFILE%\.moss\logs\installer-hooks.log), only when the home exists (never created here).
!macro mossHookLog LINE
  ${If} ${FileExists} "$PROFILE\.moss\*.*"
    CreateDirectory "$PROFILE\.moss\logs"
    FileOpen $2 "$PROFILE\.moss\logs\installer-hooks.log" a
    FileSeek $2 0 END
    FileWrite $2 "${LINE}$\r$\n"
    FileClose $2
  ${EndIf}
!macroend

; The engine's command, without a console window; its exit and output go to the home's log.
!macro mossCli CLI ARGS WHAT
  nsExec::ExecToStack '"${CLI}" ${ARGS}'
  Pop $0
  Pop $1
  !insertmacro mossHookLog "$INSTDIR: moss-core ${WHAT} (${CLI}): exit $0: $1"
!macroend

; An uninstall: whatever still runs from the home's engine folder (the engine, its link and plugin processes) gets 20 s to leave
; after the engine was asked to stop, and is then ended, so nothing of the engine outlives it.
!macro mossEngineGone
  System::Call 'kernel32::SetEnvironmentVariable(t "MOSS_HOOK_BIN", t "$PROFILE\.moss\bin\")i.r0'
  nsExec::ExecToStack `"$PowerShellPath" -NoProfile -NonInteractive -Command "$$b = $$env:MOSS_HOOK_BIN; $$left = { @(Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$b, [StringComparison]::OrdinalIgnoreCase) }) }; $$t = [Diagnostics.Stopwatch]::StartNew(); while ((& $$left).Count -gt 0 -and $$t.Elapsed.TotalSeconds -lt 20) { Start-Sleep -Milliseconds 500 }; $$n = (& $$left).Count; & $$left | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }; Write-Output ('still running after 20 s, ended: ' + $$n)"`
  Pop $0
  Pop $1
  !insertmacro mossHookLog "$INSTDIR: the engine's processes: exit $0: $1"
!macroend

; The installer carries identical Electron files once. Copy from this installation
; only, after extraction (including its fallback), replacing any old version.
!macro mossHostCopy REL
  System::Call 'kernel32::CopyFileW(w "$INSTDIR\${REL}", w "$INSTDIR\resources\host\${REL}", i 0) i .r0'
  ${If} $0 == 0
    SetErrorLevel 1
    Abort "$(decompressionFailed)"
  ${EndIf}
!macroend

; Run before registration, independently of electron-builder's own customFiles_x64
; (generated if the app contains media it packs separately).
!macro mossHostFiles
  !define MOSS_HOST_FILES_HANDLED
  Push $0
  !include "${PROJECT_DIR}\out\host-copies.nsh"
  Pop $0
  !ifdef ESTIMATED_SIZE
    !define /math MOSS_INSTALLED_KB ${ESTIMATED_SIZE} + ${MOSS_HOST_COPY_KB}
    !undef ESTIMATED_SIZE
    !define ESTIMATED_SIZE ${MOSS_INSTALLED_KB}
  !endif
!macroend

; "Open with" for any file (it goes into a message, unsent): listed there beside the others, and never made the program a file opens with
; by itself, which electron-builder's own fileAssociations would do.
!macro customInstall
  !ifndef MOSS_UNPACKS_BESIDE
    !error "packaging/windows/unpack-and-move.nsh wasn't used: electron-builder unpacked and copied the program its own way"
  !endif
  !ifndef MOSS_HOST_FILES_HANDLED
    !error "the Windows installer did not restore the host's shared files"
  !endif
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "Software\Classes\*\OpenWithList\${APP_EXECUTABLE_FILENAME}" "" ""
!macroend

!macro customUnInstall
  ; What an install that was ended midway left beside the program's folder.
  RMDir /r "$INSTDIR.unpacking"
  DeleteRegKey HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
  DeleteRegKey HKCU "Software\Classes\*\OpenWithList\${APP_EXECUTABLE_FILENAME}"
!macroend

!macro customCheckAppRunning
  ; The installer is a 32-bit program, and $SYSDIR is Windows' 32-bit folder for it. The PowerShell there takes 10 to 14 s for its
  ; first start on a computer, the 64-bit one 1 s: that one runs the checks, and the 32-bit one only where there is no other.
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $PowerShellPath "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  !ifndef BUILD_UNINSTALLER
    !include "${MOSS_NSH_DIR}\unpack-and-move.nsh"
  !endif
  ${If} ${FileExists} "$INSTDIR\resources\daemon\moss-core.exe"
    StrCpy $mossCoreSelf "$PROFILE\.moss\bin\daemon\moss-core.exe"
    ${IfNot} ${FileExists} "$mossCoreSelf"
      StrCpy $mossCoreSelf "$INSTDIR\resources\daemon\moss-core.exe"
    ${EndIf}
    !ifdef BUILD_UNINSTALLER
      ${If} ${isUpdated}
        !insertmacro mossCli "$mossCoreSelf" "autostart stop" "autostart stop"
      ${ElseIf} ${FileExists} "$LOCALAPPDATA\Programs\@waifucavemoss-desktop\MOSS Code.exe"
        !insertmacro mossCli "$mossCoreSelf" "autostart stop" "autostart stop"
        !insertmacro mossEngineGone
        StrCpy $mossCoreOther "$PROFILE\.moss\bin\daemon\moss-core.exe"
        ${IfNot} ${FileExists} "$mossCoreOther"
          StrCpy $mossCoreOther "$LOCALAPPDATA\Programs\@waifucavemoss-desktop\resources\daemon\moss-core.exe"
        ${EndIf}
        !insertmacro mossCli "$mossCoreOther" `autostart refresh --leaving "$INSTDIR"` "autostart refresh --leaving"
      ${Else}
        !insertmacro mossCli "$mossCoreSelf" "autostart remove" "autostart remove"
        !insertmacro mossEngineGone
      ${EndIf}
    !else
      !insertmacro mossCli "$mossCoreSelf" "autostart stop" "autostart stop"
    !endif
  ${EndIf}
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend
