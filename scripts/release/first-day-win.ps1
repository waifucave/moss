# A person's first day on Windows, on a GitHub-hosted runner only (installer-smoke.yml's `first-day-windows`): an ordinary account whose name
# is not in Latin letters, Japanese formats, Tokyo time; both per-user installers run by that account into a folder on drive D: named in
# other letters; then first-day-walk.ts as that account. Removed, installed again (the person's data is still there), and once more with git
# taken off the computer.
#
#   pwsh scripts/release/first-day-win.ps1 -Dist <the build's folder>
param([Parameter(Mandatory)][string]$Dist, [string]$AsUser = "", [string]$Stage = "", [string]$Actions = "", [string]$Hosted = "")
$ErrorActionPreference = "Stop"
# The person's own process starts with a fresh environment: the runner's two variables come to it as arguments.
if ($AsUser -ne "") { $env:GITHUB_ACTIONS = $Actions; $env:RUNNER_ENVIRONMENT = $Hosted }
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") { throw "first-day: refusing to run off a GitHub-hosted runner" }
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$root = "D:\first-day"
$apps = "D:\Программы"

if ($AsUser -eq "") {
  # ---- the runner's own account: make the person, then run each stage as them
  $name = "Юлия"
  $password = "Fd1!" + [guid]::NewGuid().ToString("N").Substring(0, 20)
  $secure = ConvertTo-SecureString $password -AsPlainText -Force
  New-LocalUser -Name $name -Password $secure -FullName "Юлия 健太" | Out-Null
  Add-LocalGroupMember -SID "S-1-5-32-545" -Member $name
  $cred = [pscredential]::new("$env:COMPUTERNAME\$name", $secure)
  Set-TimeZone -Id "Tokyo Standard Time"
  New-Item -ItemType Directory -Force $root, $apps | Out-Null
  Copy-Item (Get-Command bun).Source "$root\bun.exe"
  Copy-Item "$Dist\*.exe" $root
  foreach ($d in $root, $apps) { icacls $d /grant "*S-1-5-32-545:(OI)(CI)M" /T /Q | Out-Null }
  $fails = 0
  function Invoke-Stage([string]$stage) {
    $out = "$root\$stage.out"; $err = "$root\$stage.err"
    $p = Start-Process -FilePath (Get-Command pwsh).Source -Credential $cred -LoadUserProfile -UseNewEnvironment -WorkingDirectory $root -PassThru `
      -RedirectStandardOutput $out -RedirectStandardError $err `
      -ArgumentList "-NoProfile", "-NonInteractive", "-File", "`"$repo\scripts\release\first-day-win.ps1`"", "-Dist", $root, "-AsUser", $name, "-Stage", $stage, "-Actions", $env:GITHUB_ACTIONS, "-Hosted", $env:RUNNER_ENVIRONMENT
    $null = $p.Handle
    if (-not $p.WaitForExit(900000)) { Write-Host "first-day: FAILED: the stage $stage ran for 15 minutes"; taskkill /PID $p.Id /T /F | Out-Null; $script:fails++ }
    Write-Host "---- stage $stage (exit $($p.ExitCode))"
    Get-Content -Encoding UTF8 $out, $err -ErrorAction SilentlyContinue | Out-Host
    if ($p.ExitCode -ne 0) { $script:fails++ }
  }
  Invoke-Stage "install"
  Invoke-Stage "first"
  Invoke-Stage "reinstall"
  Invoke-Stage "again"
  # Git off this computer, as on a person's who never installed it (this runner is thrown away).
  foreach ($git in "C:\Program Files\Git", "C:\Program Files (x86)\Git", "C:\mingw64\bin") {
    if (Test-Path $git) { try { Rename-Item $git "$(Split-Path $git -Leaf).off" } catch { Write-Host "first-day: note: $git could not be set aside: $($_.Exception.Message)" } }
  }
  Invoke-Stage "nogit"
  if ($fails -ne 0) { Write-Host "first-day: $fails stage(s) failed"; exit 1 }
  Write-Host "first-day: every stage passed"
  exit 0
}

# ---- as the person
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$installers = @{ "moss-code" = (Get-ChildItem "$Dist\*.exe" | Where-Object { $_.Name -like 'MOSS-Code-Setup-*' } | Select-Object -First 1)
                 "moss" = (Get-ChildItem "$Dist\*.exe" | Where-Object { $_.Name -like 'MOSS-Setup-*' } | Select-Object -First 1) }
$engine = "$apps\moss-code\resources\daemon\moss-core.exe"
$failed = 0
function Say([bool]$ok, [string]$what) { if ($ok) { Write-Output "first-day: ok: $what" } else { Write-Output "first-day: FAILED: $what"; $script:failed++ } }
function Install-Both {
  foreach ($app in "moss-code", "moss") {
    $exe = $installers[$app]
    if ($null -eq $exe) { Say $false "no installer for $app in $Dist ($((Get-ChildItem $Dist -Filter *.exe).Name -join ', '))"; continue }
    # /D= is read last and unquoted.
    $p = Start-Process -FilePath $exe.FullName -ArgumentList "/S /D=$apps\$app" -PassThru -Wait
    $product = if ($app -eq "moss") { "MOSS.exe" } else { "MOSS Code.exe" }
    for ($i = 0; $i -lt 90 -and -not (Test-Path "$apps\$app\$product"); $i++) { Start-Sleep 1 }
    Say (Test-Path "$apps\$app\$product") "$($exe.Name) installs into $apps\$app (exit $($p.ExitCode))"
  }
}
function Remove-Both {
  foreach ($app in "moss", "moss-code") {
    $un = Get-ChildItem "$apps\$app" -Filter "Uninstall*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $un) { Say $false "no uninstaller in $apps\$app"; continue }
    Start-Process -FilePath $un.FullName -ArgumentList "/S" -Wait
    $product = if ($app -eq "moss") { "MOSS.exe" } else { "MOSS Code.exe" }
    for ($i = 0; $i -lt 90 -and (Test-Path "$apps\$app\$product"); $i++) { Start-Sleep 1 }
    Say (-not (Test-Path "$apps\$app\$product")) "$app uninstalls"
  }
  Say (Test-Path "$env:USERPROFILE\.moss\settings.json") "the person's home stays after uninstalling"
}
switch ($Stage) {
  "install" {
    Set-Culture ja-JP
    Write-Output "first-day: account $env:USERNAME, profile $env:USERPROFILE, culture $((Get-Culture).Name), console code page $([Console]::InputEncoding.CodePage) (OEM $((Get-Culture).TextInfo.OEMCodePage))"
    Say (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole("Administrators")) "the account is an ordinary user"
    Install-Both
  }
  "reinstall" { Remove-Both; Install-Both }
  default {
    Set-Location $repo
    Write-Output "first-day: culture $((Get-Culture).Name), PowerShell $($PSVersionTable.PSVersion), git $(if (Get-Command git -ErrorAction SilentlyContinue) { 'there' } else { 'not there' })"
    & "D:\first-day\bun.exe" "$repo\scripts\release\first-day-walk.ts" --engine $engine --stage $Stage --app "$apps\moss-code\MOSS Code.exe" --app "$apps\moss\MOSS.exe" 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { $failed++ }
  }
}
exit $(if ($failed -eq 0) { 0 } else { 1 })
