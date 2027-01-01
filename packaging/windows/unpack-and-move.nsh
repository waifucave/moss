; Both apps' installers (installer.nsh and installer-moss.nsh): the one part of electron-builder's NSIS script MOSS replaces,
; `extractUsing7za` (app-builder-lib/templates/nsis/include/extractAppPackage.nsh). electron-builder's unpacks the program in the
; temporary folder and then copies all of it into the program's folder: on Windows that second writing of 2.1 GB took 30 of a first
; install's 95 s. This one unpacks in a folder beside the program's folder, so on the same disk and with the same rights, and moves
; what is there into place, which takes under a second.
;
; A move can fail: a virus scan or another program holds a new file for a moment, or something of an older install is still in the
; program's folder. It is tried for three seconds; then what is not moved yet is copied as electron-builder copies it, with its own
; tries, its question to the person and its last resort. What was moved before that is whole, so the install ends whole either way.
;
; The hook reads this file inside `customCheckAppRunning`, which the install section runs after electron-builder's own part was read
; and before it is used. scripts/release/windows-unpack.ts stops the build when electron-builder's part changes, and `customInstall`
; when this one was not used.
!macroundef extractUsing7za
Var /GLOBAL mossUnpack
Var /GLOBAL mossFind
Var /GLOBAL mossName
Var /GLOBAL mossTry

; Only MOSS carries a second Electron tree. Copy the equal files from this
; installation, replacing any old version. A failed copy fails the install.
!macro mossHostCopy REL
  ; Removed first: the file there may be a second name of the other app's (engine one-copy), which a write would change.
  Delete "$INSTDIR\resources\host\${REL}"
  System::Call 'kernel32::CopyFileW(w "$INSTDIR\${REL}", w "$INSTDIR\resources\host\${REL}", i 0) i .r0'
  ${If} $0 == 0
    SetErrorLevel 1
    Abort "$(decompressionFailed)"
  ${EndIf}
!macroend

!macro extractUsing7za FILE
  !define MOSS_UNPACKS_BESIDE
  Push $OUTDIR
  StrCpy $mossUnpack "$INSTDIR.unpacking"
  ; What an install that was ended midway left there.
  RMDir /r "$mossUnpack"
  ClearErrors
  CreateDirectory "$mossUnpack"
  ${If} ${Errors}
    StrCpy $mossUnpack "$PLUGINSDIR\7z-out"
    CreateDirectory "$mossUnpack"
  ${EndIf}
  ClearErrors
  SetOutPath "$mossUnpack"
  Nsis7z::Extract "${FILE}"
  Pop $R0
  SetOutPath $R0

  ; One after the other, whatever is first in the folder, until nothing is left.
  MoveNext7za:
    FindFirst $mossFind $mossName "$mossUnpack\*.*"
  NameNext7za:
    StrCmp $mossName "." SkipName7za
    StrCmp $mossName ".." SkipName7za HaveName7za
  SkipName7za:
    FindNext $mossFind $mossName
    Goto NameNext7za
  HaveName7za:
    FindClose $mossFind
    StrCmp $mossName "" MovedAll7za
    StrCpy $mossTry 0

  MoveOne7za:
    ClearErrors
    Rename "$mossUnpack\$mossName" "$OUTDIR\$mossName"
    IfErrors 0 MoveNext7za
    ; Something of that name is there already: only a copy goes into it.
    IfFileExists "$OUTDIR\$mossName" CopyRest7za
    IntOp $mossTry $mossTry + 1
    IntCmp $mossTry 10 CopyRest7za
    Sleep 300
    Goto MoveOne7za

  MovedAll7za:
    !insertmacro mossHookLog "$INSTDIR: the program's files were moved into place"
    Goto DoneExtract7za

  CopyRest7za:
    !insertmacro mossHookLog "$INSTDIR: $mossName couldn't be moved into place, so the rest is copied"

  ; What is still there under a name about to be copied goes first. A file there may be a second name of the other app's
  ; (engine one-copy): a copy or an extract over it would write into both.
    FindFirst $mossFind $mossName "$mossUnpack\*.*"
  Clear7za:
    StrCmp $mossName "" Cleared7za
    StrCmp $mossName "." ClearNext7za
    StrCmp $mossName ".." ClearNext7za
    RMDir /r "$OUTDIR\$mossName"
    Delete "$OUTDIR\$mossName"
  ClearNext7za:
    FindNext $mossFind $mossName
    Goto Clear7za
  Cleared7za:
    FindClose $mossFind

  ; From here electron-builder's own part, over the same folder.
  StrCpy $R1 0

  LoopExtract7za:
    IntOp $R1 $R1 + 1

    ClearErrors
    CopyFiles /SILENT "$mossUnpack\*" $OUTDIR
    IfErrors 0 DoneExtract7za

    DetailPrint `Can't modify "${PRODUCT_NAME}"'s files.`
    ${if} $R1 < 5
      Goto RetryExtract7za
    ${else}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDCANCEL AbortExtract7za
    ${endIf}

    RMDir /r "$mossUnpack"
    Nsis7z::Extract "${FILE}"
    Goto DoneExtract7za

  AbortExtract7za:
    RMDir /r "$mossUnpack"
    Quit

  RetryExtract7za:
    Sleep 1000
    Goto LoopExtract7za

  DoneExtract7za:
    RMDir /r "$mossUnpack"
    !if "${APP_ID}" == "com.waifucave.moss"
      Push $0
      !include "${PROJECT_DIR}\out\host-copies.nsh"
      Pop $0
      !ifdef ESTIMATED_SIZE
        !define /math MOSS_INSTALLED_KB ${ESTIMATED_SIZE} + ${MOSS_HOST_COPY_KB}
        !undef ESTIMATED_SIZE
        !define ESTIMATED_SIZE ${MOSS_INSTALLED_KB}
      !endif
    !endif
!macroend
