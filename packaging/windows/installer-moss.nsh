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
Var pid

!macro customCheckAppRunning
  ${If} ${FileExists} "$INSTDIR\resources\daemon\moss-core.exe"
    StrCpy $R9 "$PROFILE\.moss\bin\daemon\moss-core.exe"
    ${IfNot} ${FileExists} "$R9"
      StrCpy $R9 "$INSTDIR\resources\daemon\moss-core.exe"
    ${EndIf}
    !ifdef BUILD_UNINSTALLER
      ${If} ${isUpdated}
        nsExec::ExecToLog '"$R9" autostart stop'
        Pop $0
      ${ElseIf} ${FileExists} "$LOCALAPPDATA\Programs\@waifucavemoss-desktop\MOSS Code.exe"
        nsExec::ExecToLog '"$R9" autostart stop'
        Pop $0
        StrCpy $R8 "$PROFILE\.moss\bin\daemon\moss-core.exe"
        ${IfNot} ${FileExists} "$R8"
          StrCpy $R8 "$LOCALAPPDATA\Programs\@waifucavemoss-desktop\resources\daemon\moss-core.exe"
        ${EndIf}
        nsExec::ExecToLog '"$R8" autostart refresh --leaving "$INSTDIR"'
        Pop $0
      ${Else}
        nsExec::ExecToLog '"$R9" autostart remove'
        Pop $0
      ${EndIf}
    !else
      nsExec::ExecToLog '"$R9" autostart stop'
      Pop $0
    !endif
  ${EndIf}
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend
