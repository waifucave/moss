# CI only (lane WM): the installed apps' sandbox and live folders together, as a person gets them. Both apps' installers
# (built unsigned by scripts/release/build.ts in this job) run silently; in each installed app the mount helper is beside
# moss-core.exe and WinFsp's own installer is there byte for byte as pinned; the installed engine's `sandbox status` says
# what to install while WinFsp is absent. Then the product's own elevated step, `moss-core sandbox first-run --owner <SID>`
# from the installed engine (fence/win-first-run.ts, what the app's setup button runs; this runner's account is an
# administrator, so it runs for that account), copies the engine, the launcher and WinFsp's installer to the protected
# folder and runs that copy's `sandbox setup`, which installs WinFsp; then each installed engine's `sandbox status` says
# the sandbox is ready AND live folders are available. One `[wmp]` line a fact.
#
# In three parts, each a step with its own limit (on a slow runner the whole took over 30 minutes, 13 of them the sandbox's setup, and the last part was cut off with
# every row passed): `installed` (the installers, and the engines' words without WinFsp), `first-run` (the first run, and the engines' words after it), `remove`.
param([Parameter(Mandatory = $true)][ValidateSet('installed', 'first-run', 'remove')][string]$Part)
$env:WM_PROBE = '1'
. "$PSScriptRoot/lib.ps1"
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../../../..')).Path
$msiName = "winfsp-$WinFspVersion.msi"
$problems = @()
# The installed engines' folders, MOSS Code's first: the first part writes them down for the other two.
$daemonsFile = Join-Path $env:RUNNER_TEMP 'wmp-daemons.txt'
$daemons = @()
if ($Part -ne 'installed') {
  if (-not (Test-Path -LiteralPath $daemonsFile)) { throw 'no installed engine to go on with: the first part left none' }
  $daemons = @(Get-Content -LiteralPath $daemonsFile)
}

function Status([string]$daemon) {
  $text = (& (Join-Path $daemon 'moss-core.exe') sandbox status 2>&1 | ForEach-Object { "$_" }) -join "`n"
  Write-Host $text
  return $text
}

if ($Part -eq 'installed') {
if (Test-Path 'C:\Program Files (x86)\WinFsp') { throw 'WinFsp is already on this runner: the absent rows would prove nothing' }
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
$daemons | Set-Content -LiteralPath $daemonsFile

# WinFsp absent: the installed engine says what to install.
foreach ($d in $daemons) {
  $says = (Status $d) -match "Live folders aren't available: WinFsp isn't installed"
  Write-Output "[wmp] status.absent.saysInstallWinFsp=$says ($d)"
  if (-not $says) { $problems += "sandbox status from $d did not say what to install" }
}
if ($problems.Count -gt 0) { throw ($problems -join '; ') }
Write-Output 'the installed apps carry the mount helper and the pinned WinFsp installer, and their engines say what to install'
exit 0
}

# The product's first run, from the first installed app's engine, for this runner's account.
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$prot = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "MOSS Sandbox\$owner"
if ($Part -eq 'first-run') {
if (Test-Path -LiteralPath $prot) { throw "a protected copy exists before the first run: $prot" }
$frLog = Join-Path $env:RUNNER_TEMP 'first-run.log'
$fr = (& (Join-Path $daemons[0] 'moss-core.exe') sandbox first-run --owner $owner --log $frLog 2>&1 | ForEach-Object { "$_" })
$frCode = $LASTEXITCODE
$frText = $fr -join "`n"
Write-Host $frText
# WinFsp is no longer installed by the sandbox's setup: the runner asks for it on purpose (the product asks through a prompt when the person picks by-folder).
$ins = (& (Join-Path $daemons[0] 'moss-core.exe') sandbox install-winfsp 2>&1 | ForEach-Object { "$_" }) -join "`n"
Write-Host $ins
$installedBySetup = $ins -match "sandbox install-winfsp: WinFsp $([regex]::Escape($WinFspVersion)) installed for live folders"
$copied = @(@('moss-core.exe', 'srt-win.exe', $msiName) | Where-Object { Test-Path -LiteralPath (Join-Path $prot $_) })
$dll = Test-Path 'C:\Program Files (x86)\WinFsp\bin\winfsp-x64.dll'
Write-Output "[wmp] firstRun.exit=$frCode installedWinFsp=$installedBySetup dll=$dll protectedCopy=$($copied -join ',')"
if ($frCode -ne 0) { $problems += "sandbox first-run from the installed engine exited $frCode" }
if (-not ($installedBySetup -and $dll)) { $problems += "the first run's setup did not install WinFsp from the packaged installer" }
if ($copied.Count -ne 3) { $problems += "the first run's protected copy holds only: $($copied -join ', ')" }

# Each installed engine: the sandbox is ready and live folders are available.
foreach ($d in $daemons) {
  $json = (& (Join-Path $d 'moss-core.exe') sandbox status --json 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match '^\{' } | Select-Object -Last 1)
  $st = try { $json | ConvertFrom-Json } catch { $null }
  $ready = $null -ne $st -and $st.ready -eq $true
  $live = $null -ne $st -and $st.liveFolders.available -eq $true
  $text = Status $d
  $says = $text -match "Bash is set up under MOSS's fence" -and $text -match 'Live folders are available: WinFsp is installed'
  Write-Output "[wmp] status.afterFirstRun ready=$ready liveFolders=$live says=$says reason=$($st.reason) ($d)"
  if (-not ($ready -and $live -and $says)) { $problems += "sandbox status from $d after the first run: ready=$ready liveFolders=$live" }
}

if ($problems.Count -gt 0) { throw ($problems -join '; ') }
Write-Output 'the first run sets the sandbox up and installs WinFsp, and the installed engines say the sandbox is ready and live folders are available'
exit 0
}

# The sandbox taken down again by the product's own step (a fact; its rows are the fence lane's).
if (Test-Path -LiteralPath (Join-Path $prot 'moss-core.exe')) {
  $null = & (Join-Path $prot 'moss-core.exe') sandbox remove 2>&1
  Write-Output "[wmp] remove.exit=$LASTEXITCODE"
}
exit 0
