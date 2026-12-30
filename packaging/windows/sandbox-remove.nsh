; Shared by both apps' uninstallers (installer.nsh and installer-moss.nsh include it).
; The last app's uninstall: what the sandbox's setup made in Windows goes too (packages/core/src/fence/win-uninstall.ts). With nothing set up it
; asks nothing; else Windows asks for permission once, as at the setup. Run from THIS install's engine: the home's may be an older one, which
; doesn't have the command. Whatever it answers, the uninstall goes on; what stays is said, with how to remove it (never in a silent uninstall,
; whose log line it is: installer-hooks.log, while the home is there). In Japanese where Windows is, else in English.
!macro mossSandboxGone
  nsExec::ExecToStack '"$INSTDIR\resources\daemon\moss-core.exe" sandbox uninstall'
  Pop $0
  Pop $1
  !insertmacro mossHookLog "$INSTDIR: moss-core sandbox uninstall: exit $0: $1"
  ${If} $0 == "5"
    ; The log lies in the home: without one, the folders the files are in are named instead.
    ReadEnvStr $2 "ProgramData"
    StrCpy $2 "$PROGRAMFILES64\MOSS Sandbox$\r$\n$2\MOSS Sandbox"
    ${If} $LANGUAGE == 1041
      StrCpy $3 "ファイルは次のフォルダーにあります。手動で削除できます。"
      ${If} ${FileExists} "$PROFILE\.moss\logs\installer-hooks.log"
        StrCpy $2 "$PROFILE\.moss\logs\installer-hooks.log"
        StrCpy $3 "ファイル名は次のログにあります。手動で削除できます。"
      ${EndIf}
      MessageBox MB_OK|MB_ICONINFORMATION "ボットのコマンド用の保護領域は削除しましたが、いくつかのファイルを削除できませんでした。$3$\r$\n$\r$\n$2" /SD IDOK
    ${Else}
      StrCpy $3 "They are in these folders, and you can delete them yourself:"
      ${If} ${FileExists} "$PROFILE\.moss\logs\installer-hooks.log"
        StrCpy $2 "$PROFILE\.moss\logs\installer-hooks.log"
        StrCpy $3 "This log names them, and you can delete them yourself:"
      ${EndIf}
      MessageBox MB_OK|MB_ICONINFORMATION "The protected area for bots' commands is gone, but some of its files couldn't be deleted. $3$\r$\n$\r$\n$2" /SD IDOK
    ${EndIf}
  ${ElseIf} $0 == "6"
    ; Its folder of records belongs to somebody else since: the way out is to give it back first.
    ReadEnvStr $3 "ProgramData"
    StrCpy $3 "$3\MOSS Sandbox"
    ${If} $LANGUAGE == 1041
      StrCpy $2 "その後、MOSS をもう一度インストールしてから削除してください。"
      ${If} ${FileExists} "$PROFILE\.moss\bin\daemon\moss-core.exe"
        StrCpy $2 'その後、Windows キー + R を押して次を入力し、Windows の確認で「はい」を選んでください。$\r$\n$\r$\n"$PROFILE\.moss\bin\daemon\moss-core.exe" sandbox uninstall'
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION 'ボットのコマンドのために Windows に作った保護領域は削除していません。フォルダー $3 の所有者が Windows の管理者ではなくなったため、MOSS はその中身を使いません。$\r$\n$\r$\n所有者を自分で変更した場合は、ターミナルを管理者として開き、次を入力してください。$\r$\n$\r$\ntakeown /a /r /skipsl /f "$3"$\r$\n$\r$\n$2$\r$\n$\r$\nボット、セッション、設定はそのまま残ります。' /SD IDOK
    ${Else}
      StrCpy $2 "Then install MOSS again and remove it."
      ${If} ${FileExists} "$PROFILE\.moss\bin\daemon\moss-core.exe"
        StrCpy $2 'Then press Windows+R, enter this, and answer Yes when Windows asks:$\r$\n$\r$\n"$PROFILE\.moss\bin\daemon\moss-core.exe" sandbox uninstall'
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION "The protected area MOSS made in Windows for bots' commands wasn't removed. Its folder $3 no longer belongs to Windows' administrators, so MOSS doesn't use what is in it.$\r$\n$\r$\nIf you changed the owner yourself, open Terminal as administrator and enter this:$\r$\n$\r$\ntakeown /a /r /skipsl /f $\"$3$\"$\r$\n$\r$\n$2$\r$\n$\r$\nYour bots, sessions and settings stay." /SD IDOK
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
