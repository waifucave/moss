# CI only (lane WM): what the Windows installers leave for the live folders. Both apps' installers (built unsigned by
# scripts/release/build.ts in this job) run silently; in each installed app the mount helper is beside moss-core.exe and
# WinFsp's own installer is there byte for byte as pinned; the installed engine's `sandbox status` says what to install
# while WinFsp is absent, and that live folders are available once WinFsp's packaged installer has run. One `[wmp]` line
# a fact.
$env:WM_PROBE = '1'
. "$PSScriptRoot/lib.ps1"
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../../../..')).Path
if (Test-Path 'C:\Program Files (x86)\WinFsp') { throw 'WinFsp is already on this runner: the absent rows would prove nothing' }

$msiName = "winfsp-$WinFspVersion.msi"
$problems = @()
$daemons = @()
foreach ($app in @(@{ name = 'MOSS Code'; dir = 'apps/desktop/out/dist'; setup = 'MOSS-Code-Setup-*.exe' }, @{ name = 'MOSS'; dir = 'apps/desktop/out/dist'; setup = 'MOSS-Setup-*.exe' })) {
  $setup = Get-ChildItem (Join-Path $Root $app.dir) -Filter $app.setup | Select-Object -First 1
  if (-not $setup) { $problems += "$($app.name): no installer in $($app.dir)"; continue }
  $before = @(Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter 'moss-core.exe' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  $p = Start-Process -FilePath $setup.FullName -ArgumentList '/S' -PassThru
  if (-not $p.WaitForExit(600000)) { & taskkill.exe /T /F /PID $p.Id | Out-Null; throw "$($app.name)'s installer timed out" }
  $p.WaitForExit()
  $core = @(Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter 'moss-core.exe' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } | Where-Object { $before -notcontains $_ -and $_ -like '*\resources\daemon\moss-core.exe' })
  Write-Output "[wmp] $($app.name).installer=$($setup.Name) exit=$($p.ExitCode) core=$($core -join ';')"
  if ($core.Count -ne 1) { $problems += "$($app.name): its installer left $($core.Count) engines in resources\daemon"; continue }
  $daemon = Split-Path $core[0]
  $daemons += $daemon
  $helper = Test-Path (Join-Path $daemon 'moss-mount.exe')
  $msi = Join-Path $daemon $msiName
  $hash = if (Test-Path $msi) { (Get-FileHash -Algorithm SHA256 $msi).Hash.ToLower() } else { 'absent' }
  Write-Output "[wmp] $($app.name).helperBesideCore=$helper winfspMsiPinned=$($hash -eq $WinFspSha256)"
  if (-not $helper) { $problems += "$($app.name): moss-mount.exe is not beside moss-core.exe" }
  if ($hash -ne $WinFspSha256) { $problems += "$($app.name): $msiName is not the pinned installer ($hash)" }
}
if ($daemons.Count -eq 0) { throw ($problems -join '; ') }

function Status([string]$daemon) {
  $text = (& (Join-Path $daemon 'moss-core.exe') sandbox status 2>&1 | ForEach-Object { "$_" }) -join "`n"
  Write-Host $text
  return $text
}

# WinFsp absent: the installed engine says what to install.
foreach ($d in $daemons) {
  $says = (Status $d) -match "Live folders aren't available: WinFsp isn't installed"
  Write-Output "[wmp] status.absent.saysInstallWinFsp=$says ($d)"
  if (-not $says) { $problems += "sandbox status from $d did not say what to install" }
}

# WinFsp's packaged installer, as setup runs it; then the installed engine says live folders are available.
$log = Join-Path $env:RUNNER_TEMP 'winfsp-packaged.log'
$p = Start-Process msiexec.exe -ArgumentList @('/i', (Join-Path $daemons[0] $msiName), '/qn', '/norestart', '/l*v', $log) -Wait -PassThru
Write-Output "[wmp] packagedInstaller.exit=$($p.ExitCode)"
if (@(0, 3010, 1641) -notcontains $p.ExitCode) { $problems += "WinFsp's packaged installer exited $($p.ExitCode)" }
foreach ($d in $daemons) {
  $says = (Status $d) -match 'Live folders are available: WinFsp is installed'
  Write-Output "[wmp] status.installed.saysAvailable=$says ($d)"
  if (-not $says) { $problems += "sandbox status from $d did not say live folders are available" }
}

if ($problems.Count -gt 0) { throw ($problems -join '; ') }
Write-Output 'the packaged apps carry the mount helper and the pinned WinFsp installer, and their engine says when live folders are available'
exit 0
