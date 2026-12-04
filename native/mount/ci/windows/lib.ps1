# Shared by lane WM's Windows rows (rows.ps1; first written for the WinFsp facts probe). Runner only: every script refuses to run
# anywhere but a GitHub-hosted runner, since it installs a kernel driver and creates local accounts.
$ErrorActionPreference = 'Continue'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:WM_PROBE -ne '1') {
  Write-Error 'the mount probe runs on a GitHub-hosted runner only'
  exit 2
}

# The pinned, unmodified WinFsp installer (the official release asset; its SHA-256 from the release's own digest): read from
# the product's one pin (packages/core/src/mount/winfsp-pin.ts), so the rows install exactly what the packages carry.
$pinTs = Get-Content -Raw (Join-Path $PSScriptRoot '../../../../packages/core/src/mount/winfsp-pin.ts')
$WinFspVersion = [regex]::Match($pinTs, '(?m)^\s*version:\s*"([^"]+)"').Groups[1].Value
$WinFspUrl = [regex]::Match($pinTs, '(?m)^\s*url:\s*"([^"]+)"').Groups[1].Value
$WinFspSha256 = [regex]::Match($pinTs, '(?m)^\s*sha256:\s*"([0-9a-f]{64})"').Groups[1].Value
if (-not $WinFspVersion -or -not $WinFspUrl -or -not $WinFspSha256) { throw "WinFsp's pin could not be read from winfsp-pin.ts" }

# One evidence line per fact: `[wm] <key>=<json>`.
function Fact([string]$k, $v) {
  $t = if ($v -is [string]) { $v } else { ConvertTo-Json -Compress -Depth 6 $v }
  Write-Output "[wm] $k=$t"
}
function Brief($s, [int]$n = 400) {
  if ($null -eq $s) { return '' }
  $x = (($s | Out-String) -replace '\s+', ' ').Trim()
  if ($x.Length -gt $n) { $x.Substring(0, $n) } else { $x }
}
function Section([string]$name, [scriptblock]$b) {
  Write-Output "::group::$name"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try { & $b } catch { Fact "$name.error" (Brief $_ 1500) }
  Write-Output "[wm-time] $name $([math]::Round($sw.Elapsed.TotalSeconds, 1)) s"
  Write-Output '::endgroup::'
}

$Shared = 'C:\wm-shared'
New-Item -ItemType Directory -Force -Path $Shared | Out-Null
icacls $Shared /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null

# A process with a hard limit; never waits on a hung child. `-Cred` starts it as another account (CreateProcessWithLogonW,
# through the Secondary Logon service, which may give several launches of one account the SAME logon session: run
# 46914088604 saw three share one; a row that needs two logon sessions of one account uses two srt-win runs).
function Start-Limited([string]$exe, [string[]]$argv, $cred = $null) {
  $f = Join-Path $Shared ('o-' + [guid]::NewGuid().ToString('N'))
  # Start-Process joins the list with spaces and quotes nothing: an argument with a space (and no quote of its own) is
  # quoted here.
  $argv = @($argv | ForEach-Object { if ("$_" -match '\s' -and "$_" -notmatch '"') { '"' + $_ + '"' } else { $_ } })
  $p = @{ FilePath = $exe; ArgumentList = $argv; RedirectStandardOutput = "$f.out"; RedirectStandardError = "$f.err"; PassThru = $true; WorkingDirectory = $Shared }
  if ($null -ne $cred) { $p.Credential = $cred } else { $p.WindowStyle = 'Hidden' }
  try {
    $proc = Start-Process @p -ErrorAction Stop
    return @{ p = $proc; f = $f; sw = [Diagnostics.Stopwatch]::StartNew() }
  } catch { return @{ error = (Brief $_ 300) } }
}
function Wait-Limited($j, [int]$timeoutSec = 30, [int]$keep = 300) {
  if ($j.error) { return @{ result = 'START-FAILED'; why = $j.error } }
  $ok = $j.p.WaitForExit($timeoutSec * 1000)
  $ms = $j.sw.ElapsedMilliseconds
  $out = Brief ((Get-Content "$($j.f).out" -Raw -ErrorAction SilentlyContinue) + ' ' + (Get-Content "$($j.f).err" -Raw -ErrorAction SilentlyContinue)) $keep
  if (-not $ok) { try { $j.p.Kill() } catch {}; return @{ result = "HUNG>${timeoutSec}s"; out = $out; f = $j.f } }
  return @{ rc = $j.p.ExitCode; ms = $ms; out = $out; f = $j.f }
}
function RunCmd([string]$cmd, $cred = $null, [int]$timeoutSec = 30) {
  Wait-Limited (Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', $cmd) $cred) $timeoutSec
}
# A new PowerShell process (its start enumerates every drive: the first probe's hang).
function RunPs([string]$cmd, $cred = $null, [int]$timeoutSec = 30) {
  $b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("`$ProgressPreference='SilentlyContinue';$cmd"))
  Wait-Limited (Start-Limited "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" @('-NoProfile', '-NonInteractive', '-EncodedCommand', $b64) $cred) $timeoutSec
}

# A local standard account (Users only, never Administrators) with a throwaway password that is never printed.
function New-Account([string]$name) {
  $pw = 'Wm-' + [guid]::NewGuid().ToString('N').Substring(0, 16) + '!a1'
  net user $name $pw /add /y | Out-Null
  $sid = (New-Object System.Security.Principal.NTAccount($name)).Translate([System.Security.Principal.SecurityIdentifier]).Value
  $cred = New-Object System.Management.Automation.PSCredential($name, (ConvertTo-SecureString $pw -AsPlainText -Force))
  return @{ name = $name; sid = $sid; cred = $cred; pw = $pw; groups = (Brief (net user $name | Select-String -Pattern 'Local Group') 200) }
}

Add-Type -Namespace Wm -Name Nt -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);
[DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);
'@

function WinFsp-Inventory([string]$label) {
  $svc = @(Get-CimInstance Win32_Service | Where-Object { $_.Name -like 'WinFsp*' } | ForEach-Object { "$($_.Name):$($_.State):$($_.StartMode):$($_.StartName)" })
  $drv = @(Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | ForEach-Object { "$($_.Name):$($_.State):$($_.StartMode):$($_.PathName)" })
  $reg = Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\WinFsp' -ErrorAction SilentlyContinue
  $order = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\NetworkProvider\Order' -ErrorAction SilentlyContinue).ProviderOrder
  $svcs = @(Get-ChildItem 'HKLM:\SOFTWARE\WOW6432Node\WinFsp\Services' -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName })
  $dir = 'C:\Program Files (x86)\WinFsp'
  $files = if (Test-Path $dir) { @(Get-ChildItem $dir -Recurse -File | ForEach-Object { $_.FullName.Substring($dir.Length + 1) }) } else { @() }
  $sys = @(Get-ChildItem "$env:SystemRoot\System32\drivers" -Filter 'winfsp*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
  Fact "$label.services" $svc
  Fact "$label.drivers" $drv
  Fact "$label.registry" @{ installDir = $reg.InstallDir; sxsDir = $reg.SxsDir; launcherServices = $svcs }
  Fact "$label.networkProviderOrder" "$order"
  Fact "$label.files" @{ count = $files.Count; bin = @($files | Where-Object { $_ -like 'bin\*' -or $_ -like 'SxS\*\bin\*' } | Select-Object -First 40); system32Drivers = $sys }
  $fsp = (fltmc filters 2>&1 | Out-String)
  Fact "$label.fltmc" (Brief $fsp 600)
}

# The pinned installer, fetched once into the runner's temp folder and checked against the pin; its path.
function Get-WinFspMsi {
  $msi = Join-Path $env:RUNNER_TEMP "winfsp-$WinFspVersion.msi"
  if (-not (Test-Path $msi)) {
    Invoke-WebRequest -Uri $WinFspUrl -OutFile $msi -UseBasicParsing
  }
  $h = (Get-FileHash -Algorithm SHA256 $msi).Hash.ToLower()
  $sig = Get-AuthenticodeSignature $msi
  Fact 'install.pin' @{ version = $WinFspVersion; url = $WinFspUrl; sha256 = $h; pinned = $WinFspSha256; match = ($h -eq $WinFspSha256); signer = "$($sig.SignerCertificate.Subject)"; status = "$($sig.Status)" } | Out-Host
  if ($h -ne $WinFspSha256) { throw 'the installer is not the pinned one' }
  return $msi
}

function Install-WinFsp([string]$features, [string]$extra = '') {
  $msi = Get-WinFspMsi
  $log = Join-Path $env:RUNNER_TEMP "winfsp-install-$([guid]::NewGuid().ToString('N').Substring(0,6)).log"
  $argv = @('/i', $msi, '/qn', '/norestart', '/l*v', $log)
  if ($features) { $argv += "ADDLOCAL=$features" }
  if ($extra) { $argv += $extra }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process msiexec.exe -ArgumentList $argv -Wait -PassThru
  $reboot = @(Select-String -Path $log -Pattern 'REBOOT|ReplacedInUseFiles|restart' -ErrorAction SilentlyContinue | Select-Object -Last 4 | ForEach-Object { Brief $_.Line 160 })
  return @{ exitCode = $p.ExitCode; rebootRequired = ($p.ExitCode -eq 3010 -or $p.ExitCode -eq 1641); seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1); features = $features; logRebootLines = $reboot }
}

function Find-Memfs {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'a64' } else { 'x64' }
  $m = Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter "memfs-$arch.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($m) { return $m.FullName } else { return $null }
}

# A folder of the account's own: owner and full control for it, SYSTEM and Administrators, nobody else.
function New-OwnedFolder([string]$path, [string]$sid, [string[]]$readers = @()) {
  New-Item -ItemType Directory -Force -Path $path | Out-Null
  $grants = @("*${sid}:(OI)(CI)F", '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F')
  foreach ($r in $readers) { $grants += "*${r}:(OI)(CI)RX" }
  & icacls $path /inheritance:r /grant:r @grants | Out-Null
  & icacls $path /setowner "*$sid" | Out-Null
}

# memfs as `cred` (or the runner), mounted at `mountPoint`, its root security descriptor `sddl`. Returns the job and
# whether the point became a mount within 15 s.
function Start-Memfs([string]$memfs, [string]$mountPoint, [string]$sddl, $cred = $null, [string[]]$extra = @()) {
  $argv = @('-i', '-F', 'NTFS', '-n', '20000', '-s', '268435456', '-t', '1000')
  if ($sddl) { $argv += @('-S', $sddl) }
  $argv += $extra
  $argv += @('-m', $mountPoint)
  $j = Start-Limited $memfs $argv $cred
  $mounted = $false
  for ($i = 0; $i -lt 60; $i++) {
    if ($j.error) { break }
    if ($j.p.HasExited) { break }
    $it = Get-Item -LiteralPath $mountPoint -Force -ErrorAction SilentlyContinue
    if ($mountPoint -match '^[A-Z]:$') { if ($i -gt 8) { $mounted = $true; break } }
    elseif ($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $mounted = $true; break }
    Start-Sleep -Milliseconds 250
  }
  $j.mounted = $mounted
  return $j
}
function Stop-Job2($j) {
  if ($j -and $j.p -and -not $j.p.HasExited) { try { Stop-Process -Id $j.p.Id -Force -ErrorAction SilentlyContinue } catch {} ; $null = $j.p.WaitForExit(10000) }
}
function Job-Out($j) {
  if ($j.error) { return $j.error }
  Brief ((Get-Content "$($j.f).out" -Raw -ErrorAction SilentlyContinue) + ' ' + (Get-Content "$($j.f).err" -Raw -ErrorAction SilentlyContinue)) 500
}
# The reparse point as Windows records it (tag and target), read by the runner.
function Reparse([string]$path) { Brief (fsutil reparsepoint query $path 2>&1) 600 }
# The junction's substitute name as Windows records it (`\\Device\\Volume{...}\\`): pwsh's LinkTarget cuts its first
# characters, so it is read from fsutil.
function MountTarget([string]$path) {
  $q = fsutil reparsepoint query $path 2>&1 | Out-String
  if ($q -match 'Substitute Name:\s*(\S+)') { return $matches[1] }
  return ''
}
# The volume behind a junction, as a path any caller can open without the junction.
function DevicePath([string]$target) {
  if ($target -match '^\\\?\?\\(.*)$') { return "\\?\$($matches[1])" }
  return "\\?\GLOBALROOT$target"
}

# The tools a bot's shell uses, run with the working folder inside a mount: each prints `@<name>` then its output.
function Tools-Lines([string]$dir) {
  $git = 'C:\Program Files\Git\cmd\git.exe'; $bash = 'C:\Program Files\Git\bin\bash.exe'
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source; $py = (Get-Command python -ErrorAction SilentlyContinue).Source
  $ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  return @(
    "cd /d `"$dir`"",
    'if not exist seed.txt echo seed>seed.txt',
    'echo @cd & cd',
    "echo @bash & `"$bash`" -c `"pwd -P; ls; cat seed.txt`" 2>&1",
    "echo @powershell & `"$ps`" -NoProfile -NonInteractive -Command `"Set-Location -LiteralPath '$dir'; (Resolve-Path .).Path; (Get-Item seed.txt).FullName; Get-Content seed.txt`" 2>&1",
    "echo @git & `"$git`" init -q gt 2>&1 & cd gt & echo a>a.txt & `"$git`" add a.txt 2>&1 & `"$git`" -c user.email=a@b.c -c user.name=a commit -qm x 2>&1 & `"$git`" status --short 2>&1 & `"$git`" log --oneline 2>&1 & `"$git`" rev-parse --show-toplevel 2>&1 & cd ..",
    "echo @nodeNative & `"$node`" -e `"try{console.log(require('fs').realpathSync.native(process.cwd()))}catch(e){console.log('ERR '+e.code)}`" 2>&1",
    "echo @nodeJs & `"$node`" -e `"try{console.log(require('fs').realpathSync(process.cwd()))}catch(e){console.log('ERR '+e.code)}`" 2>&1",
    "echo @nodeScriptInMount & echo console.log('ran from the mount', __filename)>x.js & `"$node`" x.js 2>&1",
    "echo @python & `"$py`" -c `"import os;print(os.getcwd());print(os.path.realpath('.'))`" 2>&1",
    "echo @pythonScriptInMount & echo print('ran from the mount')>x.py & `"$py`" x.py 2>&1",
    'echo @end'
  )
}
function Tools-Env {
  $node = Split-Path ((Get-Command node -ErrorAction SilentlyContinue).Source); $py = Split-Path ((Get-Command python -ErrorAction SilentlyContinue).Source)
  return "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0;C:\Program Files\Git\cmd;C:\Program Files\Git\usr\bin;$node;$py"
}

# A long output, every line as its own evidence line: `[wm] <key>| <line>`.
function Lines([string]$key, $r) {
  foreach ($x in @(Get-Content "$($r.f).out", "$($r.f).err" -ErrorAction SilentlyContinue)) { if ("$x".Trim()) { Write-Output "[wm] $key| $x" } }
}
