# The mount probe on Windows (spikes/fs-mount-probe/README.md). Runs as the runner (an elevated admin), which
# stands for MOSS's one elevated setup step; a standard account it creates ("fsprobe") stands for a pool
# account: srt-win starts a pool account's command with CreateProcessWithLogonW, as Start-Process -Credential
# does here, so each gets a logon session of its own.
#
# The far computer's disk is D:\fsprobe-far; the local disk whose free space counts is C:.
param([string]$Bin, [string]$Out)
$ErrorActionPreference = 'Continue'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:MOSS_FS_MOUNT_PROBE -ne '1') { Write-Error 'runner only'; exit 2 }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$results = [ordered]@{}
function Fact([string]$k, $v) {
  $results[$k] = $v
  $t = if ($v -is [string]) { $v } else { ConvertTo-Json -Compress -Depth 6 $v }
  Write-Output "[probe] $k=$t"
  $results | ConvertTo-Json -Depth 8 | Set-Content -Path (Join-Path $Out 'results-windows.json')
}
function Brief($s, [int]$n = 400) { if ($null -eq $s) { return '' }; $x = ($s | Out-String).Trim(); if ($x.Length -gt $n) { $x.Substring(0, $n) } else { $x } }
function FreeC { [System.IO.DriveInfo]::new('C').AvailableFreeSpace }
function MB($b) { [math]::Round($b / 1MB) }
# A command in a new process, with a hard timeout; never waits on a hung child.
function Run([string]$cmd, [int]$timeoutSec = 60) {
  $f = [System.IO.Path]::GetTempFileName()
  $p = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-NonInteractive', '-Command', $cmd) -RedirectStandardOutput $f -RedirectStandardError "$f.err" -PassThru -WindowStyle Hidden
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $ok = $p.WaitForExit($timeoutSec * 1000)
  $ms = $sw.ElapsedMilliseconds
  if (-not $ok) { try { $p.Kill() } catch {} ; return @{ result = "HUNG>${timeoutSec}s"; out = (Brief (Get-Content $f -Raw -ErrorAction SilentlyContinue) 200) } }
  return @{ rc = $p.ExitCode; ms = $ms; out = (Brief ((Get-Content $f -Raw -ErrorAction SilentlyContinue) + (Get-Content "$f.err" -Raw -ErrorAction SilentlyContinue)) 300) }
}
# The same through cmd.exe: a PowerShell start enumerates every drive (InitializeDefaultDrives), cmd.exe doesn't.
function RunCmd([string]$cmd, [int]$timeoutSec = 10) {
  $f = [System.IO.Path]::GetTempFileName()
  $p = Start-Process cmd.exe -ArgumentList @('/d', '/c', $cmd) -RedirectStandardOutput $f -RedirectStandardError "$f.err" -PassThru -WindowStyle Hidden
  $sw = [Diagnostics.Stopwatch]::StartNew()
  if (-not $p.WaitForExit($timeoutSec * 1000)) { try { $p.Kill() } catch {}; return @{ result = "HUNG>${timeoutSec}s" } }
  return @{ rc = $p.ExitCode; ms = $sw.ElapsedMilliseconds; out = (Brief ((Get-Content $f -Raw -ErrorAction SilentlyContinue) + (Get-Content "$f.err" -Raw -ErrorAction SilentlyContinue)) 200) }
}
function Section([string]$name, [scriptblock]$b) {
  Write-Output "::group::$name"
  try { & $b } catch { Fact "$name.error" (Brief $_ 1500) }
  Write-Output '::endgroup::'
}

# ---- the standard account (a pool account's stand-in) -------------------------------------------------
$shared = 'C:\fsprobe-shared'
New-Item -ItemType Directory -Force -Path $shared | Out-Null
icacls $shared /grant 'Users:(OI)(CI)M' | Out-Null
$pw = 'Fp-' + [guid]::NewGuid().ToString('N').Substring(0, 16) + '!a1'   # a dummy for a throwaway account; never printed
net user fsprobe $pw /add /y | Out-Null
$cred = New-Object System.Management.Automation.PSCredential('fsprobe', (ConvertTo-SecureString $pw -AsPlainText -Force))
function StartAsUser([string]$script) {
  $f = Join-Path $shared ("job-" + [guid]::NewGuid().ToString('N') + '.ps1')
  Set-Content -Path $f -Value $script
  try {
    $p = Start-Process powershell.exe -Credential $cred -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $f) -RedirectStandardOutput "$f.out" -RedirectStandardError "$f.err" -PassThru -WorkingDirectory $shared -ErrorAction Stop
    return @{ p = $p; f = $f }
  } catch { return @{ error = (Brief $_ 400) } }
}
function WaitUser($j, [int]$timeoutSec = 180) {
  if ($j.error) { return "START-FAILED: $($j.error)" }
  if (-not $j.p.WaitForExit($timeoutSec * 1000)) { try { $j.p.Kill() } catch {}; return 'TIMEOUT: ' + (Get-Content "$($j.f).out" -Raw -ErrorAction SilentlyContinue) }
  return (Get-Content "$($j.f).out" -Raw -ErrorAction SilentlyContinue) + (Get-Content "$($j.f).err" -Raw -ErrorAction SilentlyContinue)
}

Section 'win.env' {
  $os = Get-CimInstance Win32_OperatingSystem
  Fact 'win.os' "$($os.Caption) $($os.Version) build $($os.BuildNumber)"
  Fact 'win.actor' (Brief (net user fsprobe | Select-String -Pattern 'Local Group|Account active'))
  Fact 'win.features' (Brief (Get-WindowsOptionalFeature -Online | Where-Object { $_.FeatureName -match 'ProjFS|NFS|WebDAV|Client-' } | ForEach-Object { "$($_.FeatureName)=$($_.State)" }) 1500)
  Fact 'win.serverFeatures' (Brief (Get-WindowsFeature -Name WebDAV-Redirector, NFS-Client -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)=$($_.InstallState)" }) 400)
  Fact 'win.services' (Brief (Get-Service WebClient, seclogon, MRxDAV -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)=$($_.Status)/$($_.StartType)" }) 400)
  Fact 'win.filters' (Brief (fltmc filters) 1500)
  Fact 'win.defender' (Brief (Get-MpComputerStatus -ErrorAction SilentlyContinue | Select-Object RealTimeProtectionEnabled, AntivirusEnabled) 300)
}

# ---- the far computer's fixture --------------------------------------------------------------------------
$far = if (Test-Path 'D:\') { 'D:\fsprobe-far' } else { 'C:\fsprobe-far' }
Fact 'win.farDisk' $far
Section 'win.fixture' {
  New-Item -ItemType Directory -Force -Path "$far\small", "$far\fresh" | Out-Null
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] (1MB)
  $fs = [System.IO.File]::Create("$far\big200"); for ($i = 0; $i -lt 200; $i++) { $rng.GetBytes($buf); $fs.Write($buf, 0, $buf.Length) }; $fs.Close()
  $rng.GetBytes($buf); [System.IO.File]::WriteAllBytes("$far\one1m", $buf); [System.IO.File]::WriteAllBytes("$far\fresh\r.bin", $buf); [System.IO.File]::WriteAllBytes("$far\HANG.bin", $buf)
  'hi' | Set-Content "$far\stat.txt"; 'first version' | Set-Content "$far\co.txt"; 'unread first version' | Set-Content "$far\co2.txt"
  for ($d = 1; $d -le 20; $d++) { New-Item -ItemType Directory -Force -Path "$far\small\d$d" | Out-Null; for ($i = 1; $i -le 100; $i++) { "line $i`r`nneedle $d" | Set-Content "$far\small\d$d\f$i.txt" } }
  icacls $far /grant 'Users:(OI)(CI)R' | Out-Null
  Fact 'win.fixture' (Brief ((Get-ChildItem $far -Recurse -File | Measure-Object Length -Sum) | Select-Object Count, Sum))
}

# ---- ProjFS ------------------------------------------------------------------------------------------------
$pf = Join-Path $Bin 'projfs-probe.exe'
Section 'win.projfs.enable' {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $r = Enable-WindowsOptionalFeature -Online -FeatureName Client-ProjFS -NoRestart -ErrorAction Continue
  Fact 'win.projfs.enable' @{ restartNeeded = $r.RestartNeeded; seconds = [math]::Round($sw.Elapsed.TotalSeconds) }
  Fact 'win.projfs.filterLoaded' (Brief (fltmc filters | Select-String -Pattern 'PrjFlt') 200)
  Fact 'win.projfs.driver' (Brief (sc.exe query prjflt) 400)
}

$root = 'C:\fsprobe-root\home\Studio'
New-Item -ItemType Directory -Force -Path 'C:\fsprobe-root\home' | Out-Null
$stop = 'C:\fsprobe-root\stop'
$script:pfLog = 'C:\fsprobe-root\provider.log'
function StartProvider([string]$hang = '') {
  Remove-Item $stop -ErrorAction SilentlyContinue
  $args1 = @('serve', $root, $far, $stop); if ($hang) { $args1 += @($hang, '600000') }
  $p = Start-Process $pf -ArgumentList $args1 -RedirectStandardOutput $script:pfLog -RedirectStandardError "$script:pfLog.err" -PassThru -WindowStyle Hidden
  for ($i = 0; $i -lt 100; $i++) { if ((Get-Content $script:pfLog -Raw -ErrorAction SilentlyContinue) -match 'ready|start hr=0x[1-9a-f]') { break }; Start-Sleep -Milliseconds 100 }
  return $p
}
function StopProvider($p) { New-Item -ItemType File -Path $stop -Force | Out-Null; if (-not $p.WaitForExit(15000)) { $p.Kill() } }
function Callbacks([int]$from) { $l = @(Get-Content $script:pfLog -ErrorAction SilentlyContinue); if ($l.Count -le $from) { return @() }; return $l[$from..($l.Count - 1)] }
function LogLen { @(Get-Content $script:pfLog -ErrorAction SilentlyContinue).Count }
function DataCalls($lines) { $c = @($lines | Where-Object { $_ -match 'filedata' }); @{ count = $c.Count; first = ($c | Select-Object -First 4); total = (($c | ForEach-Object { if ($_ -match 'length=(\d+)') { [int64]$matches[1] } else { 0 } }) | Measure-Object -Sum).Sum } }
function OnDisk([string]$rel) { @{ state = (& $pf state "$root\$rel"); allocBytes = [int64](& $pf alloc "$root\$rel") } }

Section 'win.projfs.storage' {
  $p = StartProvider
  Fact 'win.projfs.start' (Brief (Get-Content $script:pfLog -Raw) 600)
  if ((Get-Content $script:pfLog -Raw) -notmatch 'ready') { return }
  $base = FreeC; Start-Sleep 5; $noise = (FreeC) - $base; $base = FreeC
  Fact 'win.projfs.listing' (Run "(Get-ChildItem '$root').Name -join ','")
  $steps = [ordered]@{
    read1MiBMiddle = "`$f=[IO.File]::OpenRead('$root\big200'); [void]`$f.Seek(100MB,'Begin'); `$b=New-Object byte[] (1MB); `$n=`$f.Read(`$b,0,`$b.Length); `$f.Close(); `$n"
    read200MB = "`$f=[IO.File]::OpenRead('$root\big200'); `$b=New-Object byte[] (4MB); `$t=0; while((`$n=`$f.Read(`$b,0,`$b.Length)) -gt 0){`$t+=`$n}; `$f.Close(); `$t"
    grep2000 = "(findstr /s /m needle '$root\small\*.txt' | Measure-Object).Count"
    write200MB = "`$b=New-Object byte[] (200MB); [IO.File]::WriteAllBytes('$root\w200', `$b); (Get-Item '$root\w200').Length; Test-Path '$far\w200'"
  }
  foreach ($k in $steps.Keys) {
    $n0 = LogLen
    $r = Run $steps[$k] 300
    $cb = DataCalls (Callbacks $n0)
    $o = @{ run = $r; providerAskedFor = $cb; localDeltaMB = (MB ($base - (FreeC))); noiseMB = (MB $noise) }
    if ($k -match 'read') { $o.big200 = OnDisk 'big200' }
    if ($k -eq 'grep2000') { $o.sample = OnDisk 'small\d1\f1.txt' }
    if ($k -eq 'write200MB') { $o.w200 = OnDisk 'w200' }
    Fact "win.projfs.storage.$k" $o
  }
  # A change on the far disk, behind the projection: a file read before (hydrated) and one only listed.
  [void](Run "Get-Content '$root\co.txt'")
  'second version, longer than the first' | Set-Content "$far\co.txt"; 'unread second version, longer' | Set-Content "$far\co2.txt"
  Start-Sleep 2
  Fact 'win.projfs.remoteChange' @{ readBefore = (Run "Get-Content '$root\co.txt'"); listedOnly = (Run "Get-Content '$root\co2.txt'") }
  # The provider gone (its computer offline): what is still readable.
  StopProvider $p
  Fact 'win.projfs.providerStopped' @{ hydrated = (Run "`$f=[IO.File]::OpenRead('$root\big200'); `$b=New-Object byte[] (4MB); `$t=0; while((`$n=`$f.Read(`$b,0,`$b.Length)) -gt 0){`$t+=`$n}; `$f.Close(); `$t"); placeholderOnly = (Run "Get-Content '$root\fresh\r.bin' -TotalCount 1 | Out-Null; 'read'"); listing = (Run "(Get-ChildItem '$root').Count"); localDeltaMB = (MB ($base - (FreeC))) }
  # The only way a change reaches a hydrated file: the provider asks ProjFS to refresh it.
  Fact 'win.projfs.update' (Brief (& $pf update $root $far 'co.txt') 300)
  $p = StartProvider
  Fact 'win.projfs.afterUpdate' (Run "Get-Content '$root\co.txt'")
  StopProvider $p
  Fact 'win.projfs.rootOnDisk' @{ logicalMB = (MB ((Get-ChildItem $root -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum)); localDeltaMB = (MB ($base - (FreeC))) }
}

Section 'win.projfs.hang' {
  $p = StartProvider 'HANG'
  $reader = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-Command', "`$sw=[Diagnostics.Stopwatch]::StartNew(); try { [void][IO.File]::ReadAllBytes('$root\HANG.bin'); 'read' } catch { `$_.Exception.Message }; `$sw.ElapsedMilliseconds") -RedirectStandardOutput "$shared\hang-reader.txt" -PassThru -WindowStyle Hidden
  $timeline = @()
  $clock = [Diagnostics.Stopwatch]::StartNew()
  foreach ($t in 2, 10, 25) {
    $left = $t * 1000 - $clock.ElapsedMilliseconds; if ($left -gt 0) { Start-Sleep -Milliseconds $left }
    $timeline += @{ t = $t; listRoot = (Run "(Get-ChildItem '$root').Count" 5); listParent = (Run "(Get-ChildItem 'C:\fsprobe-root\home').Count" 5); otherFileInRoot = (Run "Get-Content '$root\stat.txt'" 5); drives = (Run "([IO.DriveInfo]::GetDrives() | ForEach-Object { `$_.Name }) -join ','" 5); readerExited = $reader.HasExited }
  }
  Fact 'win.projfs.hang.timeline' $timeline
  $p.Kill()
  $exited = $reader.WaitForExit(20000)
  Fact 'win.projfs.hang.afterProviderKilled' @{ readerExited = $exited; reader = (Brief (Get-Content "$shared\hang-reader.txt" -Raw -ErrorAction SilentlyContinue)) }
}

Section 'win.projfs.standardUser' {
  $uroot = 'C:\Users\Public\fsprobe-u\home\Studio'
  $j = StartAsUser @"
`$ErrorActionPreference='Continue'
whoami; whoami /groups | Select-String -Pattern 'Administrators|High Mandatory|Medium Mandatory'
`$p = Start-Process '$pf' -ArgumentList @('serve','$uroot','$far','$shared\ustop') -RedirectStandardOutput '$shared\uprov.log' -PassThru -WindowStyle Hidden
Start-Sleep 3
Get-Content '$shared\uprov.log'
try { Get-Content '$uroot\stat.txt' } catch { "read failed: `$_" }
New-Item -ItemType File -Path '$shared\uready' -Force | Out-Null
Start-Sleep 15
New-Item -ItemType File -Path '$shared\ustop' -Force | Out-Null
[void]`$p.WaitForExit(10000)
"@
  for ($i = 0; $i -lt 60 -and -not (Test-Path "$shared\uready"); $i++) { Start-Sleep 1 }
  # While the standard user's provider runs: what the runner (another account, another logon session) sees.
  Fact 'win.projfs.standardUser.otherAccountSees' (Run "Get-Content '$uroot\stat.txt'; (Get-ChildItem '$uroot').Count" 20)
  Fact 'win.projfs.standardUser' (Brief (WaitUser $j 120) 1500)
}

# ---- WinFsp --------------------------------------------------------------------------------------------------
Section 'win.winfsp.install' {
  $msi = Join-Path $env:RUNNER_TEMP 'winfsp.msi'
  Invoke-WebRequest -Uri 'https://github.com/winfsp/winfsp/releases/download/v2.1/winfsp-2.1.25156.msi' -OutFile $msi
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process msiexec.exe -ArgumentList @('/i', $msi, '/qn', 'INSTALLLEVEL=1000') -Wait -PassThru
  Fact 'win.winfsp.install' @{ exitCode = $p.ExitCode; rebootRequired = ($p.ExitCode -eq 3010); seconds = [math]::Round($sw.Elapsed.TotalSeconds) }
  $script:memfs = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'memfs-x64.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
  Fact 'win.winfsp.memfs' "$script:memfs"
  Fact 'win.winfsp.driver' (Brief (sc.exe query WinFsp) 300)
}

Section 'win.winfsp.sessions' {
  if (-not $script:memfs) { return }
  # As the standard user (its own logon session, as a pool account's command has): a drive letter and a network volume.
  $j = StartAsUser @"
`$ErrorActionPreference='Continue'
`$a = Start-Process '$($script:memfs)' -ArgumentList @('-i','-F','NTFS','-m','Y:') -PassThru -WindowStyle Hidden
`$b = Start-Process '$($script:memfs)' -ArgumentList @('-i','-F','NTFS','-u','\fsprobe\share','-m','*') -PassThru -WindowStyle Hidden
Start-Sleep 4
'driveLetterOwnSession=' + (Test-Path 'Y:\')
'uncOwnSession=' + (Test-Path '\\fsprobe\share\')
'x' | Set-Content 'Y:\mine.txt'; 'y' | Set-Content '\\fsprobe\share\mine.txt'
New-Item -ItemType File -Path '$shared\wready' -Force | Out-Null
Start-Sleep 20
`$a.Kill(); `$b.Kill()
"@
  for ($i = 0; $i -lt 60 -and -not (Test-Path "$shared\wready"); $i++) { Start-Sleep 1 }
  Fact 'win.winfsp.otherSession' @{ driveLetter = (Run "Test-Path 'Y:\'" 10); unc = (Run "Test-Path '\\fsprobe\share\'; Get-Content '\\fsprobe\share\mine.txt'" 15); netView = (Run 'net use' 10) }
  Fact 'win.winfsp.standardUser' (Brief (WaitUser $j 120) 1500)
}

Section 'win.winfsp.hang' {
  if (-not $script:memfs) { return }
  Add-Type -Namespace P -Name N -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
  $m = Start-Process $script:memfs -ArgumentList @('-i', '-F', 'NTFS', '-m', 'X:') -PassThru -WindowStyle Hidden
  Start-Sleep 3
  'hello' | Set-Content 'X:\f.txt'
  Fact 'win.winfsp.mounted' (Run "Get-Content 'X:\f.txt'; (Get-PSDrive X).Free" 10)
  [void][P.N]::NtSuspendProcess($m.Handle)
  $reader = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-Command', "`$sw=[Diagnostics.Stopwatch]::StartNew(); try { Get-Content 'X:\f.txt' } catch { `$_.Exception.Message }; `$sw.ElapsedMilliseconds") -RedirectStandardOutput "$shared\wf-reader.txt" -PassThru -WindowStyle Hidden
  $timeline = @()
  $clock = [Diagnostics.Stopwatch]::StartNew()
  foreach ($t in 2, 10, 30) {
    $left = $t * 1000 - $clock.ElapsedMilliseconds; if ($left -gt 0) { Start-Sleep -Milliseconds $left }
    $timeline += @{ t = $t; cmdDirC = (RunCmd 'dir C:\ /b' 5); cmdVolC = (RunCmd 'vol C:' 5); cmdTypeOther = (RunCmd "type $far\stat.txt" 5); cmdTypeFrozen = (RunCmd 'type X:\f.txt' 5); cmdNetUse = (RunCmd 'net use' 5); newRead = (Run "Get-Content 'X:\f.txt'" 5); psDrives = (Run '(Get-PSDrive -PSProvider FileSystem).Name -join ","' 5); driveInfoFree = (Run '[IO.DriveInfo]::GetDrives() | ForEach-Object { "$($_.Name):$($_.AvailableFreeSpace)" }' 5); dirC = (Run "(Get-ChildItem C:\).Count" 5); readerExited = $reader.HasExited }
  }
  Fact 'win.winfsp.hang.timeline' $timeline
  $m.Kill()
  Fact 'win.winfsp.hang.afterKill' @{ readerExited = $reader.WaitForExit(20000); reader = (Brief (Get-Content "$shared\wf-reader.txt" -Raw -ErrorAction SilentlyContinue)); volume = (Run "Test-Path 'X:\'" 10) }
}

Section 'win.winfsp.poolSessionFreeze' {
  if (-not $script:memfs) { return }
  # A drive letter mounted in the standard user's own logon session (a pool account's), frozen: what the runner's
  # session (the person's) sees while it is frozen.
  $j = StartAsUser @"
`$a = Start-Process '$($script:memfs)' -ArgumentList @('-i','-F','NTFS','-m','Q:') -PassThru -WindowStyle Hidden
Start-Sleep 3
'z' | Set-Content 'Q:\f.txt'
Set-Content '$shared\qpid' `$a.Id
New-Item -ItemType File -Path '$shared\qready' -Force | Out-Null
Start-Sleep 70
try { `$a.Kill() } catch {}
"@
  for ($i = 0; $i -lt 60 -and -not (Test-Path "$shared\qready"); $i++) { Start-Sleep 1 }
  $qpid = [int](Get-Content "$shared\qpid" -ErrorAction SilentlyContinue)
  $qp = Get-Process -Id $qpid -ErrorAction SilentlyContinue
  if (-not $qp) { Fact 'win.winfsp.poolSessionFreeze' 'memfs not found'; return }
  [void][P.N]::NtSuspendProcess($qp.Handle)
  $timeline = @()
  $clock = [Diagnostics.Stopwatch]::StartNew()
  foreach ($t in 2, 10, 25) {
    $left = $t * 1000 - $clock.ElapsedMilliseconds; if ($left -gt 0) { Start-Sleep -Milliseconds $left }
    $timeline += @{ t = $t; psNewProcess = (Run "(Get-ChildItem C:\).Count" 5); psDriveInfo = (Run '[IO.DriveInfo]::GetDrives() | ForEach-Object { "$($_.Name):$($_.AvailableFreeSpace)" }' 5); cmdDirC = (RunCmd 'dir C:\ /b' 5); qVisibleHere = (RunCmd 'if exist Q:\ (echo yes) else (echo no)' 5) }
  }
  Fact 'win.winfsp.poolSessionFreeze.timeline' $timeline
  [void][P.N]::NtResumeProcess($qp.Handle)
  Fact 'win.winfsp.poolSessionFreeze.user' (Brief (WaitUser $j 120) 300)
}

# ---- the built-in redirectors: WebDAV (WebClient) and NFS -------------------------------------------------
Section 'win.redirectors' {
  $w = Install-WindowsFeature WebDAV-Redirector -ErrorAction Continue
  Fact 'win.webdav.install' @{ success = $w.Success; restartNeeded = "$($w.RestartNeeded)"; exitCode = "$($w.ExitCode)" }
  Fact 'win.webdav.service' (Brief (Get-Service WebClient -ErrorAction SilentlyContinue | Select-Object Status, StartType) 200)
  $n = Install-WindowsFeature NFS-Client -ErrorAction Continue
  Fact 'win.nfs.install' @{ success = $n.Success; restartNeeded = "$($n.RestartNeeded)"; exitCode = "$($n.ExitCode)" }
  if ((Get-Service WebClient -ErrorAction SilentlyContinue)) {
    Start-Service WebClient -ErrorAction SilentlyContinue
    $dav = Start-Process (Join-Path $Bin 'davd.exe') -ArgumentList @('-root', $far) -RedirectStandardOutput "$shared\davd.txt" -PassThru -WindowStyle Hidden
    Start-Sleep 2
    $a = Get-Content "$shared\davd.txt" | ConvertFrom-Json
    $base = FreeC
    $m = Run "net use W: http://127.0.0.1:$($a.port)/ 2>&1; Get-Content W:\stat.txt" 60
    Fact 'win.webdav.map' $m
    $r = Run "`$f=[IO.File]::OpenRead('W:\big200'); [void]`$f.Seek(100MB,'Begin'); `$b=New-Object byte[] (1MB); `$f.Read(`$b,0,`$b.Length); `$f.Close()" 300
    $stats = Invoke-RestMethod "http://127.0.0.1:$($a.ctl)/stats" -TimeoutSec 5
    $cache = Get-ChildItem 'C:\Windows\ServiceProfiles\LocalService\AppData\Local\Temp\TfsStore' -Recurse -File -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 3 FullName, Length
    Fact 'win.webdav.read1MiBMiddle' @{ run = $r; serverSentMB = (MB $stats.sentBytes); last = ($stats.last | Select-Object -Last 4); cache = $cache; localDeltaMB = (MB ($base - (FreeC))) }
    Fact 'win.webdav.standardUserSeesW' (Brief (WaitUser (StartAsUser "Test-Path 'W:\'; net use") 60) 400)
    [void](Run 'net use W: /delete /y' 20)
    $dav.Kill()
  }
}

Fact 'done' $true
exit 0
