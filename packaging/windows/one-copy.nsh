; Where the other app is installed too, what both carry is kept once (engine one-copy, packages/core/src/update/one-copy.ts).
; That reads gigabytes, so the setup does not wait for it: it starts the new engine with no window at all and below normal
; priority, and closes. A setup or an uninstall, of either app, ends a step that still runs and waits for it to be gone before
; it touches a file; the step only renames, so an ended one leaves both apps whole, and the next one finishes the work.
!ifndef BUILD_UNINSTALLER
; OTHER: the other app's own engine file.
!macro mossOneCopyStart OTHER
  StrCpy $3 '"$INSTDIR\resources\daemon\moss-core.exe" engine one-copy --other "${OTHER}" --log "$PROFILE\.moss\logs\installer-hooks.log"'
  ; It stands in the person's folder, never in one a setup replaces.
  StrCpy $4 "$PROFILE"
  ; STARTUPINFOW (68 bytes: the installer is 32-bit) and PROCESS_INFORMATION.
  System::Call '*(i 68, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0) p .r1'
  System::Call '*(p 0, p 0, i 0, i 0) p .r2'
  ; 0x08004000: CREATE_NO_WINDOW and BELOW_NORMAL_PRIORITY_CLASS. No handle of the setup's is passed on.
  System::Call 'kernel32::CreateProcessW(p 0, w r3, p 0, p 0, i 0, i 0x08004000, p 0, w r4, p r1, p r2) i .r0'
  ${If} $0 <> 0
    System::Call '*$2(p .r3, p .r4)'
    System::Call 'kernel32::CloseHandle(p r3)'
    System::Call 'kernel32::CloseHandle(p r4)'
  ${EndIf}
  System::Free $1
  System::Free $2
!macroend
!endif

!macro mossOneCopyEnd
  nsExec::ExecToStack `"$PowerShellPath" -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'moss-core.exe' -and $$_.CommandLine -like '* engine one-copy --other *' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue; Wait-Process -Id $$_.ProcessId -Timeout 20 -ErrorAction SilentlyContinue }"`
  Pop $0
  Pop $1
!macroend
