; Shared by both apps' uninstallers (installer.nsh and installer-moss.nsh include it).
; The last app's uninstall: what the sandbox's setup made in Windows goes too (packages/core/src/fence/win-uninstall.ts). With nothing set up it
; asks nothing; else Windows asks for permission once, as at the setup. Run from THIS install's engine: the home's may be an older one, which
; doesn't have the command. Whatever it answers, the uninstall goes on; what stays is said, with how to remove it (never in a silent uninstall,
; whose log line it is: installer-hooks.log). In Japanese where Windows is, else in English.
!macro mossSandboxGone
  nsExec::ExecToStack '"$INSTDIR\resources\daemon\moss-core.exe" sandbox uninstall'
  Pop $0
  Pop $1
  !insertmacro mossHookLog "$INSTDIR: moss-core sandbox uninstall: exit $0: $1"
  ${If} $0 == "5"
    ${If} $LANGUAGE == 1041
      MessageBox MB_OK|MB_ICONINFORMATION "ボットのコマンド用の保護領域は削除しましたが、いくつかのファイルを削除できませんでした。ファイル名は次のログにあります。手動で削除できます。$\r$\n$\r$\n$PROFILE\.moss\logs\installer-hooks.log" /SD IDOK
    ${Else}
      MessageBox MB_OK|MB_ICONINFORMATION "The protected area for bots' commands is gone, but some of its files couldn't be deleted. This log names them, and you can delete them yourself:$\r$\n$\r$\n$PROFILE\.moss\logs\installer-hooks.log" /SD IDOK
    ${EndIf}
  ${ElseIf} $0 != "0"
  ${AndIf} $0 != "error"
    ${If} $LANGUAGE == 1041
      StrCpy $2 "削除するには、MOSS をもう一度インストールしてから削除し、Windows の確認で「はい」を選んでください。"
      ${If} ${FileExists} "$PROFILE\.moss\bin\daemon\moss-core.exe"
        StrCpy $2 '削除するには、Windows キー + R を押して次を入力し、Windows の確認で「はい」を選んでください。$\r$\n$\r$\n"$PROFILE\.moss\bin\daemon\moss-core.exe" sandbox uninstall'
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION "ボットのコマンドのために Windows に作った保護領域を削除できませんでした。残っているもの: 名前が moss-sb- で始まるアカウント、タスク MOSS Sandbox Reset と MOSS Sandbox Reap、フォルダー $PROGRAMFILES64\MOSS Sandbox。$\r$\n$\r$\n$2$\r$\n$\r$\nボット、セッション、設定はそのまま残ります。" /SD IDOK
    ${Else}
      StrCpy $2 "To remove it, install MOSS again, remove it, and answer Yes when Windows asks."
      ${If} ${FileExists} "$PROFILE\.moss\bin\daemon\moss-core.exe"
        StrCpy $2 'To remove it, press Windows+R, enter this, and answer Yes when Windows asks:$\r$\n$\r$\n"$PROFILE\.moss\bin\daemon\moss-core.exe" sandbox uninstall'
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION "The protected area MOSS made in Windows for bots' commands couldn't be removed. Still there: the accounts whose names begin with moss-sb-, the tasks MOSS Sandbox Reset and MOSS Sandbox Reap, and the folder $PROGRAMFILES64\MOSS Sandbox.$\r$\n$\r$\n$2$\r$\n$\r$\nYour bots, sessions and settings stay." /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend
