# The sentences the last app's uninstaller shows when the sandbox couldn't be taken away (packaging/windows/sandbox-remove.nsh), compiled as the installers
# are and photographed on a runner's desktop: English and Japanese; with the home's engine there (the command) and without (install MOSS again); and
# for files alone (with the home's log, and without). A stand-in plays the engine and only answers the exit code.
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = "Stop"
if ($env:RUNNER_ENVIRONMENT -ne "github-hosted") { throw "a GitHub-hosted runner only" }
$Root = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$makensis = @("${env:ProgramFiles(x86)}\NSIS\makensis.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $makensis) { & choco install nsis --no-progress -y | Out-Null; $makensis = "${env:ProgramFiles(x86)}\NSIS\makensis.exe" }
$work = Join-Path $env:RUNNER_TEMP "uninstall-words"
New-Item -ItemType Directory -Force -Path $Out, (Join-Path $work "install\resources\daemon") | Out-Null
$csc = Join-Path $env:SystemRoot "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
Set-Content -LiteralPath (Join-Path $work "engine.cs") -Value 'class E { static int Main() { return int.Parse(System.Environment.GetEnvironmentVariable("WORDS_EXIT")); } }'
& $csc /nologo "/out:$(Join-Path $work 'install\resources\daemon\moss-core.exe')" (Join-Path $work "engine.cs")
if ($LASTEXITCODE -ne 0) { throw "the stand-in engine didn't compile" }
@'
Unicode true
!include "LogicLib.nsh"
Name "MOSS"
OutFile "${WORK}\words.exe"
RequestExecutionLevel user
SilentInstall silent
LoadLanguageFile "${NSISDIR}\Contrib\Language files\English.nlf"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\Japanese.nlf"
!macro mossHookLog LINE
!macroend
!include "${NSH}\sandbox-remove.nsh"
Function .onInit
  SetSilent normal
  StrCpy $INSTDIR "$EXEDIR\install"
  ReadEnvStr $LANGUAGE "WORDS_LANG"
  !insertmacro mossSandboxGone
  Quit
FunctionEnd
Section
SectionEnd
'@ | Set-Content -LiteralPath (Join-Path $work "words.nsi") -Encoding utf8
& $makensis /V2 /WX /INPUTCHARSET UTF8 "/DWORK=$work" "/DNSH=$Root\packaging\windows" (Join-Path $work "words.nsi")
if ($LASTEXITCODE -ne 0) { throw "sandbox-remove.nsh didn't compile" }
$engine = Join-Path $env:USERPROFILE ".moss\bin\daemon\moss-core.exe"
$log = Join-Path $env:USERPROFILE ".moss\logs\installer-hooks.log"
$shown = 0
foreach ($lang in @(@("en", "1033"), @("ja", "1041"))) {
  foreach ($case in @(@("command", "1", $true), @("reinstall", "1", $false), @("files", "5", $true), @("files-no-home", "5", $false), @("owner", "6", $true), @("owner-no-home", "6", $false), @("done", "0", $true))) {
    if ($case[2]) { New-Item -ItemType Directory -Force -Path (Split-Path $engine), (Split-Path $log) | Out-Null; Set-Content -LiteralPath $engine, $log -Value "x" } else { Remove-Item -LiteralPath $engine, $log -Force -ErrorAction SilentlyContinue }
    $env:WORDS_LANG = $lang[1]; $env:WORDS_EXIT = $case[1]
    $p = Start-Process -FilePath (Join-Path $work "words.exe") -PassThru
    for ($i = 0; $i -lt 40 -and -not $p.HasExited; $i++) { Start-Sleep -Milliseconds 500; $p.Refresh(); if ($p.MainWindowHandle -ne 0) { break } }
    if ($case[0] -eq "done") { if (-not $p.WaitForExit(10000)) { $p.Kill(); throw "a removal that worked still shows something ($($lang[0]))" }; continue }
    if ($p.HasExited) { throw "nothing was shown for $($case[0]) ($($lang[0]))" }
    Start-Sleep 2
    & (Join-Path $Root "apps/desktop/scripts/desktop-picture.ps1") -Shot (Join-Path $Out "uninstall-$($case[0])-$($lang[0]).png")
    $p.Kill(); $shown++
  }
}
Remove-Item -LiteralPath $engine, $log -Force -ErrorAction SilentlyContinue
Write-Output "$shown sentences shown and photographed; a removal that worked shows none"
