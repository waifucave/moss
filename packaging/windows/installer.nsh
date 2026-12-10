; MOSS Code's additions to the NSIS installer electron-builder makes (apps/desktop/electron-builder.yml, nsis.include); MOSS's are
; installer-moss.nsh, its twin. The two apps share ONE engine and ONE login start (spec §3.1: removing one app leaves the other working).
;
; Login start is the daemon's (moss-core autostart: a Task Scheduler task running moss-core supervise, and the host's on-demand task).
; This file reaches it only through that command, never through Task Scheduler itself; nsExec runs it without a console window and
; logs its output, and a failure is logged and the install or uninstall goes on.
;
; The engine and the host are stopped BEFORE electron-builder's own check for running programs (customCheckAppRunning, which runs
; first in the uninstaller's init and in the installer's section), so that check ends what is left in the install folder and nothing
; starts it again:
;   * an uninstall, the other app installed: `autostart stop` (the engine and its host stop, login start stays), then
;     `autostart refresh --leaving <this folder>` hands the definitions to the app that stays (the host's task runs its copy);
;   * an uninstall of the last app: `autostart remove` (the engine and the host stop, every task is deleted);
;   * an upgrade (the installer over an existing install, and the old uninstaller it runs with --updated): `autostart stop`, login
;     start kept, so the old files are free to replace; the app starts the engine again at its next launch.
; The command is the home's engine (%USERPROFILE%\.moss\bin\daemon, the copy the login item names), else this install's own; the hand-over
; runs from the home's engine, else the staying app's own.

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
      ${ElseIf} ${FileExists} "$LOCALAPPDATA\Programs\@waifucavemoss-moss\MOSS.exe"
        nsExec::ExecToLog '"$R9" autostart stop'
        Pop $0
        StrCpy $R8 "$PROFILE\.moss\bin\daemon\moss-core.exe"
        ${IfNot} ${FileExists} "$R8"
          StrCpy $R8 "$LOCALAPPDATA\Programs\@waifucavemoss-moss\resources\daemon\moss-core.exe"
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
