# A person's first day on Windows, on a GitHub-hosted runner only (installer-smoke.yml's `first-day-windows`): an ordinary account whose name
# is not in Latin letters, Japanese formats, Tokyo time; both per-user installers run by that account, first into its own usual place, then
# into a folder on drive D: named in other letters; first-day-walk.ts as that account. One app removed while the other stays, both removed
# and installed again (the person's data is still there), and once more with git taken off the computer.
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
  $fails = 0; $turn = 0
  function Invoke-Stage([string]$stage) {
    $script:turn++
    $out = "$root\$($script:turn)-$stage.out"; $err = "$root\$($script:turn)-$stage.err"
    $p = Start-Process -FilePath (Get-Command pwsh).Source -Credential $cred -LoadUserProfile -UseNewEnvironment -WorkingDirectory $root -PassThru `
      -RedirectStandardOutput $out -RedirectStandardError $err `
      -ArgumentList "-NoProfile", "-NonInteractive", "-File", "`"$repo\scripts\release\first-day-win.ps1`"", "-Dist", $root, "-AsUser", $name, "-Stage", $stage, "-Actions", $env:GITHUB_ACTIONS, "-Hosted", $env:RUNNER_ENVIRONMENT
    $null = $p.Handle
    if (-not $p.WaitForExit(900000)) { Write-Host "first-day: FAILED: the stage $stage ran for 15 minutes"; taskkill /PID $p.Id /T /F | Out-Null; $script:fails++ }
    Write-Host "---- stage $stage (exit $($p.ExitCode))"
    Get-Content -Encoding UTF8 $out, $err -ErrorAction SilentlyContinue | Out-Host
    if ($p.ExitCode -ne 0) { $script:fails++ }
  }
  # First where a person's one-click install puts them, inside the profile; then one app removed and the other kept, both ways round;
  # then both removed and installed into a folder of their own on drive D:.
  Invoke-Stage "install"
  Invoke-Stage "first"
  Invoke-Stage "without-moss"
  Invoke-Stage "one"
  Invoke-Stage "without-code"
  Invoke-Stage "one"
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
$usual = "$env:LOCALAPPDATA\Programs"
$products = @{ "moss-code" = "MOSS Code.exe"; "moss" = "MOSS.exe" }
# Where an app is installed now: the folder on D:, else its own folder under the profile's Programs.
function Find-App([string]$app) {
  if (Test-Path "$apps\$app\$($products[$app])") { return "$apps\$app" }
  $found = Get-ChildItem $usual -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path (Join-Path $_.FullName $products[$app]) } | Select-Object -First 1
  if ($found) { return $found.FullName }
}
$failed = 0
function Say([bool]$ok, [string]$what) { if ($ok) { Write-Output "first-day: ok: $what" } else { Write-Output "first-day: FAILED: $what"; $script:failed++ } }
function Install-App([string]$app, [string]$into) {
  $exe = $installers[$app]
  if ($null -eq $exe) { Say $false "no installer for $app in $Dist ($((Get-ChildItem $Dist -Filter *.exe).Name -join ', '))"; return }
  # /D= is read last and unquoted; without it the installer picks a person's usual place.
  $switches = if ($into) { "/S /D=$into\$app" } else { "/S" }
  $p = Start-Process -FilePath $exe.FullName -ArgumentList $switches -PassThru -Wait
  for ($i = 0; $i -lt 90 -and -not (Find-App $app); $i++) { Start-Sleep 1 }
  $at = Find-App $app
  Say ([bool]$at) "$($exe.Name) installs into $at (exit $($p.ExitCode))"
}
function Remove-App([string]$app) {
  $at = Find-App $app
  if (-not $at) { Say $false "$app is not installed, so it can't be removed"; return }
  $un = Get-ChildItem $at -Filter "Uninstall*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $un) { Say $false "no uninstaller in $at"; return }
  Start-Process -FilePath $un.FullName -ArgumentList "/S" -Wait
  for ($i = 0; $i -lt 90 -and (Test-Path (Join-Path $at $products[$app])); $i++) { Start-Sleep 1 }
  Say (-not (Test-Path (Join-Path $at $products[$app]))) "$app uninstalls from $at"
  Say (Test-Path "$env:USERPROFILE\.moss\settings.json") "the person's home stays after uninstalling"
}
switch ($Stage) {
  "install" {
    Set-Culture ja-JP
    Write-Output "first-day: account $env:USERNAME, profile $env:USERPROFILE, culture $((Get-Culture).Name), console code page $([Console]::InputEncoding.CodePage) (OEM $((Get-Culture).TextInfo.OEMCodePage))"
    Say (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole("Administrators")) "the account is an ordinary user"
    foreach ($app in "moss-code", "moss") { Install-App $app "" }
    Say ([bool](Find-App "moss") -and (Find-App "moss").StartsWith($env:USERPROFILE)) "the usual place is inside the person's own profile ($usual)"
  }
  "without-moss" { Remove-App "moss"; Say ([bool](Find-App "moss-code")) "MOSS Code stays" }
  "without-code" { Install-App "moss" ""; Remove-App "moss-code"; Say ([bool](Find-App "moss")) "MOSS stays" }
  "reinstall" {
    Remove-App "moss"
    foreach ($app in "moss-code", "moss") { Install-App $app $apps }
  }
  default {
    Set-Location $repo
    Write-Output "first-day: culture $((Get-Culture).Name), PowerShell $($PSVersionTable.PSVersion), git $(if (Get-Command git -ErrorAction SilentlyContinue) { 'there' } else { 'not there' })"
    # The apps that are there now; the engine of the first of them.
    $there = @("moss-code", "moss" | Where-Object { Find-App $_ })
    $engine = "$(Find-App $there[0])\resources\daemon\moss-core.exe"
    $appArgs = @($there | ForEach-Object { "--app"; "$(Find-App $_)\$($products[$_])" })
    Write-Output "first-day: apps here: $($there -join ', '); engine $engine"
    & "D:\first-day\bun.exe" "$repo\scripts\release\first-day-walk.ts" --engine $engine --stage $Stage @appArgs 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { $failed++ }
  }
}
exit $(if ($failed -eq 0) { 0 } else { 1 })
