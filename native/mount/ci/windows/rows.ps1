# CI only: lane WM's Windows prototype rows (the security review's R1 to R4, the point by handle, and the control
# devices' block), on a GitHub Windows runner. The runner stands for the computer; `wmperson` is the person (it runs the
# stand-in engine, which runs the helper); `wmpool1` and `wmpool2` stand in for pool accounts (Start-Process
# -Credential: the Secondary Logon service may hand several launches of one account the SAME logon session, so these
# never stand for two leases of one account); srt-win's own pool account for R2, R3 and R4 (each srt-win run is a logon
# session of its own). Every row prints one `[wm] <row>=<json>` evidence line.
#   rows.ps1 -Helper <moss-mount.exe> -Srt <srt-win.exe> -Engine <engine bundle .js>
param([string]$Helper, [string]$Srt, [string]$Engine, [string]$Part = '', [string]$Doors = '', [string]$InjectHelper = '')
$env:WM_PROBE = '1'
. "$PSScriptRoot/lib.ps1"
# Each part runs on a runner of its own (the workflow's matrix): the shared setup, then only its sections, so a runner
# that stops answering takes no other part's evidence with it. No part named: every section.
$sectionsOf = @{
  mount = @('install.core', 'readahead.unit', 'point', 'R1', 'R2', 'R3', 'R4.core', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10', 'R11', 'R12', 'resync', 'resyncFlood', 'openFlood', 'purgeMany', 'noThread', 'renameHeld', 'cleanupCheck', 'hiddenName', 'dirtyPages', 'sharedSection', 'inflight', 'slow5s', 'slowClose', 'slow40', 'slow200', 'irpTimeout', 'hardening', 'end')
  loads = @('install.core', 'devices', 'close.tasks', 'close.setup', 'close.ctl.a', 'close.ctl.c', 'close.repairTask', 'close.stampClass', 'close.a', 'close.c', 'R4.blocked', 'R2b', 'close.poolLoads', 'close.remove')
  launcher = @('install.core', 'close.tasks', 'close.setup', 'close.stampClass', 'install.developer', 'close.afterInstaller', 'R4.developer', 'close.b', 'close.d', 'close.remove', 'close.ctl.b', 'close.ctl.d')
  repair = @('install.core', 'close.tasks', 'close.setup', 'close.stampClass', 'close.repair')
  foreign = @('install.core', 'close.tasks', 'close.setup', 'close.foreign')
  doors = @('doors.absent', 'doors.preSetup', 'close.tasks', 'doors.installAfter', 'doors.before', 'doors.setup', 'doors.loads', 'doors.remove', 'doors.foreign', 'doors.callback', 'doors.authz', 'doors.reinstall', 'doors.group', 'doors.cutoff.setup', 'doors.cutoff.remove', 'doors.cutoff.before', 'doors.cutoff.repair', 'doors.cutoff.byhand', 'doors.adopt.record', 'doors.adopt.more', 'doors.silence.late', 'doors.silence.task')
  custom = @('close.tasks', 'custom')
}
# A row's expectation: a failed one is printed and fails the job at the end (the evidence lines are printed either way).
$script:failed = @()
function Expect([string]$k, [bool]$ok) { if (-not $ok) { $script:failed += $k; Write-Output "[wm] EXPECT FAILED: $k" } }
function Section([string]$name, [scriptblock]$b) {
  if ($Part -and -not ($sectionsOf[$Part] -contains $name)) { return }
  Write-Output "::group::$name"
  Write-Output "[wm-time] $name start $([DateTimeOffset]::UtcNow.ToString('HH:mm:ss'))"
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try { & $b } catch { Fact "$name.error" (Brief $_ 1500); $script:failed += "$name (error)" }
  Write-Output "[wm-time] $name $([math]::Round($sw.Elapsed.TotalSeconds, 1)) s"
  Write-Output '::endgroup::'
}
icacls $Shared /grant '*S-1-1-0:(OI)(CI)RX' | Out-Null

$bin = 'C:\wmp\bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
Copy-Item -Force $Helper "$bin\moss-mount.exe"
# The CI-only build with failures the rows can't cause from outside (Cargo feature `test-inject`; never packaged).
if ($InjectHelper) { Copy-Item -Force $InjectHelper "$bin\moss-mount-inject.exe" }
Copy-Item -Force $Engine "$bin\engine.js"
if ($Doors) { Copy-Item -Force $Doors "$bin\doors.js" }
Copy-Item -Force (Get-Command bun).Source "$bin\bun.exe"
icacls $bin /grant '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

Section 'install.core' { Fact 'install.core' (Install-WinFsp '') }
$launchctl = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'launchctl-x64.exe' | Select-Object -First 1).FullName
$fsptool = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'fsptool-x64.exe' | Select-Object -First 1).FullName

# The helper's read-ahead buffer (src/windows/readahead.rs): its unit tests, run here on the Windows runner by their
# module path (the build step's `cargo test lease_keys` runs only the lease-key test).
Section 'readahead.unit' {
  $manifest = (Resolve-Path "$PSScriptRoot/../../Cargo.toml").Path
  $out = & cargo test --release --locked --manifest-path $manifest 'windows::readahead::' 2>&1
  $rc = $LASTEXITCODE
  $lines = @($out | ForEach-Object { "$_" })
  $result = ($lines | Where-Object { $_ -match '^test result:' } | Select-Object -Last 1)
  Fact 'readahead.unit' @{ rc = $rc; result = "$result" }
  if ($rc -ne 0) { Write-Output ($lines | Select-Object -Last 80) }
  Expect 'readahead.unit' (($rc -eq 0) -and ("$result" -match ' 0 failed') -and ("$result" -notmatch ' 0 passed'))
}

$person = New-Account 'wmperson'
$pool1 = New-Account 'wmpool1'
$pool2 = New-Account 'wmpool2'

# srt-win's pool account and the sandbox group (every pool account is in it).
$P = 'moss-sb-0a0b0c-1'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$out = & $Srt install --sandbox-user $P --sublayer-guid ([guid]::NewGuid().ToString().ToUpper()) --owner-sid $me 2>&1
Fact 'srt.install' @{ rc = $LASTEXITCODE; out = (Brief $out 200) }
$PS = (New-Object System.Security.Principal.NTAccount($P)).Translate([System.Security.Principal.SecurityIdentifier]).Value
$G = (New-Object System.Security.Principal.NTAccount('sandbox-runtime-users')).Translate([System.Security.Principal.SecurityIdentifier]).Value
icacls "$bin" /grant "*${PS}:(OI)(CI)RX" | Out-Null
function SrtCmd([string]$cmd, [int]$t = 90) {
  $f = Join-Path $Shared ('x-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.cmd')
  Set-Content -Path $f -Encoding ascii -Value @('@echo off', $cmd)
  Wait-Limited (Start-Limited $Srt @('exec', '--quiet', '--user', $P, '--write-restricted-token', '--', "$env:SystemRoot\System32\cmd.exe", '/d', '/c', $f)) $t
}

# ---- the product's doors (packages/core/src/fence/win-winfsp.ts, through native/mount/ci/windows/doors.ts) ---------------
$doorPool = 'C:\wmp\pool-doors'
function Doors([string]$mode, $cred = $null) {
  $line = "`"$bin\bun.exe`" `"$bin\doors.js`" $mode --pool `"$doorPool`" --owner $($person.sid) --helper `"$bin\moss-mount.exe`" --member ${P}:$PS"
  # cmd /c with more than two quotes takes off the first and the last: the line goes in one more pair of its own.
  if ($cred) { $r = Wait-Limited (Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', ('"' + $line + '"')) $cred) 180 3000; return @{ rc = $r.rc; out = $r.out } }
  $o = & cmd.exe /d /c $line 2>&1; return @{ rc = $LASTEXITCODE; out = (Brief $o 3000) }
}
Section 'doors.absent' {
  New-Item -ItemType Directory -Force -Path $doorPool | Out-Null
  icacls $doorPool /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($person.sid):(RX)" | Out-Null
  Fact 'doors.absent.installed' (Test-Path 'C:\Program Files (x86)\WinFsp')
  # What `reg query /k /f WinFsp` says and exits with when no WinFsp service is there (the engine's fallback reads it).
  $rq = (reg query 'HKLM\SYSTEM\CurrentControlSet\Services' /k /f WinFsp 2>&1 | Out-String)
  Fact 'doors.absent.regQuery' @{ exit = $LASTEXITCODE; out = (Brief $rq 200) }
  $gate = Doors 'gate' $person.cred
  Fact 'doors.absent.gate' $gate
  Expect 'doors.absent: nothing refused' ("$($gate.out)" -match 'answer.{0,4}:null')
}
# Setup on a computer without WinFsp: the class value is written all the same (SYSTEM makes the key), recorded.
Section 'doors.preSetup' {
  Fact 'doors.preSetup' (Doors 'setup')
  Fact 'doors.preSetup.record' (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 900)
  Expect 'doors.preSetup recorded, the class key made by setup' ((Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) -match '"classKeyExisted":false')
}
Section 'doors.install' {
  Fact 'doors.install' (Install-WinFsp '')
  $script:launchctl = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'launchctl-x64.exe' | Select-Object -First 1).FullName
  $script:fsptool = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'fsptool-x64.exe' | Select-Object -First 1).FullName
  $script:svc = (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name
  # The driver loaded once, as on any computer where WinFsp was used: Windows makes the class key then.
  Fact 'doors.install.firstLoad' (RunCmd "`"$bin\moss-mount.exe`" --probe-create" $person.cred)
}

# A PowerShell 7 process (as a given account), its script whole in one encoded argument.
function RunPwsh([string]$cmd, $cred = $null, [int]$timeoutSec = 60) {
  $b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("`$ProgressPreference='SilentlyContinue';$cmd"))
  Wait-Limited (Start-Limited (Get-Command pwsh).Source @('-NoProfile', '-NonInteractive', '-EncodedCommand', $b64) $cred) $timeoutSec 2000
}

# One mount: a scratch folder and its home owned by the person, a far folder, a control file and a log.
function New-Place([string]$bot, [string[]]$readers) {
  $s = "C:\wmp\scratch\$bot"
  New-OwnedFolder $s $person.sid $readers
  New-OwnedFolder "$s\home" $person.sid $readers
  $far = "C:\wmp\far\$bot"
  New-OwnedFolder $far $person.sid
  $ctl = "C:\wmp\ctl\$bot"
  New-OwnedFolder $ctl $person.sid
  icacls $ctl /grant '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  return @{ bot = $bot; scratch = $s; point = "$s\home\Studio"; far = $far; control = "$ctl\control.txt"; log = "$ctl\log.jsonl" }
}
function Start-Engine($p, [string]$expect = '', [string[]]$extra = @(), [string]$helperExe = "$bin\moss-mount.exe") {
  Set-Content -Path $p.control -Value '' -Encoding ascii
  # Each start reads its own log: a "mounted" an earlier start of this place wrote must not count.
  if (Test-Path $p.log) { Add-Content -Path "$($p.log).old" -Value (Get-Content $p.log); Remove-Item -Force $p.log }
  $ea = @("$bin\engine.js", '--helper', $helperExe, '--mount', $p.point, '--root', $p.far, '--control', $p.control, '--log', $p.log)
  if ($expect) { $ea += @('--expect', $expect) }
  $ea += $extra
  $j = Start-Limited "$bin\bun.exe" $ea $person.cred
  $ok = $false
  for ($i = 0; $i -lt 80; $i++) { if ((Test-Path $p.log) -and (Select-String -Path $p.log -Pattern '"event":"mounted"' -Quiet)) { $ok = $true; break }; if ($j.p -and $j.p.HasExited) { break }; Start-Sleep -Milliseconds 250 }
  $j.mounted = $ok
  return $j
}
function Log($p, [int]$last = 12) { @(Get-Content $p.log -ErrorAction SilentlyContinue | Select-Object -Last $last) }
function Ctl($p, [string]$line) { Add-Content -Path $p.control -Value $line -Encoding ascii }
function Wait-Applied($p, [int]$gen, [int]$ms = 60000) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $ms) { if (Select-String -Path $p.log -Pattern "`"event`":`"applied`",`"generation`":$gen" -Quiet) { return $sw.ElapsedMilliseconds }; Start-Sleep -Milliseconds 50 }
  return -1
}
function Lease([string]$sid, [string]$logon, [string]$access = 'rw') { @{ sid = "$sid/$logon"; access = $access } }
# A row's reads count only with its callers in force: each `callers` waits for the helper's answer (up to a minute), an answer
# slower than the engine's own wait (10 s) is a fact of its own, and one that never comes fails the row by its name.
function Callers($p, [int]$gen, $list) {
  # A lease with no logon is the runner's pool giving none (its process never wrote one, in 90 s), not the helper's answer: the row is
  # failed by that name and nothing is sent, instead of a lease for nobody and a minute's wait for the helper (run 47820995122, R1).
  if (@($list | Where-Object { $_.sid -match '/$' }).Count -gt 0) {
    $k = "callers $gen at $($p.point): the runner's pool gave no logon in 90 s (the runner's, not the helper's)"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k"
    return -1
  }
  Ctl $p ("callers $gen " + (ConvertTo-Json -Compress -InputObject @($list)))
  $ms = Wait-Applied $p $gen
  # Written to the host, not the output: the answer's time is this function's one return value.
  if ($ms -gt 10000) { Write-Host "[wm] callers.slow={`"point`":$(ConvertTo-Json $p.point),`"generation`":$gen,`"ms`":$ms}" }
  if ($ms -lt 0) { $k = "callers $gen at $($p.point): the helper answered within a minute"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k" }
  # What the helper was sent and what it said, so a set it refused (a lease with no logon) is told apart from one it was slow with.
  if ($ms -lt 0) { Write-Host ("[wm] callers.failed=" + (ConvertTo-Json -Compress -Depth 6 @{ generation = $gen; sent = @($list); emptyLogons = @($list | Where-Object { "$($_.sid)" -match '/$' }).Count; helperLog = @(Log $p 15) })) }
  return $ms
}

# A pool process's script: writes its logon SID, waits for `go1`, runs `$a`, writes `ready`, waits for `go2`, runs `$b`.
# Every probe line is reported the moment it is known (a probe may end the process), and every probe stops on its first
# error (a non-terminating error is not an ok). `-Stdout`: the command writes NOTHING to disk (the fence's
# write-restricted token lets it write nowhere here); every line goes to its standard output, which the engine side
# made and reads (`LOGON <sid>`, `P <probe line>`, `READY`, `DONE`), and it only reads the go files.
function Pool-Script([string]$dir, [string]$a, [string]$b, [switch]$Stdout) {
  if ($Stdout) {
    return @"
`$ErrorActionPreference = 'Continue'
function Say([string]`$l) { [Console]::Out.WriteLine(`$l); [Console]::Out.Flush() }
function Probe([string]`$k, [scriptblock]`$s) {
  `$ErrorActionPreference = 'Stop'
  `$line = try { `$v = & `$s; "`$k=ok `$v" } catch { `$e = `$_.Exception; while (`$e.InnerException) { `$e = `$e.InnerException }; "`$k=FAIL `$(`$e.Message)" }
  Say "P `$line"
}
Say "LOGON `$(((whoami /logonid) -join '').Trim())"
while (-not (Test-Path '$dir\go1')) { Start-Sleep -Milliseconds 50 }
& { $a } | ForEach-Object { Say "P `$_" }
Say 'READY'
while (-not (Test-Path '$dir\go2')) { Start-Sleep -Milliseconds 50 }
& { $b } | Out-Null
Say 'DONE'
"@
  }
  return @"
`$ErrorActionPreference = 'Continue'
function Probe([string]`$k, [scriptblock]`$s) {
  `$ErrorActionPreference = 'Stop'
  `$line = try { `$v = & `$s; "`$k=ok `$v" } catch { `$e = `$_.Exception; while (`$e.InnerException) { `$e = `$e.InnerException }; "`$k=FAIL `$(`$e.Message)" }
  Add-Content -LiteralPath '$dir\progress.txt' -Value `$line
  `$line
}
(whoami /logonid) | Set-Content '$dir\logon.txt'
while (-not (Test-Path '$dir\go1')) { Start-Sleep -Milliseconds 50 }
`$r1 = & { $a }
`$r1 | Set-Content '$dir\ready.txt'
while (-not (Test-Path '$dir\go2')) { Start-Sleep -Milliseconds 50 }
`$r2 = & { $b }
`$r2 | Set-Content '$dir\done.txt'
"@
}
function Wait-Logon($j) {
  # The file exists before its text is written: a read of it is taken only once it holds the SID.
  $sw = [Diagnostics.Stopwatch]::StartNew()
  # Up to 90 s, as Start-SrtPool: a pool process on a busy runner has taken past 30 s to write its logon.
  $logon = ''
  while ($sw.ElapsedMilliseconds -lt 90000) {
    if (Test-Path "$($j.dir)\logon.txt") { $logon = ((Get-Content "$($j.dir)\logon.txt" -ErrorAction SilentlyContinue) -join '').Trim(); if ($logon) { break } }
    if ($j.p -and $j.p.HasExited) { break }
    Start-Sleep -Milliseconds 100
  }
  if (-not $logon) { $logon = ((Get-Content "$($j.dir)\logon.txt" -ErrorAction SilentlyContinue) -join '').Trim() }
  $j.logon = $logon
  return $j
}
function New-PoolDir([string]$name, [string]$sid) {
  $dir = Join-Path $Shared $name
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  icacls $dir /grant '*S-1-1-0:(OI)(CI)M' "*${sid}:(OI)(CI)M" | Out-Null
  return $dir
}
# As a stand-in account (Start-Process -Credential).
function Start-Pool($cred, [string]$name, [string]$a, [string]$b) {
  $dir = New-PoolDir $name $pool1.sid
  $f = Join-Path $dir 'run.ps1'
  Set-Content -Path $f -Value (Pool-Script $dir $a $b)
  $j = Start-Limited (Get-Command pwsh).Source @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $f) $cred
  $j.dir = $dir
  return (Wait-Logon $j)
}
# As srt-win's pool account, through srt-win, with the fence's write-restricted token: every call a srt-win run of its
# own (its own logon session). The command writes nothing; its lines come on the standard output the runner made.
function Start-SrtPool([string]$name, [string]$a, [string]$b) {
  $dir = New-PoolDir $name $PS
  $f = Join-Path $dir 'run.ps1'
  Set-Content -Path $f -Value (Pool-Script $dir $a $b -Stdout)
  $pwsh = (Get-Command pwsh).Source
  $envs = @('--env', "SystemRoot=$env:SystemRoot", '--env', "windir=$env:SystemRoot", '--env', "PATH=$env:SystemRoot\System32;$env:SystemRoot;$(Split-Path $pwsh)")
  $j = Start-Limited $Srt (@('exec', '--quiet', '--user', $P, '--write-restricted-token') + $envs + @('--', $pwsh, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $f))
  $j.dir = $dir; $j.stdout = $true; $j.token = 'write-restricted'
  # Up to 90 s: pwsh starting under a write-restricted token on a busy runner has taken past 30 s.
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt 90000) {
    $l = @(Get-Content "$($j.f).out" -ErrorAction SilentlyContinue | Where-Object { $_ -like 'LOGON *' })
    if ($l.Count -gt 0) { $j.logon = $l[0].Substring(6).Trim(); break }
    if ($j.p -and $j.p.HasExited) { break }
    Start-Sleep -Milliseconds 100
  }
  if (-not $j.logon) { $j.why = (Job-Out $j) }
  return $j
}
function Step($j, [string]$go, [string]$out) {
  Set-Content -Path (Join-Path $j.dir $go) -Value 'go'
  if ($j.stdout) {
    $mark = if ($go -eq 'go1') { 'READY' } else { 'DONE' }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt 30000) { if (@(Get-Content "$($j.f).out" -ErrorAction SilentlyContinue) -contains $mark) { break }; if ($j.p -and $j.p.HasExited) { break }; Start-Sleep -Milliseconds 100 }
    $lines = @(Get-Content "$($j.f).out" -ErrorAction SilentlyContinue)
    $from = if ($go -eq 'go1') { 0 } else { [Math]::Max(0, [Array]::IndexOf($lines, 'READY') + 1) }
    $got = @($lines | Select-Object -Skip $from | Where-Object { $_ -like 'P *' } | ForEach-Object { $_.Substring(2) })
    if ($lines -contains $mark) { return $got }
    return @{ unfinished = $true; lines = $got; exited = ($j.p -and $j.p.HasExited); out = (Job-Out $j) }
  }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir $out)) -and $sw.ElapsedMilliseconds -lt 30000) { if ($j.p -and $j.p.HasExited) { break }; Start-Sleep -Milliseconds 100 }
  $r = @(Get-Content (Join-Path $j.dir $out) -ErrorAction SilentlyContinue)
  if ($r.Count -gt 0) { return $r }
  # Not finished: what each probe said before, and whether the process is still there (an in-page error ends it).
  $exited = $j.p -and $j.p.HasExited
  return @{ unfinished = $true; progress = @(Get-Content (Join-Path $j.dir 'progress.txt') -ErrorAction SilentlyContinue); exited = $exited; exitCode = $(if ($exited) { '0x{0:x8}' -f $j.p.ExitCode } else { $null }); out = (Job-Out $j) }
}

# ---- the point, by handle ---------------------------------------------------------------------------------------------
$PA = New-Place 'botA' @($pool1.sid, $pool2.sid, $PS)
Set-Content "$($PA.far)\seed.txt" 'seed-A'
$big = New-Object byte[] (4MB); (New-Object Random 7).NextBytes($big); [IO.File]::WriteAllBytes("$($PA.far)\big.bin", $big)
$eA = $null
Section 'point' {
  $script:eA = Start-Engine $PA
  Fact 'point.mounted' @{ mounted = $script:eA.mounted; log = (Log $PA 6) }
  Fact 'point.reparse' (Brief (fsutil reparsepoint query $PA.point 2>&1) 400)
  Fact 'point.dacl' (Brief (icacls $PA.point 2>&1) 400)
  Fact 'point.sddl' (Get-Acl -LiteralPath $PA.point).Sddl
  # A home that is a junction (to a folder elsewhere): refused before anything is made.
  $J = New-Place 'botJ' @()
  Remove-Item -Force -Recurse "$($J.scratch)\home"
  New-OwnedFolder 'C:\wmp\elsewhere' $person.sid
  cmd /c mklink /J "$($J.scratch)\home" 'C:\wmp\elsewhere' | Out-Null
  & icacls "$($J.scratch)\home" /setowner "*$($person.sid)" /L | Out-Null
  $ej = Start-Engine $J
  Start-Sleep -Seconds 3
  Fact 'point.homeIsJunction' @{ mounted = $ej.mounted; madeElsewhere = (Test-Path 'C:\wmp\elsewhere\Studio'); log = (Log $J 4) }
  Stop-Job2 $ej
  # A point that already exists.
  $X = New-Place 'botX' @()
  New-Item -ItemType Directory -Force -Path $X.point | Out-Null
  $ex = Start-Engine $X
  Start-Sleep -Seconds 3
  Fact 'point.exists' @{ mounted = $ex.mounted; log = (Log $X 4) }
  Stop-Job2 $ex
}

# ---- R1: a lease dropped while mounted (no kernel cache: every handle's request reaches the helper) -------------------
Section 'R1' {
  $pt = $PA.point
  $sa = @"
`$global:rh = New-Object IO.FileStream('$pt\seed.txt', 'Open', 'Read', 'ReadWrite', 1)
`$global:wh = New-Object IO.FileStream('$pt\w.txt', 'OpenOrCreate', 'ReadWrite', 'ReadWrite', 1)
Probe 'map' { `$global:mm = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile('$pt\big.bin', 'Open', [NullString]::Value, 0, 'Read'); `$global:va = `$global:mm.CreateViewAccessor(0, 0, 'Read'); `$global:va.ReadByte(0) }
"opened: read=`$(`$global:rh.ReadByte())"
"@
  # The two view probes last: a page the system must fetch and can't is an in-page error, which ends the process.
  $sb = @"
Probe 'readHandle' { `$global:rh.Seek(0, 'Begin') | Out-Null; `$global:rh.ReadByte() }
Probe 'writeHandle' { `$global:wh.Write([byte[]](1,2,3), 0, 3); `$global:wh.Flush(`$true); 'wrote' }
Probe 'newOpen' { [IO.File]::ReadAllText('$pt\seed.txt') }
Probe 'viewTouchedPage' { `$global:va.ReadByte(0) }
Probe 'viewNewPage' { `$global:va.ReadByte(3MB) }
"@
  $j = Start-Pool $pool1.cred 'r1' $sa $sb
  # No logon from the runner's pool: the row has nothing to lease, so it fails by that name rather than leasing nobody (as R2 does).
  if (-not $j.logon) { $k = "R1 the runner's pool gave no logon in 90 s"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k"; Stop-Job2 $j; return }
  Fact 'R1.lease' @{ logon = $j.logon; applied1Ms = (Callers $PA 1 @(Lease $pool1.sid $j.logon)) }
  Fact 'R1.whileLeased' (Step $j 'go1' 'ready.txt')
  $ms = Callers $PA 2 @()
  Fact 'R1.dropped' @{ appliedMs = $ms }
  $ad = Step $j 'go2' 'done.txt'
  Fact 'R1.afterDrop' $ad
  $adt = ($ad | ConvertTo-Json -Compress -Depth 4)
  foreach ($x in 'readHandle=FAIL', 'writeHandle=FAIL', 'newOpen=FAIL') { Expect "R1 $x" ($adt -match [regex]::Escape($x)) }
  Fact 'R1.otherAccountNow' (RunCmd "type `"$pt\seed.txt`"" $pool2.cred)
  Fact 'R1.helperRefusals' @(Get-Content $PA.log | Where-Object { $_ -match 'refused' } | Select-Object -Last 6)
  Stop-Job2 $j
}

# ---- R2: a leftover of a pool account (an earlier srt-win run still going) and the same account leased to bot B ------
# under a later srt-win run (a logon session of its own)
Section 'R2' {
  $PB = New-Place 'botB' @($pool1.sid, $pool2.sid, $PS)
  Set-Content "$($PB.far)\seed.txt" 'seed-B'
  $eB = Start-Engine $PB
  Fact 'R2.mountedB' $eB.mounted
  $ptA = $PA.point; $ptB = $PB.point
  $sa = @"
`$global:h = New-Object IO.FileStream('$ptA\seed.txt', 'Open', 'Read', 'ReadWrite', 1)
Set-Location -LiteralPath '$ptA'
"leftover holds a handle and its working folder in A: `$((Get-Location).Path) read=`$(`$global:h.ReadByte())"
"@
  $sb = @"
Probe 'openInB' { [IO.File]::ReadAllText('$ptB\seed.txt') }
Probe 'listB' { [IO.Directory]::GetFileSystemEntries('$ptB').Count }
Probe 'oldHandleInA' { `$global:h.Seek(0, 'Begin') | Out-Null; `$global:h.ReadByte() }
Probe 'newOpenInA' { [IO.File]::ReadAllText('$ptA\seed.txt') }
Probe 'relativeInA' { [IO.File]::ReadAllText((Join-Path (Get-Location).Path 'seed.txt')) }
"@
  $left = Start-SrtPool 'r2left' $sa $sb
  Fact 'R2.leftoverRun' @{ logon = $left.logon; token = $left.token; why = $left.why }
  # No logon from the runner's pool: the row has nothing to lease, so it fails by that name rather than leasing nobody.
  if (-not $left.logon) { $k = "R2 the runner's pool gave no logon in 90 s"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k"; Stop-Job2 $left; $script:PB = $PB; $script:eB = $eB; return }
  Callers $PA 3 @(Lease $PS $left.logon) | Out-Null
  Fact 'R2.leftover' (Step $left 'go1' 'ready.txt')
  # The command ends (A drops the lease); its process stays (the leftover); the account's next run is leased to B.
  Callers $PA 4 @() | Out-Null
  $next = Start-SrtPool 'r2next' "'next'" "Probe 'openInB' { [IO.File]::ReadAllText('$ptB\seed.txt') }"
  Callers $PB 1 @(Lease $PS $next.logon) | Out-Null
  Fact 'R2.newLease' @{ logon = $next.logon; token = $next.token; differs = ([bool]$next.logon -and $next.logon -ne $left.logon); leftoverAlive = -not $left.p.HasExited }
  $ln = Step $left 'go2' 'done.txt'
  Fact 'R2.leftoverNow' $ln
  Expect 'R2 the leftover is refused in B' ((($ln | ConvertTo-Json -Compress) -match 'openInB=FAIL') -and (($ln | ConvertTo-Json -Compress) -match 'listB=FAIL'))
  $null = Step $next 'go1' 'ready.txt'
  $nl = Step $next 'go2' 'done.txt'
  Fact 'R2.newLesseeNow' $nl
  Expect 'R2 the new lessee reads B' (($nl | ConvertTo-Json -Compress) -match 'openInB=ok')
  Fact 'R2.helperRefusalsB' @(Get-Content $PB.log | Where-Object { $_ -match 'refused opener' } | Select-Object -Last 4)
  Fact 'R2.reset' 'not run here: the SYSTEM reset of the fence (moss-core sandbox reset) is not in this job; the leftover was refused before it'
  Stop-Job2 $left; Stop-Job2 $next
  $script:PB = $PB; $script:eB = $eB
}

# ---- R3 and R4 through srt-win -----------------------------------------------------------------------------------------
Section 'R3' {
  $ptB = $script:PB.point
  $r1 = SrtCmd "whoami /logonid & type `"$ptB\seed.txt`""
  $r2 = SrtCmd "whoami /logonid & type `"$ptB\seed.txt`""
  $refused = @(Get-Content $script:PB.log | Where-Object { $_ -match 'refused opener' -and $_ -match [regex]::Escape($PS) } | ForEach-Object { if ($_ -match '(S-1-5-21-[0-9-]+/S-1-5-5-[0-9-]+)') { $matches[1] } } | Select-Object -Unique)
  Fact 'R3.runs' @{ first = $r1.out; second = $r2.out }
  $distinct = @($refused | ForEach-Object { ($_ -split '/')[1] } | Select-Object -Unique).Count
  Fact 'R3.openersSeenByHelper' @{ keys = $refused; distinctLogons = $distinct }
  Expect 'R3 two srt-win runs, two logon sessions' ($distinct -ge 2)
}

function R4([string]$label) {
  $r = SrtCmd "`"$bin\moss-mount.exe`" --probe-create"
  Fact "R4.$label.createVolume" $r
  # The network volume held 10 s by the pool command, the runner looking at its UNC name meanwhile.
  $h = Start-Limited $Srt @('exec', '--quiet', '--user', $P, '--write-restricted-token', '--', "$bin\moss-mount.exe", '--probe-create', '--probe-hold', '10')
  Start-Sleep -Seconds 4
  Fact "R4.$label.heldNetVolume" @{ runnerSees = (RunCmd 'dir \\wmprobe\share' $null 10); personSees = (RunCmd 'dir \\wmprobe\share' $person.cred 10); netUse = (Brief (net use 2>&1) 300); exec = (Wait-Limited $h 30) }
  $l = SrtCmd "`"$launchctl`" start memfs64 wm$label \wm$label\share Q: & `"$launchctl`" list"
  Fact "R4.$label.launcherStart" @{ exec = $l; runnerSees = (RunCmd "dir \\wm$label\share" $null 10) }
  & $launchctl stop memfs64 "wm$label" 2>&1 | Out-Null
  Fact "R4.$label.asPerson" (RunCmd "`"$bin\moss-mount.exe`" --probe-create" $person.cred)
}
Section 'R4.core' { R4 'core' }

# ---- R5: the point's place under a racing command; a stale point cleared; what isn't ours left -----------------------
# A folder's identity as the engine's `--expect` gives it: `<volume serial>:<file id>`, both decimal.
function IdOf([string]$path) {
  # Read exactly as the stand-in engine reads them (Bun's lstat, `dev:ino`).
  (& "$bin\bun.exe" -e "const s=require('fs').lstatSync(process.argv[1],{bigint:true});console.log(s.dev+':'+s.ino)" $path 2>&1 | Out-String).Trim()
}
function ExpectOf($p) { $l = Get-Content $p.log -ErrorAction SilentlyContinue | Where-Object { $_ -match '"event":"start"' } | Select-Object -First 1; if ($l -match '"expect":"([^"]+)"') { $matches[1] } else { '' } }
function End-Engine($p, $e) { Ctl $p 'end done'; Start-Sleep -Milliseconds 800; Stop-Job2 $e }
Section 'R5' {
  # a. A stale point: a junction the person owns to a volume that no longer exists (a helper that died with the
  #    computer): cleared before the mount, and the place mounts.
  $S = New-Place 'botS' @()
  # mklink won't make a junction to a volume that doesn't exist: made through FSCTL_SET_REPARSE_POINT, as the person.
  $junction = @'
Add-Type -TypeDefinition @"
using System; using System.IO; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;
public static class WmJunction {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] i, int il, IntPtr o, int ol, out int r, IntPtr ov);
  public static string Make(string path, string target) {
    Directory.CreateDirectory(path);
    using (var h = CreateFileW(path, 0x40000000, 7, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero)) {
      if (h.IsInvalid) return "open " + Marshal.GetLastWin32Error();
      byte[] t = System.Text.Encoding.Unicode.GetBytes(target);
      int pl = t.Length + 2 + t.Length + 2;
      byte[] b = new byte[16 + pl];
      BitConverter.GetBytes(0xA0000003u).CopyTo(b, 0); BitConverter.GetBytes((ushort)(8 + pl)).CopyTo(b, 4);
      BitConverter.GetBytes((ushort)0).CopyTo(b, 8); BitConverter.GetBytes((ushort)t.Length).CopyTo(b, 10);
      BitConverter.GetBytes((ushort)(t.Length + 2)).CopyTo(b, 12); BitConverter.GetBytes((ushort)t.Length).CopyTo(b, 14);
      t.CopyTo(b, 16); t.CopyTo(b, 16 + t.Length + 2);
      int r; if (!DeviceIoControl(h, 0x000900A4, b, b.Length, IntPtr.Zero, 0, out r, IntPtr.Zero)) return "set " + Marshal.GetLastWin32Error();
      return "made";
    }
  }
}
"@
'@
  # Made by the runner (a process started with another account's password may not have a command line this long), then
  # given to the person, as a junction the person's helper left would be.
  Invoke-Expression $junction
  $made = [WmJunction]::Make($S.point, '\Device\Volume{0badc0de-0000-4000-8000-000000000001}\')
  $own = (icacls $S.point /setowner "*$($person.sid)" /L 2>&1 | Out-String)
  $plant = @{ made = $made; owner = (Brief $own 120) }
  Fact 'R5.stale.planted' @{ plant = $plant; reparse = (Brief (fsutil reparsepoint query $S.point 2>&1) 200); owner = (Get-Acl -LiteralPath $S.point -ErrorAction SilentlyContinue).Owner }
  $e = Start-Engine $S
  $log = Log $S 12
  Fact 'R5.stale' @{ mounted = $e.mounted; log = $log }
  Expect 'R5 a stale point is cleared and the place mounts' ([bool]$e.mounted -and (($log -join ' ') -match 'removed a stale point'))
  End-Engine $S $e
  # b. Not ours to clear: a junction to a plain folder, and the live point of another mount: both left, said.
  $N = New-Place 'botN' @()
  New-OwnedFolder 'C:\wmp\elsewhere-n' $person.sid
  RunCmd "mklink /J `"$($N.point)`" C:\wmp\elsewhere-n" $person.cred | Out-Null
  $e = Start-Engine $N
  $log = Log $N 12
  Fact 'R5.notAVolume' @{ mounted = $e.mounted; log = $log; stillThere = (Test-Path -LiteralPath $N.point) }
  Expect 'R5 a junction to a folder is left and not mounted over' (-not $e.mounted -and (($log -join ' ') -match "isn't a volume"))
  Stop-Job2 $e
  $L = New-Place 'botL' @()
  $eL = Start-Engine $L
  # The helper's own "mounted … at" line reaches the log a moment after the mount does: read until it is there (2 s at most).
  $saidL = ''
  foreach ($w in 1..20) { if (((Get-Content $L.log -ErrorAction SilentlyContinue) -join ' ') -match 'mounted (\\\\Device\\\\Volume\{[0-9a-f-]+\}\\\\) at') { $saidL = $matches[1] -replace '\\\\', '\'; break }; Start-Sleep -Milliseconds 100 }
  $live = RunCmd ('"' + "`"$bin\moss-mount.exe`" --clear-leftover --mount `"$($L.point)`" --expect $(ExpectOf $L)" + '"') $person.cred
  # Read back after the attempt: the junction is still there, still the helper's own volume.
  $backL = MountTarget $L.point
  Fact 'R5.live' @{ mounted = $eL.mounted; clear = $live.out; helperSays = $saidL; pointReadsBackAfter = $backL }
  Expect 'R5 a live point is left' ("$($live.out)" -match 'is live' -and $eL.mounted -and $saidL -and $backL -eq $saidL)
  # A junction whose target LOOKS like a volume but whose GUID is malformed: left, said (never asked, never removed).
  $badG = @()
  foreach ($t in @('\Device\Volume{0badc0de-0000-4000-8000-00000000000}\', '\Device\Volume{0badc0de-0000-4000-8000-00000000000g}\', '\Device\Volume{0badc0de-0000-4000-8000-000000000001-1}\', '\Device\Volume{0badc0de00004000800000000000001a}\')) {
    $G2 = New-Place ('botG' + $badG.Count) @()
    $mk = [WmJunction]::Make($G2.point, $t)
    icacls $G2.point /setowner "*$($person.sid)" /L 2>&1 | Out-Null
    $c = RunCmd ('"' + "`"$bin\moss-mount.exe`" --clear-leftover --mount `"$($G2.point)`" --expect $(IdOf $G2.scratch),$(IdOf "$($G2.scratch)\home")" + '"') $person.cred
    $badG += @{ target = $t; made = $mk; clear = (Brief $c.out 200); after = (MountTarget $G2.point) }
  }
  Fact 'R5.badGuid' $badG
  Expect 'R5 a malformed volume GUID is refused: the junction left as it was' (@($badG | Where-Object { $_.made -eq 'made' -and $_.clear -match "isn't a volume" -and $_.after -eq $_.target }).Count -eq 4)
  End-Engine $L $eL
  # c. A racing command of the bot (write access to its scratch folder) renames home, plants a junction where it was,
  #    and puts it back, as fast as it can, while the place is mounted again and again with the identities recorded
  #    when the folders were made. No mount appears anywhere but the pinned folder; the point's list is protected.
  $R = New-Place 'botR' @()
  # As a bot's own scratch folder: it may rename and delete what is in it.
  icacls $R.scratch /grant "*$($pool1.sid):(OI)(CI)F" | Out-Null
  # And on home itself (its list doesn't inherit): the worst case, a command that may rename and replace home.
  icacls "$($R.scratch)\home" /grant "*$($pool1.sid):(OI)(CI)F" | Out-Null
  New-OwnedFolder 'C:\wmp\elsewhere-r' $person.sid
  icacls 'C:\wmp\elsewhere-r' /grant "*$($pool1.sid):(OI)(CI)M" | Out-Null
  $e0 = Start-Engine $R; $pinned = ExpectOf $R; End-Engine $R $e0
  $racer = @"
`$s = '$($R.scratch)'; `$n = 0; `$errs = @{}; `$sw = [Diagnostics.Stopwatch]::StartNew()
while (`$sw.Elapsed.TotalSeconds -lt 40) {
  try { Rename-Item -LiteralPath "`$s\home" 'home-x' -ErrorAction Stop; `$n++ } catch { `$m = `$_.Exception.Message; `$errs[`$m] = 1 + [int]`$errs[`$m] }
  cmd /c mklink /J "`$s\home" 'C:\wmp\elsewhere-r' 2>`$null | Out-Null
  Start-Sleep -Milliseconds 3
  cmd /c rmdir "`$s\home" 2>`$null | Out-Null
  try { Rename-Item -LiteralPath "`$s\home-x" 'home' -ErrorAction Stop } catch {}
}
"renames=`$n refused: " + ((`$errs.GetEnumerator() | ForEach-Object { "`$(`$_.Value)x `$(`$_.Key)" }) -join ' | ')
"@
  $rf = Join-Path $Shared 'r5-racer.ps1'; Set-Content -Path $rf -Value $racer
  $rj = Start-Limited (Get-Command pwsh).Source @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $rf) $pool1.cred
  $tries = @()
  for ($i = 0; $i -lt 8; $i++) {
    $e = Start-Engine $R $pinned
    # A folder that goes away during the walk (another row's end) is not an answer: the walk is tried again.
    $where = @()
    foreach ($w in 1..3) { try { $where = @(Get-ChildItem 'C:\wmp' -Recurse -Directory -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Studio' -and ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | ForEach-Object { $_.FullName }); break } catch { Start-Sleep -Milliseconds 200 } }
    $sddl = if ($e.mounted) { (Get-Acl -LiteralPath $R.point -ErrorAction SilentlyContinue).Sddl } else { '' }
    # The bot's own point SEEN where it should be: the junction at the pinned point read back, and the volume the helper
    # says it mounted there; they must be the same volume.
    $said = if (((Get-Content $R.log -ErrorAction SilentlyContinue) -join ' ') -match 'mounted (\\\\Device\\\\Volume\{[0-9a-f-]+\}\\\\) at') { $matches[1] -replace '\\\\', '\' } else { '' }
    $readBack = MountTarget $R.point
    # The folders the mount stands in, by identity: they must be the pinned ones (`--expect`, read before the race).
    $ids = if ($e.mounted) { "$(IdOf $R.scratch),$(IdOf "$($R.scratch)\home")" } else { '' }
    $logText = (Get-Content $R.log -ErrorAction SilentlyContinue) -join ' '
    $refusedBy = if ($logText -match "moss-mount: (home is a link or junction|home isn't a folder|home isn't this account's own[^`"]*|home isn't the folder the engine made[^`"]*|the scratch folder[^`"]*|making the point[^`"]*|home: [^`"]*)") { $matches[1] } else { '' }
    $tries += @{ mounted = $e.mounted; helperSays = $said; pointReadsBack = $readBack; samePoint = ($e.mounted -and $said -and $said -eq $readBack); pinned = $pinned; ids = $ids; sameFolders = ($ids -eq $pinned); refusedBy = $refusedBy; studios = $where; protected = ($sddl -match 'D:P') }
    End-Engine $R $e
  }
  $race = Wait-Limited $rj 60
  Fact 'R5.race' @{ racer = $race.out; tries = $tries; elsewhere = (Test-Path 'C:\wmp\elsewhere-r\Studio') }
  $stray = @($tries | ForEach-Object { $_.studios } | Where-Object { $_ -and $_ -notlike "$($R.scratch)\home\Studio" -and $_ -notlike 'C:\wmp\scratch\bot*\home\Studio' })
  Expect 'R5 no mount anywhere but the pinned folder' ($stray.Count -eq 0 -and -not (Test-Path 'C:\wmp\elsewhere-r\Studio'))
  Expect 'R5 a mounted point is protected' (@($tries | Where-Object { $_.mounted -and -not $_.protected }).Count -eq 0)
  # Each try is one of two things: the mount at the pinned point in the pinned folders, or a clean refusal naming the
  # check that caught the swap. Both counted; at least one mount (a helper that failed every time doesn't pass).
  $good = @($tries | Where-Object { $_.mounted -and $_.samePoint -and $_.sameFolders }).Count
  $clean = @($tries | Where-Object { -not $_.mounted -and $_.refusedBy }).Count
  Fact 'R5.race.outcomes' @{ tries = $tries.Count; mountedAtThePinnedPoint = $good; refusedCleanly = $clean }
  Expect 'R5 every try is the mount at the pinned point or a clean refusal' ($good + $clean -eq $tries.Count -and $good -gt 0)
}

# ---- R6: with 32 of a bot's requests in flight to a slow peer, the person is refused at once; a helper suspended from
# outside is ended by the engine's heartbeat, and a call blocked on it returns ----------------------------------------
Section 'R6' {
  $W = New-Place 'botW' @($pool1.sid)
  1..40 | ForEach-Object { Set-Content "$($W.far)\f$_.txt" "file $_" }
  $e = Start-Engine $W
  $pt = $W.point
  # The person's open of the point, timed inside one process (no start-up in it): 20 tries, the slowest.
  $measure = "`$t = @(); `$listed = 0; 1..20 | ForEach-Object { `$sw = [Diagnostics.Stopwatch]::StartNew(); try { [IO.Directory]::GetFileSystemEntries('$pt') | Out-Null; `$listed++ } catch { }; `$t += `$sw.ElapsedMilliseconds }; 'slowest=' + (`$t | Measure-Object -Maximum).Maximum + ' listed=' + `$listed"
  $idle = RunPwsh $measure $person.cred 120
  Fact 'R6.personIdle' $idle
  Ctl $W 'slow 1800'
  $j = Start-Pool $pool1.cred 'r6' "'ready'" "`$r = 1..32 | ForEach-Object -Parallel { try { [IO.File]::ReadAllText('$pt\f' + `$_ + '.txt').Length } catch { -1 } } -ThrottleLimit 32; Probe 'read' { (@(`$r | Where-Object { `$_ -gt 0 })).Count }"
  Callers $W 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  Start-Sleep -Milliseconds 700
  $busy = RunPwsh $measure $person.cred 60
  $inflight = @(Get-Content $W.log | Where-Object { $_ -match '"method":"mount\.(read|getattr)"' }).Count
  Fact 'R6.personWhileBusy' @{ measure = $busy.out; requestsSeenSoFar = $inflight }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 60000) { Start-Sleep -Milliseconds 200 }
  Fact 'R6.botRequests' @{ done = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue); ms = $sw.ElapsedMilliseconds }
  $slowest = if ("$($busy.out)" -match 'slowest=(\d+)') { [int]$matches[1] } else { 99999 }
  Expect 'R6 the person is refused in under 100 ms with 32 requests in flight' ($slowest -lt 100 -and "$($busy.out)" -match 'listed=0')
  Stop-Job2 $j
  Ctl $W 'slow 0'
  # The heartbeat: the helper suspended from outside; a bot's read blocked on it returns once the engine ends it.
  Ctl $W 'heartbeat 500 3000'
  Start-Sleep -Seconds 2
  $j2 = Start-Pool $pool1.cred 'r6b' "'ready'" "Probe 'blockedRead' { `$sw = [Diagnostics.Stopwatch]::StartNew(); try { [IO.File]::ReadAllText('$pt\f1.txt') | Out-Null; 'read' } catch { 'failed' }; ' after ' + `$sw.ElapsedMilliseconds + ' ms' }"
  Callers $W 2 @(Lease $pool1.sid $j2.logon) | Out-Null
  $null = Step $j2 'go1' 'ready.txt'
  $hp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount.exe' -and $_.CommandLine -like "*$pt*" } | Select-Object -First 1).ProcessId
  $suspended = [Wm.Nt]::NtSuspendProcess((Get-Process -Id $hp).Handle)
  $r = Step $j2 'go2' 'done.txt'
  $killed = [bool](Get-Content $W.log | Where-Object { $_ -match '"event":"watchdog"' })
  Fact 'R6.watchdog' @{ suspended = $suspended; blockedCall = $r; watchdog = $killed; helperGone = (-not (Get-Process -Id $hp -ErrorAction SilentlyContinue)); log = (Log $W 4) }
  Expect 'R6 the watchdog ended the suspended helper and the blocked call returned' ($killed -and (($r | ConvertTo-Json -Compress) -match 'blockedRead='))
  Stop-Job2 $j2
  Stop-Job2 $e
}

# ---- R7: a hostile holder ------------------------------------------------------------------------------------------
Section 'R7' {
  $H = New-Place 'botH' @($pool1.sid)
  Set-Content "$($H.far)\seed.txt" 'seed-H'
  $e = Start-Engine $H '' @('--hostile')
  $pt = $H.point
  $sb = @"
Probe 'list' { (Get-ChildItem -LiteralPath '$pt\hostile' -Force | ForEach-Object { `$_.Name }) -join '|' }
Probe 'colon' { Get-Content -LiteralPath '$pt\hostile\file:x' }
Probe 'growing' { `$b = [IO.File]::ReadAllBytes('$pt\hostile\growing.txt'); `$b.Length }
Probe 'linkAttrs' { (Get-Item -LiteralPath '$pt\hostile\link-to-c' -Force).Attributes.ToString() }
Probe 'utf16' { `$sw = [Diagnostics.Stopwatch]::StartNew(); try { (Get-ChildItem -LiteralPath '$pt\hostile-utf16' | ForEach-Object { `$_.Name }) -join '|' } catch { 'failed' }; ' in ' + `$sw.ElapsedMilliseconds + ' ms' }
Probe 'heldListings' { `$ens = New-Object 'System.Collections.Generic.List[System.Collections.Generic.IEnumerator[string]]'; `$fail = 0; foreach (`$k in 1..6) { try { `$en = [IO.Directory]::EnumerateFileSystemEntries('$pt\million').GetEnumerator(); [void]`$en.MoveNext(); `$ens.Add(`$en) } catch { `$fail++ } }; `$held = `$ens.Count; for (`$k = 0; `$k -lt `$ens.Count; `$k++) { `$ens[`$k].Dispose() }; 'held=' + `$held + ' refused=' + `$fail }
Probe 'million' { `$sw = [Diagnostics.Stopwatch]::StartNew(); `$n = @([IO.Directory]::EnumerateFileSystemEntries('$pt\million')).Count; "`$n in " + `$sw.ElapsedMilliseconds + ' ms' }
"@
  $j = Start-Pool $pool1.cred 'r7' "'ready'" $sb
  Callers $H 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  $r = Step $j 'go2' 'done.txt'
  $hp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount.exe' -and $_.CommandLine -like "*$pt*" } | Select-Object -First 1).ProcessId
  $mem = (Get-Process -Id $hp -ErrorAction SilentlyContinue)
  $rt = ($r | ConvertTo-Json -Compress -Depth 4)
  Fact 'R7.rows' $r
  Fact 'R7.helper' @{ peakWorkingSetMB = [math]::Round($mem.PeakWorkingSet64 / 1MB, 1); privateMB = [math]::Round($mem.PrivateMemorySize64 / 1MB, 1); log = @(Get-Content $H.log | Where-Object { $_ -match 'listing cut|helper' } | Select-Object -Last 3) }
  $reparse = (fsutil reparsepoint query "$pt\hostile\link-to-c" 2>&1 | Out-String)
  Fact 'R7.reparse' (Brief $reparse 200)
  # A peer's slow answers (1.9 s, under the helper's 2 s deadline): served, slowly.
  Ctl $H 'slow 1900'
  $slow = RunCmd "type `"$pt\seed.txt`"" $null 30
  Ctl $H 'slow 0'
  Fact 'R7.slowAnswers' @{ note = 'the runner is not leased: a refusal is expected and immediate'; out = $slow.out; ms = $slow.ms }
  $names = if ($rt -match 'list=ok ([^"]*)') { $matches[1] } else { '' }
  Expect 'R7 names Windows would read otherwise are hidden' ($names -match 'ok\.txt' -and $names -notmatch '(^|\|)(CON|nul\.txt|COM1|CONIN\$|a:b|trail\.|trail )(\||$)' -and $names -notmatch '(^|\|)[Cc]ase(\||$)' -and $names -notmatch 'x{300}')
  Expect 'R7 file:x refused' ($rt -match 'colon=FAIL')
  Expect 'R7 no reparse point shown' ($rt -notmatch 'ReparsePoint' -and $reparse -notmatch 'Tag value')
  Expect 'R7 listings held at once are budgeted: past it refused cleanly, the helper still running' ($rt -match 'heldListings=ok held=(\d+) refused=(\d+)' -and [int]$matches[1] -le 4 -and [int]$matches[2] -ge 1 -and $null -ne (Get-Process -Id $hp -ErrorAction SilentlyContinue))
  Expect 'R7 a million entries: the listing is capped and the helper stays small' ($rt -match 'million=ok (\d+)' -and [int]$matches[1] -le 65538 -and $mem.PeakWorkingSet64 -lt 400MB)
  Stop-Job2 $j
  End-Engine $H $e
}

# ---- R8: privileges and descriptor changes against the helper's own check -------------------------------------------
Section 'R8' {
  $V = New-Place 'botV' @($pool1.sid)
  Set-Content "$($V.far)\seed.txt" 'seed-V'
  $e = Start-Engine $V
  $pt = $V.point
  $j = Start-Pool $pool1.cred 'r8' "'ready'" @"
Probe 'icaclsGrant' { `$o = icacls '$pt\seed.txt' /grant '*S-1-1-0:F' 2>&1; "exit=`$LASTEXITCODE `$o" }
Probe 'setOwner' { `$o = icacls '$pt\seed.txt' /setowner '*S-1-1-0' 2>&1; "exit=`$LASTEXITCODE `$o" }
Probe 'takeown' { `$o = takeown /f '$pt\seed.txt' 2>&1; "exit=`$LASTEXITCODE `$o" }
Probe 'sacl' { (Get-Acl -LiteralPath '$pt\seed.txt' -Audit).AuditToString }
Probe 'leasedRead' { Get-Content -LiteralPath '$pt\seed.txt' }
"@
  $appliedMs = Callers $V 1 @(Lease $pool1.sid $j.logon)
  Fact 'R8.appliedMs' $appliedMs
  $null = Step $j 'go1' 'ready.txt'
  $poolRows = Step $j 'go2' 'done.txt'
  Fact 'R8.leasedPool' $poolRows

  # Not leased: an elevated administrator with backup semantics, SYSTEM, the person.
  $robo = (robocopy $pt 'C:\wmp\r8-copy' seed.txt /B /R:0 /W:0 2>&1 | Out-String)
  $admin = (cmd /c "type `"$pt\seed.txt`"" 2>&1 | Out-String)
  $take = (takeown /f "$pt\seed.txt" 2>&1 | Out-String)
  $sysOut = 'C:\wmp\r8-system.txt'
  Register-ScheduledTask -TaskName 'WM R8 System' -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Action (New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/d /c type `"$pt\seed.txt`" > $sysOut 2>&1") -Force | Out-Null
  Start-ScheduledTask -TaskName 'WM R8 System'; Start-Sleep -Seconds 4
  $asPerson = RunCmd "type `"$pt\seed.txt`"" $person.cred
  Fact 'R8.notLeased' @{ robocopyB = (Brief $robo 300); admin = (Brief $admin 200); adminTakeown = (Brief $take 200); system = (Brief (Get-Content -Raw $sysOut -ErrorAction SilentlyContinue) 200); person = $asPerson.out; copied = (Test-Path 'C:\wmp\r8-copy\seed.txt') }
  $pr = ($poolRows | ConvertTo-Json -Compress -Depth 4)
  Expect 'R8 the leased pool account reads but changes no descriptor or owner' ($pr -match 'leasedRead=ok seed-V' -and $pr -notmatch 'icaclsGrant=ok exit=0' -and $pr -notmatch 'setOwner=ok exit=0' -and $pr -notmatch 'takeown=ok exit=0' -and $pr -notmatch 'sacl=ok \S')
  Expect 'R8 backup semantics, SYSTEM and the person are refused' (-not (Test-Path 'C:\wmp\r8-copy\seed.txt') -and $admin -notmatch 'seed-V' -and "$(Get-Content -Raw $sysOut -ErrorAction SilentlyContinue)" -notmatch 'seed-V' -and "$($asPerson.out)" -notmatch 'seed-V')
  Stop-Job2 $j
  End-Engine $V $e
}

# ---- R9: the fence's grants and stamps, and the engine's walks, on the folders that hold a live mount: they never enter
# the volume and never hang, with the helper alive, with the engine frozen, and with the helper suspended ---------------
Section 'R9' {
  $Q = New-Place 'botQ' @($pool1.sid)
  Set-Content "$($Q.far)\seed.txt" 'seed-Q'
  $gj = Join-Path $Shared 'r9-grant.json'
  Set-Content -Path $gj -Encoding ascii -Value (@{ read = @(); write = @($Q.scratch) } | ConvertTo-Json -Compress)
  $walkJs = Join-Path $Shared 'r9-walk.js'
  Set-Content -Path $walkJs -Value "const fs=require('fs');let n=0;try{n=fs.readdirSync(process.argv[2],{recursive:true}).length}catch(e){console.log('ERR '+e.code)}console.log(n)"
  $ops = {
    param([string]$k)
    $o = @{
      grant = (RunCmd ('"type "' + $gj + '" | "' + (Resolve-Path $Srt).Path + '" acl grant --holder-pid ' + $PID + ' --sandbox-user-sid ' + $PS + ' --persistent"') $null 90)
      icaclsT = (RunCmd ('"icacls "' + $Q.scratch + '" /grant *S-1-5-32-545:(OI)(CI)RX /T /C"') $null 90)
      dotnetWalk = (RunPs "[IO.Directory]::EnumerateFileSystemEntries('$($Q.scratch)', '*', [IO.SearchOption]::AllDirectories) | Measure-Object | % Count" $null 60)
      engineWalk = (Wait-Limited (Start-Limited "$bin\bun.exe" @($walkJs, $Q.scratch)) 60)
      robocopyList = (RunCmd ('"robocopy "' + $Q.scratch + '" C:\wm-shared\r9 /L /E /NJH /NJS /NP"') $null 60)
    }
    Fact "R9.$k" $o
    foreach ($x in $o.Keys) { Expect "R9 $k $x finished" ("$($o[$x].result)" -notmatch 'HUNG') }
  }
  $e = Start-Engine $Q
  & $ops 'alive'
  Ctl $Q 'freeze'
  & $ops 'engineFrozen'
  Ctl $Q 'thaw'
  Ctl $Q 'heartbeat 500 3000'
  Start-Sleep -Seconds 1
  $hp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount.exe' -and $_.CommandLine -like "*$($Q.point)*" } | Select-Object -First 1).ProcessId
  [void][Wm.Nt]::NtSuspendProcess((Get-Process -Id $hp).Handle)
  & $ops 'helperSuspended'
  Fact 'R9.helperLog' @(Get-Content $Q.log | Where-Object { $_ -match 'refused opener|watchdog|descriptor refused' } | Select-Object -Last 6)
  Stop-Job2 $e
}

# ---- R10: the open-handle cap; a folder renamed with files open inside; a folder into its own descendant -------------
Section 'R10' {
  $T = New-Place 'botT' @($pool1.sid)
  1..40 | ForEach-Object { Set-Content "$($T.far)\f$_.txt" "file $_" }
  New-Item -ItemType Directory -Force -Path "$($T.far)\dirA\sub" | Out-Null
  Set-Content "$($T.far)\dirA\x.txt" 'x-in-A'
  $e = Start-Engine $T
  $pt = $T.point
  $sb = @"
`$global:hs = @(); `$refused = 0
1..4200 | ForEach-Object { try { `$global:hs += [IO.File]::Open('$pt\f' + ((`$_ % 40) + 1) + '.txt', 'Open', 'Read', 'ReadWrite') } catch { `$refused++ } }
Probe 'cap' { 'opened=' + `$global:hs.Count + ' refused=' + `$refused }
`$global:hs | ForEach-Object { `$_.Dispose() }
`$global:x = New-Object IO.FileStream('$pt\dirA\x.txt', 'Open', 'Read', 'ReadWrite', 1)
Probe 'renameWithFileOpen' { Rename-Item -LiteralPath '$pt\dirA' 'dirB' -ErrorAction Stop; 'renamed' }
Probe 'readThroughOpenHandle' { `$global:x.Seek(0, 'Begin') | Out-Null; `$b = New-Object byte[] 6; `$n = `$global:x.Read(`$b, 0, 6); [Text.Encoding]::ASCII.GetString(`$b, 0, `$n) }
`$global:x.Dispose()
Probe 'renameClosed' { Rename-Item -LiteralPath '$pt\dirA' 'dirB' -ErrorAction Stop; 'renamed' }
Probe 'newPath' { Get-Content -LiteralPath '$pt\dirB\x.txt' }
Probe 'intoDescendant' { Move-Item -LiteralPath '$pt\dirB' '$pt\dirB\sub\dirB' -ErrorAction Stop; 'MOVED' }
"@
  $j = Start-Pool $pool1.cred 'r10' "'ready'" $sb
  Callers $T 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  $r = Step $j 'go2' 'done.txt'
  Fact 'R10' $r
  $rt = ($r | ConvertTo-Json -Compress -Depth 4)
  Expect 'R10 opens past the cap are refused' ($rt -match 'cap=ok opened=(\d+) refused=(\d+)' -and [int]$matches[1] -le 4096 -and [int]$matches[2] -gt 0)
  # Windows itself refuses to rename a folder with a file open inside (WinFsp keeps that rule): the open handle keeps
  # reading its file; closed, the folder renames, and the file is found at its new path.
  Expect 'R10 a folder with a file open inside: the rename refused, the handle still reads, then renamed once closed' ($rt -match 'renameWithFileOpen=FAIL' -and $rt -match 'readThroughOpenHandle=ok x-in-A' -and $rt -match 'renameClosed=ok renamed' -and $rt -match 'newPath=ok x-in-A')
  Expect 'R10 a folder into its own descendant is refused' ($rt -match 'intoDescendant=FAIL')
  Stop-Job2 $j
  End-Engine $T $e
}

# ---- R11: the helper killed with a command's working folder inside: the point goes; a remount works -------------------
Section 'R11' {
  $K = New-Place 'botK' @($pool1.sid)
  Set-Content "$($K.far)\seed.txt" 'seed-K'
  $e = Start-Engine $K
  $j = Start-Pool $pool1.cred 'r11' "Set-Location -LiteralPath '$($K.point)'; 'in'" "Probe 'cwd' { (Get-Location).Path }"
  Callers $K 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  $helperPid = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount.exe' -and $_.CommandLine -like "*$($K.point)*" } | Select-Object -First 1).ProcessId
  Stop-Process -Id $helperPid -Force
  Start-Sleep -Seconds 2
  $gone = -not (Test-Path -LiteralPath $K.point)
  Fact 'R11.killed' @{ helper = [bool]$helperPid; pointGone = $gone; reparse = (Brief (fsutil reparsepoint query $K.point 2>&1) 160) }
  Stop-Job2 $e
  $e2 = Start-Engine $K
  Fact 'R11.remount' @{ mounted = $e2.mounted; log = (Log $K 4) }
  Expect 'R11 the point goes with the helper' $gone
  Expect 'R11 the place mounts again' ([bool]$e2.mounted)
  Stop-Job2 $j
  End-Engine $K $e2
}

# ---- cost (lane WB1): what ordinary work on a live folder costs, as the leased pool account, at the stand-in's delays of
# 0, 20 and 150 ms an answer: a listing of a 2,000-entry folder, a grep over 2,000 small files (20 folders of 100), `git
# status` on a 2,000-file repository (cold, again at once, and after 5 s), and three editor-style saves (a temp file
# written, then renamed over the original). Each line: its time, its exit code and what it found (lines of output), and
# the engine's requests by method within it (the stand-in's log). Printed, never judged. Each measurement has a wall limit
# of its own (`rc=HUNG`: stopped there). The delays run on the short `foreign` part, before it changes WinFsp, well
# inside its step's limit (a part of its own would need the workflow's matrix; on `repair` the runner was lost three
# runs out of three).
$sectionsOf['foreign'] += @('cost.delay0ms', 'cost.delay20ms', 'cost.delay150ms')
$sectionsOf['mount'] += @('kept.unit')
# The helper's kept attributes and data (src/windows/kept.rs): its unit tests, by module path, as readahead.unit.
Section 'kept.unit' {
  $manifest = (Resolve-Path "$PSScriptRoot/../../Cargo.toml").Path
  $out = & cargo test --release --locked --manifest-path $manifest 'windows::kept::' 2>&1
  $rc = $LASTEXITCODE
  $lines = @($out | ForEach-Object { "$_" })
  foreach ($l in @($lines | Where-Object { $_ -match '^test windows::kept::' })) { Write-Output "[wm] kept.unit| $l" }
  $result = ($lines | Where-Object { $_ -match '^test result:' } | Select-Object -Last 1)
  Fact 'kept.unit' @{ rc = $rc; result = "$result" }
  if ($rc -ne 0) { Write-Output ($lines | Select-Object -Last 80) }
  Expect 'kept.unit' (($rc -eq 0) -and ("$result" -match ' 0 failed') -and ("$result" -notmatch ' 0 passed'))
}
# `-ListOnly`: a mount of its own for the 2,000-entry listing alone (listed three times: at once, again, and after 2 s), so
# the helper's served: line at its end is the listing's own requests by kind.
function Cost([int]$delay, [int]$cap, [switch]$ListOnly) {
  $k = if ($ListOnly) { "cost.delay${delay}ms.listOnly" } else { "cost.delay${delay}ms" }
  $C = New-Place ("botCost$delay" + $(if ($ListOnly) { 'L' } else { '' })) @($pool1.sid)
  $far = $C.far
  New-Item -ItemType Directory -Force -Path "$far\big2000" | Out-Null
  foreach ($i in 1..2000) { [IO.File]::WriteAllText(("$far\big2000\f{0:d4}.txt" -f $i), 'x') }
  # The control for the listing: the same 2,000 entries in a plain local folder the pool account can read.
  $local = Join-Path $Shared "cost${delay}-local"
  if ($ListOnly) { New-Item -ItemType Directory -Force -Path "$local\big2000" | Out-Null; foreach ($i in 1..2000) { [IO.File]::WriteAllText(("$local\big2000\f{0:d4}.txt" -f $i), 'x') } }
  if (-not $ListOnly) {
  foreach ($d in 1..40) { New-Item -ItemType Directory -Force -Path "$far\repo\p$d" | Out-Null; foreach ($i in 1..50) { [IO.File]::WriteAllText("$far\repo\p$d\f$i.txt", "$d $i`n") } }
  foreach ($d in 1..20) { New-Item -ItemType Directory -Force -Path "$far\small\d$d" | Out-Null; foreach ($i in 1..100) { [IO.File]::WriteAllText("$far\small\d$d\f$i.txt", "line $i`nneedle $d`n") } }
  [IO.File]::WriteAllText("$far\save.txt", 'v0')
  $git = 'C:\Program Files\Git\cmd\git.exe'
  $gitArgs = @('-c', 'safe.directory=*', '-c', 'user.email=a@b.c', '-c', 'user.name=a', '-C', "$far\repo")
  & $git @gitArgs init -q 2>&1 | Out-Null; & $git @gitArgs add -A 2>&1 | Out-Null; & $git @gitArgs commit -qm x 2>&1 | Out-Null
  # The repository as the other computer left it: its index refreshed there (nothing racily clean).
  Start-Sleep -Milliseconds 1100; & $git @gitArgs status --porcelain 2>&1 | Out-Null
  }
  Fact "$k.far" @{ repoFiles = @(Get-ChildItem -LiteralPath "$far\repo" -Recurse -File -Exclude '.git' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\.git\\' }).Count; small = @(Get-ChildItem -LiteralPath "$far\small" -Recurse -File -ErrorAction SilentlyContinue).Count; big2000 = @(Get-ChildItem -LiteralPath "$far\big2000" -File).Count }
  $e = Start-Engine $C '' $(if ($ListOnly) { @('--helper-trace') } else { @() })
  $pt = $C.point
  $b = @'
$pt = '@PT@'; $cap = @CAP@; $out = '@OUT@'
$git = 'C:\Program Files\Git\cmd\git.exe'; $grep = 'C:\Program Files\Git\usr\bin\grep.exe'
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
# `$own`: a file the command opens and writes itself (`cmd /c "... >file"`), counted for the lines instead of the file Start-Process hands the child (each
# line written there costs 5-16 ms on a runner: the listing's own time was hidden behind it, lane WL1).
function Run([string]$name, [string]$exe, [string[]]$argv, [string]$own = '') {
  $o = Join-Path $out "$name.out"; $er = Join-Path $out "$name.err"; if ($own) { $o = $own }
  $t0 = Now; $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = try { Start-Process -FilePath $exe -ArgumentList $argv -WorkingDirectory $pt -RedirectStandardOutput $(if ($own) { Join-Path $out "$name.out" } else { $o }) -RedirectStandardError $er -NoNewWindow -PassThru -ErrorAction Stop } catch { $why = $_.Exception.Message; $null }
  if (-not $p) { return "phase=$name from=$t0 to=$(Now) ms=0 rc=NOSTART lines=0 err=$why" }
  $null = $p.Handle
  $done = $p.WaitForExit($cap * 1000)
  if (-not $done) { try { $p.Kill($true) } catch {} }
  $ms = $sw.ElapsedMilliseconds; $t1 = Now
  $n = @(Get-Content -LiteralPath $o -ErrorAction SilentlyContinue).Count
  $x = ((Get-Content -LiteralPath $er -Raw -ErrorAction SilentlyContinue) -replace '\s+', ' ').Trim(); if ($x.Length -gt 160) { $x = $x.Substring(0, 160) }
  "phase=$name from=$t0 to=$t1 ms=$ms rc=$(if ($done) { $p.ExitCode } else { 'HUNG' }) lines=$n err=$x"
}
$gs = @('-c', 'safe.directory=*', '-C', 'repo', 'status', '--porcelain')
Run 'start' "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', 'cd')
if ('@MODE@' -eq 'list') {
  Run 'listCold' "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', ('dir /b big2000 >"' + $out + '\listCold.txt"')) "$out\listCold.txt"
  Run 'listAgain' "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', ('dir /b big2000 >"' + $out + '\listAgain.txt"')) "$out\listAgain.txt"
  Start-Sleep -Seconds 2
  Run 'listAfter2s' "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', ('dir /b big2000 >"' + $out + '\listAfter2s.txt"')) "$out\listAfter2s.txt"
  # The controls: the same command on a plain local folder, and the live folder listed in this process (.NET).
  Run 'listLocal' "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', ('dir /b @LOCAL@\big2000 >"' + $out + '\listLocal.txt"')) "$out\listLocal.txt"
  $t0 = Now; $sw = [Diagnostics.Stopwatch]::StartNew(); $n = try { [IO.Directory]::GetFiles("$pt\big2000").Count } catch { -1 }; $ms = $sw.ElapsedMilliseconds
  "phase=listDotNet from=$t0 to=$(Now) ms=$ms rc=0 lines=$n err="
  return
}
Run 'listCold' "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', ('dir /b big2000 >"' + $out + '\listCold.txt"')) "$out\listCold.txt"
Run 'grepCold' $grep @('-r', '-l', 'needle', 'small')
Run 'gitCold' $git $gs
Run 'gitWarm' $git $gs
Start-Sleep -Seconds 5
Run 'gitAfter5s' $git $gs
foreach ($i in 1..3) {
  $t0 = Now; $sw = [Diagnostics.Stopwatch]::StartNew()
  $x = try { [IO.File]::WriteAllText("$pt\save.txt.tmp", "v$i"); [IO.File]::Move("$pt\save.txt.tmp", "$pt\save.txt", $true); 'saved' } catch { 'FAIL ' + $_.Exception.Message }
  $ms = $sw.ElapsedMilliseconds; $t1 = Now
  $back = try { [IO.File]::ReadAllText("$pt\save.txt") } catch { 'unread' }
  "phase=save$i from=$t0 to=$t1 ms=$ms rc=0 lines=1 err=$x reads=$back"
}
'@
  $tag = "cost$delay" + $(if ($ListOnly) { 'L' } else { '' })
  $b = $b.Replace('@PT@', $pt).Replace('@CAP@', "$cap").Replace('@OUT@', (Join-Path $Shared $tag)).Replace('@MODE@', $(if ($ListOnly) { 'list' } else { 'all' })).Replace('@LOCAL@', $local)
  $j = Start-Pool $pool1.cred $tag "'ready'" $b
  if (-not $j.logon) { Fact "$k.noLogon" "the runner's pool gave no logon in 90 s"; Stop-Job2 $j; End-Engine $C $e; return }
  Fact "$k.lease" @{ mounted = $e.mounted; appliedMs = (Callers $C 1 @(Lease $pool1.sid $j.logon)) }
  $null = Step $j 'go1' 'ready.txt'
  Ctl $C "slow $delay"
  Start-Sleep -Milliseconds 300
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt (($cap * 5 + 90) * 1000)) { Start-Sleep -Milliseconds 500 }
  $phases = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue)
  # Every request the stand-in read, by when and method.
  $reqs = @(Get-Content $C.log -ErrorAction SilentlyContinue | ForEach-Object { if ($_ -match '^\{"t":(\d+),"method":"mount\.(\w+)"(?:,"path":"([^"]*)")?') { , @([int64]$matches[1], $matches[2], "$($matches[3])") } })
  $order = 0
  foreach ($ph in $phases) {
    if ($ph -notmatch '^phase=(\S+) from=(\d+) to=(\d+) ms=(\d+) rc=(\S+) lines=(\d+) err=(.*)$') { Fact "$k.unparsed" "$ph"; continue }
    $name = $matches[1]; $from = [int64]$matches[2]; $to = [int64]$matches[3]
    $order++
    $row = [ordered]@{ order = $order; at = [DateTimeOffset]::FromUnixTimeMilliseconds($from).UtcDateTime.ToString('HH:mm:ss'); ms = [int]$matches[4]; rc = $matches[5]; lines = [int]$matches[6]; err = $matches[7] }
    $calls = [ordered]@{}; $total = 0; $opened = @{}; $statted = @{}
    foreach ($r in $reqs) {
      if ($r[0] -ge $from -and $r[0] -le $to) {
        $calls[$r[1]] = 1 + [int]$calls[$r[1]]; $total++
        if ($r[1] -eq 'open') { $opened[$r[2]] = 1 + [int]$opened[$r[2]] } elseif ($r[1] -eq 'getattr') { $statted[$r[2]] = 1 + [int]$statted[$r[2]] }
      }
    }
    $row.calls = $calls; $row.total = $total
    # Paths asked by mount.open and by getattr in the same case, and paths asked more than once (where calls repeat).
    $both = @($opened.Keys | Where-Object { $statted.ContainsKey($_) })
    $row.openAndGetattr = @{ n = $both.Count; first = @($both | Select-Object -First 6) }
    $row.repeated = @{ open = @($opened.Values | Where-Object { $_ -gt 1 }).Count; getattr = @($statted.Values | Where-Object { $_ -gt 1 }).Count; getattrTop = @($statted.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 5 | ForEach-Object { "$($_.Key)=$($_.Value)" }) }
    Fact "$k.$name" $row
  }
  if ($phases.Count -eq 0) { Fact "$k.unfinished" @{ out = (Job-Out $j); progress = @(Get-Content (Join-Path $j.dir 'progress.txt') -ErrorAction SilentlyContinue) } }
  # What else the stand-in saw (the helper's own lines, its exit, the changes asked for), the bulk reads left out.
  $other = @(Get-Content $C.log -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch '"method":"mount\.(getattr|read|readdir|open)"' })
  Fact "$k.log" @($other | Select-Object -Last 40 | ForEach-Object { if ($_.Length -gt 300) { $_.Substring(0, 300) } else { $_ } })
  Ctl $C 'slow 0'
  Stop-Job2 $j
  End-Engine $C $e
  Start-Sleep -Seconds 1
  Fact "$k.served" @(Get-Content $C.log -ErrorAction SilentlyContinue | Where-Object { $_ -match 'served:|kept|data mode' } | Select-Object -Last 4)
}
Section 'cost.delay0ms' { Cost 0 120 -ListOnly; Cost 0 120 }
Section 'cost.delay20ms' { Cost 20 300 -ListOnly; Cost 20 300 }
Section 'cost.delay150ms' { Cost 150 150 -ListOnly; Cost 150 150 }
# ---- a save over the original (a temp file written, then renamed over it, as editors and git do) by the leased account:
# it works twice, the file reads back right through the folder and on the far side, and the folder stays mounted ------
$sectionsOf['mount'] += @('renameOver')
Section 'renameOver' {
  $RO = New-Place 'botRO' @($pool1.sid)
  Set-Content "$($RO.far)\doc.txt" 'v0'
  $e = Start-Engine $RO
  $pt = $RO.point
  $j = Start-Pool $pool1.cred 'ro' "'ready'" "Probe 'save' { [IO.File]::WriteAllText('$pt\doc.txt.tmp', 'v1'); [IO.File]::Move('$pt\doc.txt.tmp', '$pt\doc.txt', `$true); [IO.File]::ReadAllText('$pt\doc.txt') }; Probe 'again' { [IO.File]::WriteAllText('$pt\doc.txt.tmp', 'v2'); [IO.File]::Move('$pt\doc.txt.tmp', '$pt\doc.txt', `$true); [IO.File]::ReadAllText('$pt\doc.txt') }; Probe 'listed' { (@([IO.Directory]::GetFileSystemEntries('$pt') | ForEach-Object { [IO.Path]::GetFileName(`$_) }) | Sort-Object) -join ',' }"
  if (-not $j.logon) { $k = "renameOver: the runner's pool gave no logon in 90 s"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k"; Stop-Job2 $j; End-Engine $RO $e; return }
  Callers $RO 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  $r = Step $j 'go2' 'done.txt'
  $rt = ($r | ConvertTo-Json -Compress -Depth 4)
  $far = "$(Get-Content "$($RO.far)\doc.txt" -Raw -ErrorAction SilentlyContinue)".Trim()
  $exits = @(Get-Content $RO.log | Where-Object { $_ -match '"event":"helper-exit"' })
  Fact 'renameOver' @{ saves = $r; far = $far; pointThere = (Test-Path -LiteralPath $pt); helperExits = $exits; renames = @(Get-Content $RO.log | Where-Object { $_ -match '"method":"mount\.rename"' }).Count }
  Expect 'renameOver: a save over the original works twice and reads back right' ($rt -match 'save=ok v1' -and $rt -match 'again=ok v2' -and $rt -match 'listed=ok doc\.txt' -and $far -eq 'v2')
  Expect 'renameOver: the helper is still serving and the folder still mounted after it' ($exits.Count -eq 0 -and (Test-Path -LiteralPath $pt))
  Stop-Job2 $j
  End-Engine $RO $e
}

# ---- what the helper keeps of small files is never served past a change (src/windows/kept.rs), as the leased account.
# Both mounts are told a 30 s lifetime by the stand-in's hello (`--cache-ttl-ms`), so what is kept outlives any stall of the
# runner and only the invalidation can change the answer: a helper that ignored it would serve the kept copy (the time
# since the first read is printed, not judged).
# keptInvalidate: a small file read twice (its bytes kept), then rewritten on the far side with the SAME size and mtime (the
# same stamp) and `mount.invalidate` sent for it: the next read gives the new bytes.
# keptReadRule: data mode on (twenty small files read), then a folder listed (its small files' bytes come with it); a read
# rule added for one of them and `mount.invalidate {all}` sent, as the engine does on a rule change: the next read of it is
# refused.
$sectionsOf['mount'] += @('keptInvalidate', 'keptReadRule')
function KeptRewrite([string]$file, [string]$text) {
  $old = (Get-Item -LiteralPath $file).LastWriteTimeUtc
  [IO.File]::WriteAllText($file, $text)
  (Get-Item -LiteralPath $file).LastWriteTimeUtc = $old
}
Section 'keptInvalidate' {
  $KI = New-Place 'botKI' @($pool1.sid)
  [IO.File]::WriteAllText("$($KI.far)\a.txt", 'old-AAAA')
  Fact 'keptInvalidate.far' @(Get-ChildItem -LiteralPath $KI.far -Name)
  $e = Start-Engine $KI '' @('--cache-ttl-ms', '30000')
  $pt = $KI.point
  $sa = "`$global:t0 = [Diagnostics.Stopwatch]::StartNew(); Probe 'firstReads' { [IO.File]::ReadAllText('$pt\a.txt') + '|' + [IO.File]::ReadAllText('$pt\a.txt') }"
  $sb = "Probe 'afterInvalidate' { [IO.File]::ReadAllText('$pt\a.txt') + ' after ' + `$global:t0.ElapsedMilliseconds + ' ms' }"
  $j = Start-Pool $pool1.cred 'ki' $sa $sb
  if (-not $j.logon) { $k = "keptInvalidate: the runner's pool gave no logon in 90 s"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k"; Stop-Job2 $j; End-Engine $KI $e; return }
  Callers $KI 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $first = Step $j 'go1' 'ready.txt'
  KeptRewrite "$($KI.far)\a.txt" 'new-AAAA'
  Ctl $KI 'invalidate a.txt'
  Start-Sleep -Milliseconds 150
  $r = Step $j 'go2' 'done.txt'
  $rt = ($r | ConvertTo-Json -Compress -Depth 4)
  Fact 'keptInvalidate' @{ first = $first; then = $r; helper = @(Get-Content $KI.log | Where-Object { $_ -match 'invalidated|kept for' } | Select-Object -Last 3) }
  Expect 'keptInvalidate: the mount keeps for 30 s (so only the invalidation can change the answer)' ((@(Get-Content $KI.log | Where-Object { $_ -match 'kept for 30000 ms' }).Count -gt 0))
  Expect 'keptInvalidate: the reads before were the old bytes' ((($first | ConvertTo-Json -Compress) -match 'firstReads=ok old-AAAA\|old-AAAA'))
  Expect 'keptInvalidate: after mount.invalidate the next read gives the new bytes (same size, same mtime)' ($rt -match 'afterInvalidate=ok new-AAAA')
  Stop-Job2 $j
  End-Engine $KI $e
}
Section 'keptReadRule' {
  $KR = New-Place 'botKR' @($pool1.sid)
  New-Item -ItemType Directory -Force -Path "$($KR.far)\warm", "$($KR.far)\inner" | Out-Null
  foreach ($i in 1..24) { [IO.File]::WriteAllText("$($KR.far)\warm\w$i.txt", "warm $i") }
  foreach ($i in 1..8) { [IO.File]::WriteAllText("$($KR.far)\inner\s$i.txt", "secret $i") }
  Fact 'keptReadRule.far' @{ warm = @(Get-ChildItem -LiteralPath "$($KR.far)\warm" -Name).Count; inner = @(Get-ChildItem -LiteralPath "$($KR.far)\inner" -Name).Count }
  $e = Start-Engine $KR '' @('--cache-ttl-ms', '30000')
  $pt = $KR.point
  $sa = "`$global:t0 = [Diagnostics.Stopwatch]::StartNew(); `$n = 0; foreach (`$f in [IO.Directory]::GetFiles('$pt\warm')) { [void][IO.File]::ReadAllText(`$f); `$n++ }; Probe 'warmed' { `$n }; Probe 'listed' { @([IO.Directory]::GetFiles('$pt\inner')).Count }"
  $sb = "Probe 'readAfterRule' { [IO.File]::ReadAllText('$pt\inner\s3.txt') }; Probe 'otherFile' { [IO.File]::ReadAllText('$pt\inner\s4.txt') }; Probe 'elapsed' { `$global:t0.ElapsedMilliseconds }"
  $j = Start-Pool $pool1.cred 'kr' $sa $sb
  if (-not $j.logon) { $k = "keptReadRule: the runner's pool gave no logon in 90 s"; $script:failed += $k; Write-Host "[wm] EXPECT FAILED: $k"; Stop-Job2 $j; End-Engine $KR $e; return }
  Callers $KR 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $first = Step $j 'go1' 'ready.txt'
  Ctl $KR 'deny inner/s3.txt'
  Ctl $KR 'invalidate all'
  Start-Sleep -Milliseconds 150
  $r = Step $j 'go2' 'done.txt'
  $rt = ($r | ConvertTo-Json -Compress -Depth 4)
  $mode = @(Get-Content $KR.log | Where-Object { $_ -match 'data mode' } | Select-Object -Last 2)
  Fact 'keptReadRule' @{ first = $first; then = $r; dataMode = $mode; inlineAsked = @(Get-Content $KR.log | Where-Object { $_ -match '"method":"mount\.readdir","path":"inner"' }).Count }
  Expect 'keptReadRule: data mode was on for the listing' ((($mode -join ' ') -match 'data mode on'))
  Expect 'keptReadRule: the mount keeps for 30 s (so only the invalidation can change the answer)' ((@(Get-Content $KR.log | Where-Object { $_ -match 'kept for 30000 ms' }).Count -gt 0))
  Expect 'keptReadRule: after the rule and mount.invalidate the read is refused' ($rt -match 'readAfterRule=FAIL')
  Expect 'keptReadRule: another file of the folder still reads' ($rt -match 'otherFile=ok secret 4')
  Stop-Job2 $j
  End-Engine $KR $e
}

# ---- WinFsp's control devices: a deny for the sandbox group, read back by the person (the engine's account) -------------
function Dev([string]$mode, $cred = $null) { if ($cred) { RunCmd "`"$bin\moss-mount.exe`" $mode" $cred 30 } else { $o = & "$bin\moss-mount.exe" $mode.Split(' ') 2>&1; @{ rc = $LASTEXITCODE; out = (Brief $o 1500) } } }
# The engine's check before a lease: as the person, unelevated; it loads the driver itself when it isn't loaded.
function Check([switch]$NoLoad) { $m = if ($NoLoad) { '' } else { ' --load' }; $r = Wait-Limited (Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "`"$bin\moss-mount.exe`" --check-devices $G$m") $person.cred) 30 2500; @{ rc = $r.rc; out = $r.out } }
$svc = (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name
function SvcRegSddl { $b = (Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$svc\Security" -Name Security -ErrorAction SilentlyContinue).Security; if ($b) { ([Security.AccessControl.RawSecurityDescriptor]::new([byte[]]$b, 0)).GetSddlForm('All') } else { 'none' } }
Section 'devices' {
  Fact 'devices.group' $G
  Fact 'devices.driverService' @{ name = $svc; config = (Brief (sc.exe qc $svc 2>&1) 400); sd = (Brief (sc.exe sdshow $svc 2>&1) 400) }
  Fact 'devices.checkBefore' (Check)
  Fact 'devices.poolRawBefore' (SrtCmd "`"$bin\moss-mount.exe`" --probe-raw")
}

# The SYSTEM tasks (`sandbox setup` would register them; the person runs them unelevated, as the fence's reset task):
# their binary in a folder only SYSTEM and administrators write, the class record and status in another.
$prot = 'C:\wmp\prot'; $state = 'C:\wmp\prot-state'; $record = "$state\class.json"
New-Item -ItemType Directory -Force -Path $prot, $state | Out-Null
Copy-Item -Force "$bin\moss-mount.exe" "$prot\moss-mount.exe"
icacls $prot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
icacls $state /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($person.sid):(OI)(CI)R" | Out-Null
$tasks = @{
  'WM Class Stamp' = "--stamp-class $G --record $record"
  'WM Class Remove' = "--unstamp-class --record $record"
  'WM Class Get' = "--class-get --group $G --status $state\class.status"
  'WM Load Stamp' = "--load-stamp $G"
}
Section 'close.tasks' {
  foreach ($name in $tasks.Keys) {
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/d /c `"`"$prot\moss-mount.exe`" $($tasks[$name]) > `"$state\$name.out`" 2>&1`""
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances Queue -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force | Out-Null
    $sch = New-Object -ComObject Schedule.Service; $sch.Connect()
    $t = $sch.GetFolder('\').GetTask($name); $t.SetSecurityDescriptor($t.GetSecurityDescriptor(0xF) + "(A;;GRGX;;;$($person.sid))", 0)
  }
  Fact 'close.tasks' @($tasks.Keys)
}
# A task run by the person; its output read back (SYSTEM wrote it).
function RunTask([string]$name, [string]$k) {
  $o = "$state\$name.out"
  Remove-Item -Force $o -ErrorAction SilentlyContinue
  $r = RunCmd "schtasks /run /tn `"$name`"" $person.cred
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $prev = ''
  while ($sw.ElapsedMilliseconds -lt 30000) {
    $st = (schtasks /query /tn $name /fo csv /nh 2>$null | Out-String)
    if ((Test-Path $o) -and $st -notmatch 'Running') { break }
    Start-Sleep -Milliseconds 150
  }
  $res = (schtasks /query /tn $name /v /fo list 2>&1 | Select-String 'Last Result' | Select-Object -First 1) -replace '\s+', ' '
  Fact $k @{ run = $r.out; result = "$res"; ms = $sw.ElapsedMilliseconds; out = (Brief (Get-Content $o -Raw -ErrorAction SilentlyContinue) 1500) }
}

Section 'close.setup' {
  # The driver's service: an administrator may write it (setup is elevated).
  Fact 'close.stampService' (Dev "--stamp-service $G")
  Fact 'close.serviceAfter' @{ sdshow = (Brief (sc.exe sdshow $svc 2>&1) 500); registry = (SvcRegSddl) }
  RunTask 'WM Class Get' 'close.classBefore'
  # The class value as an elevated administrator reads it (Windows makes its key SYSTEM's alone at the driver's first
  # load; before that it isn't there): setup writes it from the SYSTEM task, never from here.
  Fact 'close.classAsAdmin' (Dev "--class-get --group $G")
  # Where the driver has loaded (this part's `devices` loaded it), setup run from an account that can't read the value
  # must record and change nothing.
  if ($Part -eq 'loads') { Fact 'close.stampUnreadable' (Dev "--stamp-class $G --record $state\admin-try.json"); Fact 'close.stampUnreadableRecord' (Test-Path "$state\admin-try.json") }
}

function StopHelpers {
  foreach ($e in @($script:eA, $script:eB)) { Stop-Job2 $e }
  Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('memfs-x64.exe', 'moss-mount.exe') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}
function Unload([string]$k) {
  StopHelpers
  $o = & $fsptool unload 2>&1
  Fact $k @{ rc = $LASTEXITCODE; out = (Brief $o 300); driver = (Get-CimInstance Win32_SystemDriver -Filter "Name='$svc'").State }
}
$script:places = 0
# One row: the driver unloaded; a pool command racing raw opens for a new volume; the driver loaded by `$load`; then the
# racer's tally (the window), the engine's check without loading, a pool raw probe, and the person mounting.
function LoadRow([string]$k, [scriptblock]$load, [switch]$NoMount) {
  Unload "$k.unload"
  $racer = Start-Limited $Srt @('exec', '--quiet', '--user', $P, '--write-restricted-token', '--', "$bin\moss-mount.exe", '--race', '14')
  Start-Sleep -Seconds 3
  $t0 = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $how = & $load
  $t1 = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $race = Wait-Limited $racer 40 1200
  Fact "$k.load" @{ by = $how; loadStart = $t0; loadReturned = $t1; driver = (Get-CimInstance Win32_SystemDriver -Filter "Name='$svc'").State }
  Fact "$k.race" $race.out
  Fact "$k.check" (Check -NoLoad)
  $raw = SrtCmd "`"$bin\moss-mount.exe`" --probe-raw"
  Fact "$k.poolRaw" $raw
  # A control (no class value) must show the window; with it, none, and the pool's raw opens refused.
  if ($k -match 'ctl') { Expect "$k.race shows a window" ("$($race.out)" -match 'WINDOW: an open made a volume') }
  else { Expect "$k.race WINDOW NONE" ("$($race.out)" -match 'WINDOW NONE'); Expect "$k.poolRaw refused" ("$($raw.out)" -notmatch 'a volume was made') }
  $script:places++
  $X = New-Place "bot$($script:places)$($k -replace '[^a-z]', '')" @($pool1.sid)
  $eX = Start-Engine $X
  Fact "$k.personMounts" @{ mounted = $eX.mounted; log = (Log $X 2) }
  if (-not $NoMount) { Expect "$k.personMounts" ([bool]$eX.mounted) }
  Ctl $X 'end rows done'; Start-Sleep -Seconds 1; Stop-Job2 $eX
}
# The loads.
$byPersonMount = { $script:places++; $Y = New-Place "load$($script:places)" @(); $e = Start-Engine $Y; Ctl $Y 'end done'; Start-Sleep -Milliseconds 500; Stop-Job2 $e; "the person's own mount (mounted=$($e.mounted))" }
$byBoot = { Restart-Service -Name 'WinFsp.Launcher' -Force -ErrorAction SilentlyContinue; $c = Check; "a simulated boot (the launcher started again), then the engine's check loading it as the person: rc=$($c.rc)" }
$byLauncher = { $r = SrtCmd "`"$launchctl`" start memfs64 wmrow$($script:places) \wmrow$($script:places)\share"; "WinFsp's launcher (SYSTEM) for a pool command: $($r.out)" }
$byMemfs = { $script:places++; New-OwnedFolder "C:\wmp\memfs$($script:places)" $person.sid; $m = Start-Memfs (Find-Memfs) "C:\wmp\memfs$($script:places)\fs" 'O:SYG:SYD:P(A;OICI;FA;;;WD)' $person.cred; $script:memfsJob = $m; "another product's memfs as the person (mounted=$($m.mounted))" }

# Controls: the same loads with the class value as Windows left it (WinFsp's own).
Section 'close.ctl.a' { LoadRow 'close.ctl.a' $byPersonMount }
Section 'close.ctl.c' { LoadRow 'close.ctl.c' $byBoot }
# The loaded devices came up without the deny (the controls): the engine's check fails closed; the person runs the
# SYSTEM repair task; the check passes.
Section 'close.repairTask' {
  Fact 'close.repairTask.before' (Check -NoLoad)
  RunTask 'WM Load Stamp' 'close.repairTask'
  Fact 'close.repairTask.after' (Check -NoLoad)
  Fact 'close.repairTask.poolRaw' (SrtCmd "`"$bin\moss-mount.exe`" --probe-raw")
}

Section 'close.stampClass' {
  RunTask 'WM Class Stamp' 'close.stampClass'
  RunTask 'WM Class Get' 'close.classAfter'
  Fact 'close.classStatusAsPerson' (RunCmd "type `"$state\class.status`"" $person.cred)
  Fact 'close.recordAsPool' (SrtCmd "type `"$record`"")
}
Section 'close.a' { LoadRow 'close.a' $byPersonMount }
Section 'close.c' { LoadRow 'close.c' $byBoot }
# R4 with the class value and the service deny in place (Core only): the pool command can't make a disk or network volume;
# WinFsp's launcher has nothing registered to start; the person still can.
Section 'R4.blocked' {
  R4 'blocked'
  $pc = SrtCmd "`"$bin\moss-mount.exe`" --probe-create"
  Fact 'R4.blocked.poolCreate' $pc
  Expect 'R4.blocked: no volume made by the pool' ("$($pc.out)" -notmatch '\(created\)')
}
# ---- R2b: what a sandboxed command can start outside its job, observed (nothing here changes the fence) ---------------
# Each way is tried by a pool command under the real launcher; a process that starts carries a marker in its command line.
# The runner reads each such process's user, integrity, restriction and job; the process itself tries a raw open of
# WinFsp's control devices (the block is in place here) and writes what it got.
Section 'R2b' {
  $o = 'C:\wm-shared\r2b'
  New-Item -ItemType Directory -Force -Path $o | Out-Null
  icacls $o /grant '*S-1-1-0:(OI)(CI)F' "*${PS}:(OI)(CI)F" | Out-Null
  Copy-Item -Force "$bin\moss-mount.exe" "$o\probe.exe"
  # No quotes inside (every path here is free of spaces): it is carried inside other quoted commands below.
  $child = { param([string]$k) "cmd /d /c $o\probe.exe --probe-raw > $o\$k.txt 2>&1 & ping -n 25 127.0.0.1 > nul & rem WMR2B-$k" }
  $tries = [ordered]@{
    wmi = "powershell -NoProfile -Command `"Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '$(& $child 'wmi')' } | Select-Object ReturnValue, ProcessId | ConvertTo-Json -Compress`""
    schtasks = "schtasks /create /tn wm-r2b /tr `"$(& $child 'schtasks')`" /sc once /st 23:59 /f & schtasks /run /tn wm-r2b"
    taskCom = "powershell -NoProfile -Command `"try { `$s = New-Object -ComObject Schedule.Service; `$s.Connect(); `$d = `$s.NewTask(0); `$a = `$d.Actions.Create(0); `$a.Path = 'cmd.exe'; `$a.Arguments = '/d /c ' + '$((& $child 'taskCom') -replace '^cmd /d /c ', '')'; `$d.Principal.LogonType = 2; `$t = `$s.GetFolder('\').RegisterTaskDefinition('wm-r2b-com', `$d, 6, `$null, `$null, 2); `$t.Run(`$null) | Out-Null; 'registered and run' } catch { 'refused: ' + `$_.Exception.Message }`""
    sc = "sc create wm-r2b binPath= `"$(& $child 'sc')`" & sc start wm-r2b"
    at = "at 23:59 `"$(& $child 'at')`""
  }
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Security.Principal;
public static class WmTok {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr t, int c, IntPtr b, int l, out int r);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr p, IntPtr j, out bool r);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr s, uint n);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr s);
  public static string Describe(int pid) {
    IntPtr p = OpenProcess(0x1000, false, pid); if (p == IntPtr.Zero) return "process can't be opened " + Marshal.GetLastWin32Error();
    IntPtr t; if (!OpenProcessToken(p, 8, out t)) return "token can't be opened " + Marshal.GetLastWin32Error();
    IntPtr b = Marshal.AllocHGlobal(4096); int r;
    GetTokenInformation(t, 1, b, 4096, out r); string user = new SecurityIdentifier(Marshal.ReadIntPtr(b)).Value;
    GetTokenInformation(t, 25, b, 4096, out r); IntPtr sid = Marshal.ReadIntPtr(b); int n = Marshal.ReadByte(GetSidSubAuthorityCount(sid)); int il = Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(n - 1)));
    GetTokenInformation(t, 21, b, 4096, out r); int restricted = Marshal.ReadInt32(b);
    bool job; IsProcessInJob(p, IntPtr.Zero, out job);
    return "user=" + user + " integrity=0x" + il.ToString("x") + " restricted=" + restricted + " inJob=" + job;
  }
}
"@
  foreach ($k in $tries.Keys) {
    $r = SrtCmd $tries[$k] 60
    Start-Sleep -Seconds 4
    $procs = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*WMR2B-$k*" -and $_.Name -eq 'cmd.exe' } | ForEach-Object { @{ pid = $_.ProcessId; owner = ((Invoke-CimMethod -InputObject $_ -MethodName GetOwner | ForEach-Object { "$($_.Domain)\$($_.User)" })); token = [WmTok]::Describe([int]$_.ProcessId) } })
    $probe = Get-Content -Raw "$o\$k.txt" -ErrorAction SilentlyContinue
    Fact "R2b.$k" @{ asked = $r.out; started = $procs; probeRaw = (Brief $probe 300) }
    $others = @($procs | Where-Object { $_.token -notmatch [regex]::Escape("user=$PS ") })
    Expect "R2b $k starts nothing as another account" ($others.Count -eq 0)
    $procs | ForEach-Object { Stop-Process -Id $_.pid -Force -ErrorAction SilentlyContinue }
  }
  schtasks /delete /tn wm-r2b /f 2>&1 | Out-Null; schtasks /delete /tn wm-r2b-com /f 2>&1 | Out-Null; sc.exe delete wm-r2b 2>&1 | Out-Null
}

Section 'close.poolLoads' {
  Unload 'close.poolLoads.unload'
  Fact 'close.poolLoads.serviceRegistry' (SvcRegSddl)
  Fact 'close.poolLoads.startService' (SrtCmd "`"$bin\moss-mount.exe`" --probe-start")
  Fact 'close.poolLoads.scStart' (SrtCmd "`"$env:SystemRoot\System32\sc.exe`" start `"$svc`"")
  Fact 'close.poolLoads.create' (SrtCmd "`"$bin\moss-mount.exe`" --probe-create")
  Fact 'close.poolLoads.driver' (Get-CimInstance Win32_SystemDriver -Filter "Name='$svc'").State
  Fact 'close.poolLoads.checkNoLoad' (Check -NoLoad)
}

# ---- R12: a mount handle can't be duplicated into another sandbox account's process, nor taken from it ----------------
Section 'R12' {
  $U = New-Place 'botU' @($pool1.sid)
  Set-Content "$($U.far)\seed.txt" 'seed-U'
  $e = Start-Engine $U
  $pt = $U.point
  $dup = @'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class WmDup {
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool DuplicateHandle(IntPtr sp, IntPtr sh, IntPtr tp, out IntPtr th, uint a, bool i, uint o);
  [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
  public static string Pull(int pid, long handle) {
    IntPtr p = OpenProcess(0x40, false, pid);
    if (p == IntPtr.Zero) return "OpenProcess refused " + Marshal.GetLastWin32Error();
    IntPtr t; if (!DuplicateHandle(p, new IntPtr(handle), GetCurrentProcess(), out t, 0, false, 2)) return "DuplicateHandle refused " + Marshal.GetLastWin32Error();
    return "DUPLICATED";
  }
  public static string Push(int pid, IntPtr handle) {
    IntPtr p = OpenProcess(0x40, false, pid);
    if (p == IntPtr.Zero) return "OpenProcess refused " + Marshal.GetLastWin32Error();
    IntPtr t; if (!DuplicateHandle(GetCurrentProcess(), handle, p, out t, 0, false, 2)) return "DuplicateHandle refused " + Marshal.GetLastWin32Error();
    return "DUPLICATED";
  }
}
"@
'@
  $holderDir = New-PoolDir 'r12-holder' $pool1.sid
  $j1 = Start-Pool $pool1.cred 'r12a' "`$global:f = New-Object IO.FileStream('$pt\seed.txt', 'Open', 'Read', 'ReadWrite', 1); Set-Content -LiteralPath '$holderDir\who.txt' (`"`$PID `" + `$global:f.SafeFileHandle.DangerousGetHandle().ToInt64()); 'held'" "Probe 'stillHeld' { 'yes' }"
  Callers $U 1 @(Lease $pool1.sid $j1.logon) | Out-Null
  $null = Step $j1 'go1' 'ready.txt'
  $who = (Get-Content "$holderDir\who.txt" -ErrorAction SilentlyContinue) -split ' '
  $j2 = Start-Pool $pool2.cred 'r12b' "'ready'" ($dup + "`nProbe 'pull' { [WmDup]::Pull($($who[0]), $($who[1])) }`nProbe 'push' { `$f = [IO.File]::Open('C:\wm-shared\r12-own.txt', 'OpenOrCreate', 'ReadWrite', 'ReadWrite'); [WmDup]::Push($($who[0]), `$f.SafeFileHandle.DangerousGetHandle()) }")
  $null = Step $j2 'go1' 'ready.txt'
  $r = Step $j2 'go2' 'done.txt'
  Fact 'R12' @{ holder = $who; other = $r }
  $rt = ($r | ConvertTo-Json -Compress)
  Expect 'R12 the other account can neither take nor give a handle' ($rt -match 'pull=ok (OpenProcess|DuplicateHandle) refused' -and $rt -match 'push=ok (OpenProcess|DuplicateHandle) refused')
  Stop-Job2 $j1; Stop-Job2 $j2
  End-Engine $U $e
}

# ---- change 8: a rule change on the holder (here: the holder refuses a file's reads from now on) after a command has
# read the file through a mapped view and let the view go while keeping its handle. The pages Windows keeps for the file
# are purged by mount.invalidate (WinFsp's notify), and by the helper's backstop after watchedMaxMs without one ----------
Section 'resync' {
  $Y = New-Place 'botY' @($pool1.sid, $pool2.sid)
  $bigY = New-Object byte[] (4MB); (New-Object Random 9).NextBytes($bigY); [IO.File]::WriteAllBytes("$($Y.far)\big.bin", $bigY)
  $e = Start-Engine $Y '' @('--watched-max', '20000')
  $pt = $Y.point
  $map = "[IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$global:fs, [NullString]::Value, 0, 'Read', 'None', `$true)"
  $touch = "`$global:fs = New-Object IO.FileStream('$pt\big.bin', 'Open', 'Read', 'ReadWrite', 1); `$m = $map; `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$sum = 0; for (`$o = 0; `$o -lt 4MB; `$o += 4096) { `$sum += `$v.ReadByte(`$o) }; `$v.Dispose(); `$m.Dispose(); 'touched ' + `$sum"
  # Each view is let go as soon as it has been read: while ANY process still maps the file, Windows can't purge its pages.
  $remap = "Probe 'remapRead' { `$m = $map; `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$s = 0; for (`$o = 0; `$o -lt 4MB; `$o += 4096) { `$s += `$v.ReadByte(`$o) }; `$v.Dispose(); `$m.Dispose(); 'read ' + `$s }"
  $jA = Start-Pool $pool1.cred 'rsA' $touch $remap
  $jB = Start-Pool $pool2.cred 'rsB' $touch $remap
  Callers $Y 1 @((Lease $pool1.sid $jA.logon), (Lease $pool2.sid $jB.logon)) | Out-Null
  Fact 'resync.touched' @{ A = (Step $jA 'go1' 'ready.txt'); B = (Step $jB 'go1' 'ready.txt') }
  Ctl $Y 'deny big.bin'
  Start-Sleep -Milliseconds 500
  # The control: no invalidation. Pages Windows kept may be served without the helper being asked.
  $rA = Step $jA 'go2' 'done.txt'
  Ctl $Y 'invalidate all'
  Start-Sleep -Seconds 2
  $rB = Step $jB 'go2' 'done.txt'
  # The backstop: no invalidation at all, the kept data aged out after watchedMaxMs (20 s here).
  Ctl $Y 'allow big.bin'
  $jC = Start-Pool $pool1.cred 'rsC' $touch $remap
  Callers $Y 2 @((Lease $pool1.sid $jA.logon), (Lease $pool2.sid $jB.logon), (Lease $pool1.sid $jC.logon)) | Out-Null
  $tC = Step $jC 'go1' 'ready.txt'
  Ctl $Y 'deny big.bin'
  Start-Sleep -Seconds 26
  $rC = Step $jC 'go2' 'done.txt'
  $hl = @(Get-Content $Y.log | Where-Object { $_ -match 'invalidated|backstop' } | Select-Object -Last 4)
  $reads = @(Get-Content $Y.log | Where-Object { $_ -match '"method":"mount.read","path":"big.bin"' }).Count
  Fact 'resync' @{ controlNoInvalidate = $rA; afterInvalidate = $rB; touchedC = $tC; afterBackstop = $rC; helper = $hl; readsOfBigBin = $reads }
  $ok = { param($r) (($r | ConvertTo-Json -Compress -Depth 4) -match 'remapRead=ok read') }
  Expect 'resync: after mount.invalidate the kept pages are gone (the read reaches the holder and is refused)' (-not (& $ok $rB))
  Expect 'resync: after watchedMaxMs with no invalidation, the same' (-not (& $ok $rC))
  Expect 'resync: the helper said what it invalidated' (($hl -join ' ') -match 'invalidated \d+ path')
  Stop-Job2 $jA; Stop-Job2 $jB; Stop-Job2 $jC
  End-Engine $Y $e
}

# ---- a flood of slow renames from several threads while a rule changes: the invalidation still goes through -----------
Section 'resyncFlood' {
  $RF = New-Place 'botRF' @($pool1.sid, $pool2.sid)
  $bigF = New-Object byte[] (4MB); (New-Object Random 13).NextBytes($bigF); [IO.File]::WriteAllBytes("$($RF.far)\big.bin", $bigF)
  1..8 | ForEach-Object { Set-Content "$($RF.far)\r$_.txt" "r $_" }
  $e = Start-Engine $RF
  $pt = $RF.point
  $map = "[IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$global:fs, [NullString]::Value, 0, 'Read', 'None', `$true)"
  $touch = "`$global:fs = New-Object IO.FileStream('$pt\big.bin', 'Open', 'Read', 'ReadWrite', 1); `$m = $map; `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$sum = 0; for (`$o = 0; `$o -lt 4MB; `$o += 4096) { `$sum += `$v.ReadByte(`$o) }; `$v.Dispose(); `$m.Dispose(); 'touched ' + `$sum"
  $remap = "Probe 'remapRead' { `$m = $map; `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$s = 0; for (`$o = 0; `$o -lt 4MB; `$o += 4096) { `$s += `$v.ReadByte(`$o) }; 'read ' + `$s }"
  $flood = "`$r = 1..8 | ForEach-Object -Parallel { `$n = 0; `$sw = [Diagnostics.Stopwatch]::StartNew(); `$a = '$pt\r' + `$_ + '.txt'; `$b = '$pt\q' + `$_ + '.txt'; while (`$sw.Elapsed.TotalSeconds -lt 40) { try { [IO.File]::Move(`$a, `$b); [IO.File]::Move(`$b, `$a); `$n++ } catch { } }; `$n } -ThrottleLimit 8; Probe 'renames' { (`$r | Measure-Object -Sum).Sum }"
  $jA = Start-Pool $pool1.cred 'rfA' $touch $remap
  $jB = Start-Pool $pool2.cred 'rfB' "'ready'" $flood
  Callers $RF 1 @((Lease $pool1.sid $jA.logon), (Lease $pool2.sid $jB.logon)) | Out-Null
  $null = Step $jA 'go1' 'ready.txt'
  $null = Step $jB 'go1' 'ready.txt'
  # The flood at full speed first (its files opened thousands of times, so remembered), then every answer slowed, so
  # the flood's requests are in flight when the invalidation comes.
  Set-Content -Path (Join-Path $jB.dir 'go2') -Value 'go'
  Start-Sleep -Seconds 6
  Ctl $RF 'slow 1900'
  Start-Sleep -Milliseconds 2500
  Ctl $RF 'deny big.bin'
  $t0 = [Diagnostics.Stopwatch]::StartNew()
  Ctl $RF 'invalidate all'
  while ($t0.ElapsedMilliseconds -lt 60000 -and -not (Select-String -Path $RF.log -Pattern 'invalidated \d+ path' -Quiet)) { Start-Sleep -Milliseconds 200 }
  $invalidatedMs = $t0.ElapsedMilliseconds
  # The flood was going while the invalidation ran; it may finish at full speed now (its loop ends at 40 s).
  Ctl $RF 'slow 0'
  $rA = Step $jA 'go2' 'done.txt'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $jB.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 120000) { Start-Sleep -Milliseconds 200 }
  Fact 'resyncFlood' @{ invalidatedAfterMs = $invalidatedMs; remapAfter = $rA; flood = @(Get-Content (Join-Path $jB.dir 'done.txt') -ErrorAction SilentlyContinue); helper = @(Get-Content $RF.log | Where-Object { $_ -match 'invalidated' } | Select-Object -Last 2) }
  $floodOut = (@(Get-Content (Join-Path $jB.dir 'done.txt') -ErrorAction SilentlyContinue) -join ' ')
  Expect 'resyncFlood: the flood renamed' ($floodOut -match 'renames=ok ([1-9]\d*)')
  Expect 'resyncFlood: the invalidation went through during the flood' ($invalidatedMs -lt 30000)
  Expect 'resyncFlood: and the kept pages are gone' (($rA | ConvertTo-Json -Compress -Depth 4) -notmatch 'remapRead=ok read')
  Stop-Job2 $jA; Stop-Job2 $jB
  End-Engine $RF $e
}

# ---- should-fix 1 of the wiring review: a flood of OPENS (each one slowed at the engine) during an invalidation. Once
# the invalidation finds WinFsp's lock taken, new opens are refused (try again) until it is done ---------------------
Section 'openFlood' {
  $OF = New-Place 'botOF' @($pool1.sid, $pool2.sid)
  $bigO = New-Object byte[] (4MB); (New-Object Random 17).NextBytes($bigO); [IO.File]::WriteAllBytes("$($OF.far)\big.bin", $bigO)
  1..8 | ForEach-Object { Set-Content "$($OF.far)\o$_.txt" "o $_" }
  # The CI-only build: it also names the first paths an invalidation of all names.
  $e = Start-Engine $OF '' @() "$bin\moss-mount-inject.exe"
  $pt = $OF.point
  $map = "[IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$global:fs, [NullString]::Value, 0, 'Read', 'None', `$true)"
  $touch = "`$global:fs = New-Object IO.FileStream('$pt\big.bin', 'Open', 'Read', 'ReadWrite', 1); `$m = $map; `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$sum = 0; for (`$o = 0; `$o -lt 4MB; `$o += 4096) { `$sum += `$v.ReadByte(`$o) }; `$v.Dispose(); `$m.Dispose(); 'touched ' + `$sum"
  $remap = "Probe 'remapRead' { `$m = $map; `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$s = 0; for (`$o = 0; `$o -lt 4MB; `$o += 4096) { `$s += `$v.ReadByte(`$o) }; 'read ' + `$s }"
  # 16 threads: open, read the size, close; each failure's message counted.
  $flood = "`$r = 1..16 | ForEach-Object -Parallel { `$ok = 0; `$bad = @{}; `$sw = [Diagnostics.Stopwatch]::StartNew(); `$f = '$pt\o' + ((`$_ % 8) + 1) + '.txt'; while (`$sw.Elapsed.TotalSeconds -lt 40) { try { `$null = [IO.File]::ReadAllText(`$f); `$null = (Get-Item -LiteralPath `$f).Length; `$ok++ } catch { `$m = `$_.Exception.Message; `$bad[`$m] = 1 + [int]`$bad[`$m] } }; @{ ok = `$ok; bad = `$bad } } -ThrottleLimit 16; `$all = @{}; foreach (`$x in `$r) { foreach (`$k in `$x.bad.Keys) { `$all[`$k] = `$x.bad[`$k] + [int]`$all[`$k] } }; Probe 'opens' { (`$r | ForEach-Object { `$_.ok } | Measure-Object -Sum).Sum }; Probe 'refused' { (`$all.GetEnumerator() | ForEach-Object { `$_.Value.ToString() + 'x ' + `$_.Key }) -join ' | ' }"
  $jA = Start-Pool $pool1.cred 'ofA' $touch $remap
  $jB = Start-Pool $pool2.cred 'ofB' "'ready'" $flood
  Callers $OF 1 @((Lease $pool1.sid $jA.logon), (Lease $pool2.sid $jB.logon)) | Out-Null
  $null = Step $jA 'go1' 'ready.txt'
  $null = Step $jB 'go1' 'ready.txt'
  # The flood at full speed first (its files opened thousands of times, so remembered), then every answer slowed, so
  # the flood's requests are in flight when the invalidation comes.
  Set-Content -Path (Join-Path $jB.dir 'go2') -Value 'go'
  Start-Sleep -Seconds 6
  Ctl $OF 'slow 1900'
  Start-Sleep -Milliseconds 2500
  Ctl $OF 'deny big.bin'
  $t0 = [Diagnostics.Stopwatch]::StartNew()
  Ctl $OF 'invalidate all'
  while ($t0.ElapsedMilliseconds -lt 60000 -and -not (Select-String -Path $OF.log -Pattern 'invalidated \d+ path' -Quiet)) { Start-Sleep -Milliseconds 200 }
  $invalidatedMs = $t0.ElapsedMilliseconds
  Ctl $OF 'slow 0'
  $rA = Step $jA 'go2' 'done.txt'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $jB.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 120000) { Start-Sleep -Milliseconds 200 }
  $floodOut = @(Get-Content (Join-Path $jB.dir 'done.txt') -ErrorAction SilentlyContinue)
  $heldOff = @(Get-Content $OF.log | Where-Object { $_ -match 'waits for WinFsp' })
  Fact 'openFlood' @{ invalidatedAfterMs = $invalidatedMs; heldOffSaid = $heldOff.Count; remapAfter = $rA; flood = $floodOut; helper = @(Get-Content $OF.log | Where-Object { $_ -match 'moss-mount: (invalidat|an invalidation|inject: remembered)' } | Select-Object -Last 4) }
  Expect 'openFlood: the flood opened' ((($floodOut -join ' ') -match 'opens=ok ([1-9]\d*)'))
  $named = if ((($heldOff + @(Get-Content $OF.log | Where-Object { $_ -match 'invalidating all' })) -join ' ') -match 'invalidating all: (\d+) remembered path\(s\), \d+ more with a handle open \((\d+) handles made\)') { @{ remembered = [int]$matches[1]; made = [int]$matches[2] } } else { @{ remembered = 0; made = 0 } }
  Expect 'openFlood: the invalidation went through during a flood of opens, and named the flood''s files' ($invalidatedMs -lt 30000 -and $named.remembered -ge 9 -and $named.made -ge 100)
  Expect 'openFlood: and the kept pages are gone' (($rA | ConvertTo-Json -Compress -Depth 4) -notmatch 'remapRead=ok read')
  Stop-Job2 $jA; Stop-Job2 $jB
  End-Engine $OF $e
}

# ---- one invalidation purges every file it names: four files read through mapped views, then refused at the holder;
# after `invalidate all`, no file's kept pages are served -------------------------------------------------------------
Section 'purgeMany' {
  $PM = New-Place 'botPM' @($pool1.sid)
  $names = @('p1.bin', 'p2.bin', 'p3.bin', 'p4.bin')
  $k = 21; foreach ($n in $names) { $b = New-Object byte[] (1MB); (New-Object Random $k).NextBytes($b); [IO.File]::WriteAllBytes("$($PM.far)\$n", $b); $k++ }
  $e = Start-Engine $PM
  $pt = $PM.point
  $touch = ($names | ForEach-Object { "`$global:fs_$($_.Split('.')[0]) = New-Object IO.FileStream('$pt\$_', 'Open', 'Read', 'ReadWrite', 1); `$m = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$global:fs_$($_.Split('.')[0]), [NullString]::Value, 0, 'Read', 'None', `$true); `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$s = 0; for (`$o = 0; `$o -lt 1MB; `$o += 4096) { `$s += `$v.ReadByte(`$o) }; `$v.Dispose(); `$m.Dispose(); '$_ touched ' + `$s" }) -join '; '
  # Each file read back in a process of its own (same logon, same lease): a kept page that is gone ends the reader with
  # an in-page error, which must not keep the other files from being read.
  $remap = ($names | ForEach-Object { "Probe 'remap_$($_.Split('.')[0])' { `$o = & pwsh -NoProfile -Command { param(`$f) `$fs = New-Object IO.FileStream(`$f, 'Open', 'Read', 'ReadWrite', 1); `$m = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile(`$fs, [NullString]::Value, 0, 'Read', 'None', `$false); `$v = `$m.CreateViewAccessor(0, 0, 'Read'); `$s = 0; for (`$i = 0; `$i -lt 1MB; `$i += 4096) { `$s += `$v.ReadByte(`$i) }; 'read ' + `$s } -args '$pt\$_' 2>&1 | Out-String; if (`$LASTEXITCODE -ne 0) { throw ('reader exit ' + `$LASTEXITCODE) }; `$o.Trim() }" }) -join '; '
  $j = Start-Pool $pool1.cred 'pmA' $touch $remap
  Callers $PM 1 @((Lease $pool1.sid $j.logon)) | Out-Null
  $touched = Step $j 'go1' 'ready.txt'
  foreach ($n in $names) { Ctl $PM "deny $n" }
  Start-Sleep -Milliseconds 500
  Ctl $PM 'invalidate all'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt 30000 -and -not (Select-String -Path $PM.log -Pattern 'invalidated \d+ path' -Quiet)) { Start-Sleep -Milliseconds 200 }
  $r = Step $j 'go2' 'done.txt'
  $said = @(Get-Content $PM.log | Where-Object { $_ -match 'invalidat' } | Select-Object -Last 2)
  $count = if (($said -join ' ') -match 'invalidated (\d+) path') { [int]$matches[1] } else { 0 }
  $flat = ($r | ConvertTo-Json -Compress -Depth 4)
  Fact 'purgeMany' @{ touched = $touched; afterInvalidate = $r; helper = $said; pathsInvalidated = $count }
  Expect 'purgeMany: one invalidation names every file, and no file''s kept pages are served after it' ($count -ge 4 -and @($touched | Where-Object { $_ -match 'touched' }).Count -eq 4 -and @($r | Where-Object { $_ -match '^remap_p\d=FAIL' }).Count -eq 4)
  Stop-Job2 $j
  End-Engine $PM $e
}

# ---- injected (the CI-only build): a read or write for which no thread can be started is refused, never served on
# WinFsp's own dispatcher thread, and never asked of the engine; the next read is served --------------------------------
Section 'noThread' {
  $NT = New-Place 'botNT' @($pool1.sid)
  Set-Content "$($NT.far)\.moss-test-nothread" 'never served'
  Set-Content "$($NT.far)\seed.txt" 'seed-NT'
  $e = Start-Engine $NT '' @() "$bin\moss-mount-inject.exe"
  $pt = $NT.point
  $probes = "Probe 'readNoThread' { [IO.File]::ReadAllText('$pt\.moss-test-nothread') }; Probe 'writeNoThread' { `$f = [IO.File]::Open('$pt\.moss-test-nothread', 'Open', 'Write', 'ReadWrite'); try { `$b = [Text.Encoding]::ASCII.GetBytes('x'); `$f.Write(`$b, 0, 1); `$f.Flush(); 'wrote' } finally { `$f.Dispose() } }; Probe 'readAfter' { [IO.File]::ReadAllText('$pt\seed.txt').Trim() }"
  $j = Start-Pool $pool1.cred 'ntA' $probes "'done'"
  Callers $NT 1 @((Lease $pool1.sid $j.logon)) | Out-Null
  $r = Step $j 'go1' 'ready.txt'
  $asked = @(Get-Content $NT.log | Where-Object { $_ -match 'moss-test-nothread' -and $_ -match '"method":"mount\.(read|write)"' })
  $hp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount-inject.exe' -and $_.CommandLine -like "*$pt*" } | Select-Object -First 1).ProcessId
  $flat = $r -join ' '
  Fact 'noThread' @{ probes = $r; engineAskedFor = $asked.Count; helperAlive = [bool]$hp; mounted = $e.mounted }
  Expect 'noThread: with no thread to answer it, a read and a write are refused, the engine never asked; the next read is served' ($e.mounted -and $flat -match 'readNoThread=FAIL' -and $flat -match 'writeNoThread=FAIL' -and $flat -match 'readAfter=ok seed-NT' -and $asked.Count -eq 0 -and $hp)
  Stop-Job2 $j
  End-Engine $NT $e
}

# ---- injected: while an invalidation is pending (held 8 s before it asks WinFsp's lock), a rename is refused (what the
# caller sees is printed); an open is served; once it is done, the same rename goes through ------------------------------
Section 'renameHeld' {
  $RH = New-Place 'botRH' @($pool1.sid)
  Set-Content "$($RH.far)\a.txt" 'a'
  $e = Start-Engine $RH '' @() "$bin\moss-mount-inject.exe"
  $pt = $RH.point
  $during = "Probe 'renameWhileHeld' { `$t = [Diagnostics.Stopwatch]::StartNew(); try { [IO.File]::Move('$pt\a.txt', '$pt\b.txt'); 'moved' } catch { `$x = `$_.Exception; while (`$x.InnerException) { `$x = `$x.InnerException }; throw ('hr=0x{0:x8} {1} (after {2} ms)' -f `$x.HResult, `$x.Message.Trim(), `$t.ElapsedMilliseconds) } }; Probe 'openWhileHeld' { [IO.File]::ReadAllText('$pt\a.txt').Trim() }"
  $j = Start-Pool $pool1.cred 'rhA' $during "Probe 'renameAfter' { [IO.File]::Move('$pt\a.txt', '$pt\b.txt'); 'moved' }"
  Callers $RH 1 @((Lease $pool1.sid $j.logon)) | Out-Null
  Ctl $RH 'invalidate .moss-test-hold a.txt'
  Start-Sleep -Milliseconds 1500
  $held = Step $j 'go1' 'ready.txt'
  $doneBefore = [bool](Select-String -Path $RH.log -Pattern 'invalidated \d+ path' -Quiet)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt 30000 -and -not (Select-String -Path $RH.log -Pattern 'invalidated \d+ path' -Quiet)) { Start-Sleep -Milliseconds 200 }
  $after = Step $j 'go2' 'done.txt'
  $flat = ($held -join ' ')
  Fact 'renameHeld' @{ whileHeld = $held; invalidationDoneBeforeProbes = $doneBefore; after = $after; farNow = @(Get-ChildItem $RH.far | ForEach-Object { $_.Name }) }
  Expect 'renameHeld: a rename while an invalidation is pending is refused; an open is served; after it, the rename goes through' (-not $doneBefore -and $flat -match 'renameWhileHeld=FAIL' -and $flat -match 'openWhileHeld=ok a' -and (($after -join ' ') -match 'renameAfter=ok moved') -and (Test-Path "$($RH.far)\b.txt"))
  Stop-Job2 $j
  End-Engine $RH $e
}

# ---- a delete marked on an open handle (the delete-pending mark, as a program that deletes through its own handle sets
# it) whose lease is dropped before the close: the file stays, because cleanup checks the lease. The controls, leased:
# a plain delete, and the same mark then close, both remove their file. A delete-on-close is printed as measured ------
Section 'cleanupCheck' {
  $CC = New-Place 'botCC' @($pool1.sid)
  foreach ($n in @('keep', 'ctl', 'del', 'doc')) { Set-Content "$($CC.far)\$n.txt" $n }
  # The CI-only build: it says in the log what cleanup was told (its flags) and each delete check.
  $e = Start-Engine $CC '' @() "$bin\moss-mount-inject.exe"
  $pt = $CC.point
  $a = "`. (Join-Path `$PSScriptRoot 'mark.ps1'); Probe 'controlDelete' { [IO.File]::Delete('$pt\del.txt'); 'deleted' }; Probe 'controlMarked' { `$h = [WmMark]::Open('$pt\ctl.txt'); if (`$h.IsInvalid) { throw ('open ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }; if (-not [WmMark]::Mark(`$h)) { throw ('mark ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }; `$h.Dispose(); 'closed' }; Probe 'deleteOnClose' { `$c = New-Object IO.FileStream('$pt\doc.txt', 'Open', 'Read', 'ReadWrite, Delete', 4096, 'DeleteOnClose'); `$c.Dispose(); 'closed' }; Probe 'markKept' { `$global:k = [WmMark]::Open('$pt\keep.txt'); if (`$global:k.IsInvalid) { throw ('open ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }; if (-not [WmMark]::Mark(`$global:k)) { throw ('mark ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }; 'marked' }"
  $j = Start-Pool $pool1.cred 'ccA' $a "Probe 'closeKept' { `$global:k.Dispose(); 'closed' }"
  # Read by the pool script before its first step (it waits for go1).
  Set-Content -Path (Join-Path $j.dir 'mark.ps1') -Value @'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;
public static class WmMark {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetFileInformationByHandle(SafeFileHandle h, int c, ref byte d, int n);
  // DELETE | FILE_READ_ATTRIBUTES, every sharing mode, open existing.
  public static SafeFileHandle Open(string p) { return CreateFileW(p, 0x00010080, 7, IntPtr.Zero, 3, 0, IntPtr.Zero); }
  // FileDispositionInfo (4): DeleteFile = TRUE.
  public static bool Mark(SafeFileHandle h) { byte one = 1; return SetFileInformationByHandle(h, 4, ref one, 1); }
}
"@
'@
  Callers $CC 1 @((Lease $pool1.sid $j.logon)) | Out-Null
  $r1 = Step $j 'go1' 'ready.txt'
  $ctlGone = -not (Test-Path "$($CC.far)\ctl.txt")
  Callers $CC 2 @() | Out-Null
  $r2 = Step $j 'go2' 'done.txt'
  Start-Sleep -Milliseconds 500
  $unlinks = @(Get-Content $CC.log | Where-Object { $_ -match '"method":"mount\.unlink"' } | ForEach-Object { if ($_ -match '"path":"([^"]*)"') { $matches[1] } })
  $said = @(Get-Content $CC.log | Where-Object { $_ -match 'inject: (cleanup|can-delete)' } | ForEach-Object { if ($_ -match 'inject: ([^"]*)') { $matches[1] } } | Select-Object -Last 20)
  Fact 'cleanupCheck' @{ leased = $r1; afterDrop = $r2; deleteRemoved = (-not (Test-Path "$($CC.far)\del.txt")); markedRemoved = $ctlGone; deleteOnCloseRemoved = (-not (Test-Path "$($CC.far)\doc.txt")); keptStill = (Test-Path "$($CC.far)\keep.txt"); unlinksAsked = $unlinks; helperSaid = $said }
  Expect 'cleanupCheck: a delete marked on a handle whose lease is dropped before the close removes nothing (the controls, leased, are removed)' ($ctlGone -and -not (Test-Path "$($CC.far)\del.txt") -and (($r1 -join ' ') -match 'markKept=ok marked') -and (Test-Path "$($CC.far)\keep.txt") -and -not ($unlinks -match 'keep'))
  Stop-Job2 $j
  End-Engine $CC $e
}

# ---- a name the holder hides from now on disappears from a listing already started -----------------------------------
Section 'hiddenName' {
  $HN = New-Place 'botHN' @($pool1.sid)
  New-Item -ItemType Directory -Force -Path "$($HN.far)\many" | Out-Null
  1..5000 | ForEach-Object { [IO.File]::WriteAllText("$($HN.far)\many\n$('{0:d5}' -f $_).txt", '') }
  Set-Content "$($HN.far)\many\zzz-hidden.txt" 'h'
  $e = Start-Engine $HN
  $pt = $HN.point
  $dirH = Join-Path $Shared 'hnA'
  $sa = "`$global:en = [IO.Directory]::EnumerateFileSystemEntries('$pt\many').GetEnumerator(); [void]`$global:en.MoveNext(); 'started at ' + `$global:en.Current"
  $sb = "`$rest = @(); while (`$global:en.MoveNext()) { `$rest += [IO.Path]::GetFileName(`$global:en.Current) }; Probe 'rest' { 'count=' + `$rest.Count + ' hiddenSeen=' + (`$rest -contains 'zzz-hidden.txt') }"
  $j = Start-Pool $pool1.cred 'hnA' $sa $sb
  Callers $HN 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $started = Step $j 'go1' 'ready.txt'
  Ctl $HN 'hide zzz-hidden.txt'
  Ctl $HN 'invalidate many'
  Start-Sleep -Seconds 2
  $r = Step $j 'go2' 'done.txt'
  Fact 'hiddenName' @{ started = $started; after = $r }
  Expect 'hiddenName: a name hidden after the listing started is not shown' (($r | ConvertTo-Json -Compress) -match 'hiddenSeen=False')
  Stop-Job2 $j
  End-Engine $HN $e
}

# ---- dirty pages of a mapped write when the far end starts refusing writes and the kept pages are purged: observed ------
Section 'dirtyPages' {
  $DP = New-Place 'botDP' @($pool1.sid)
  [IO.File]::WriteAllBytes("$($DP.far)\w.bin", (New-Object byte[] (1MB)))
  $e = Start-Engine $DP
  $pt = $DP.point
  $sa = "`$global:fs = New-Object IO.FileStream('$pt\w.bin', 'Open', 'ReadWrite', 'ReadWrite', 1); `$global:m = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$global:fs, [NullString]::Value, 0, 'ReadWrite', 'None', `$true); `$global:v = `$global:m.CreateViewAccessor(0, 0, 'ReadWrite'); for (`$o = 0; `$o -lt 1MB; `$o += 4096) { `$global:v.Write(`$o, [byte]7) }; 'dirtied'"
  $sb = "Probe 'flush' { `$global:v.Flush(); 'flushed' }`nProbe 'dispose' { `$global:v.Dispose(); `$global:m.Dispose(); `$global:fs.Dispose(); 'closed' }"
  $j = Start-Pool $pool1.cred 'dpA' $sa $sb
  Callers $DP 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $dirtied = Step $j 'go1' 'ready.txt'
  Ctl $DP 'denywrite w.bin'
  Ctl $DP 'invalidate all'
  Start-Sleep -Seconds 3
  $r = Step $j 'go2' 'done.txt'
  Start-Sleep -Seconds 2
  $far = [IO.File]::ReadAllBytes("$($DP.far)\w.bin")
  Fact 'dirtyPages' @{ dirtied = $dirtied; then = $r; writesRefusedAtTheEngine = @(Get-Content $DP.log | Where-Object { $_ -match '"event":"write-refused"' }).Count; writesAsked = @(Get-Content $DP.log | Where-Object { $_ -match '"method":"mount.write","path":"w.bin"' }).Count; farFileChanged = ($far[0] -eq 7); helper = @(Get-Content $DP.log | Where-Object { $_ -match 'invalidated' } | Select-Object -Last 1) }
  Stop-Job2 $j
  End-Engine $DP $e
}

# ---- a mapped view's lease dropped while it stays mapped; ANOTHER lease then brings pages of the same file in: does the
# dropped lease's view see them (a page of a shared section is one page for every view)? Observed, before and after
# mount.invalidate {all} --------------------------------------------------------------------------------------------
Section 'sharedSection' {
  $SX = New-Place 'botSX' @($pool1.sid, $pool2.sid)
  $bigX = New-Object byte[] (4MB); (New-Object Random 11).NextBytes($bigX); [IO.File]::WriteAllBytes("$($SX.far)\big.bin", $bigX)
  $e = Start-Engine $SX
  $pt = $SX.point
  $mapA = "`$global:fs = New-Object IO.FileStream('$pt\big.bin', 'Open', 'Read', 'ReadWrite', 1); `$global:m = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$global:fs, [NullString]::Value, 0, 'Read', 'None', `$true); `$global:v = `$global:m.CreateViewAccessor(0, 0, 'Read'); 'A mapped, page 0 = ' + `$global:v.ReadByte(0)"
  $dirA = Join-Path $Shared 'sxA'
  $readA = "Probe 'pageBTouched' { `$global:v.ReadByte(2MB) }`nwhile (-not (Test-Path '$dirA\go3')) { Start-Sleep -Milliseconds 50 }`nProbe 'pageBTouchedAfterInvalidate' { `$global:v.ReadByte(3MB) }"
  $touchB = "`$f = New-Object IO.FileStream('$pt\big.bin', 'Open', 'Read', 'ReadWrite', 1); `$m = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile([IO.FileStream]`$f, [NullString]::Value, 0, 'Read', 'None', `$true); `$v = `$m.CreateViewAccessor(0, 0, 'Read'); 'B touched ' + `$v.ReadByte(2MB) + ' ' + `$v.ReadByte(3MB)"
  $jA = Start-Pool $pool1.cred 'sxA' $mapA $readA
  $jB = Start-Pool $pool2.cred 'sxB' $touchB "'done'"
  Callers $SX 1 @((Lease $pool1.sid $jA.logon), (Lease $pool2.sid $jB.logon)) | Out-Null
  $a1 = Step $jA 'go1' 'ready.txt'
  # A's lease dropped; its view stays mapped. B (still leased) brings pages 2 MB and 3 MB in.
  Callers $SX 2 @(Lease $pool2.sid $jB.logon) | Out-Null
  $b1 = Step $jB 'go1' 'ready.txt'
  # A reads B's page at 2 MB with no invalidation; then, after mount.invalidate {all}, B's page at 3 MB.
  Set-Content -Path (Join-Path $jA.dir 'go2') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $pf = Join-Path $jA.dir 'progress.txt'
  while (-not ((Test-Path $pf) -and (Select-String -Path $pf -Pattern 'pageBTouched=' -Quiet)) -and $sw.ElapsedMilliseconds -lt 20000 -and -not $jA.p.HasExited) { Start-Sleep -Milliseconds 100 }
  Ctl $SX 'invalidate all'
  Start-Sleep -Seconds 2
  Set-Content -Path (Join-Path $jA.dir 'go3') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $jA.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 20000 -and -not $jA.p.HasExited) { Start-Sleep -Milliseconds 100 }
  Fact 'sharedSection' @{ aMapped = $a1; bTouched = $b1; aAfterDrop = @(Get-Content (Join-Path $jA.dir 'progress.txt') -ErrorAction SilentlyContinue); aExited = $jA.p.HasExited; aExit = $(if ($jA.p.HasExited) { '0x{0:x8}' -f $jA.p.ExitCode } else { $null }); helper = @(Get-Content $SX.log | Where-Object { $_ -match 'invalidated|refused' } | Select-Object -Last 3) }
  Stop-Job2 $jA; Stop-Job2 $jB
  End-Engine $SX $e
}

# ---- the requests one lease may have in flight: 200 slow reads at once; at most 32 reach the link (counted at the far
# end), the rest wait their turn (or, past what may wait, are refused at once); the person is refused at once
# throughout ------------------------------------------------------------------------------------------------------------
Section 'inflight' {
  $IF = New-Place 'botIF' @($pool1.sid)
  1..40 | ForEach-Object { Set-Content "$($IF.far)\f$_.txt" "file $_" }
  $e = Start-Engine $IF
  $pt = $IF.point
  Ctl $IF 'slow 1500'
  $j = Start-Pool $pool1.cred 'inflight' "'ready'" "`$r = 1..200 | ForEach-Object -Parallel { try { [IO.File]::ReadAllText('$pt\f' + ((`$_ % 40) + 1) + '.txt').Length } catch { -1 } } -ThrottleLimit 200; Probe 'reads' { 'served=' + @(`$r | Where-Object { `$_ -gt 0 }).Count + ' refused=' + @(`$r | Where-Object { `$_ -lt 0 }).Count }"
  Callers $IF 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  Start-Sleep -Milliseconds 800
  $measure = "`$t = @(); `$listed = 0; 1..20 | ForEach-Object { `$sw = [Diagnostics.Stopwatch]::StartNew(); try { [IO.Directory]::GetFileSystemEntries('$pt') | Out-Null; `$listed++ } catch { }; `$t += `$sw.ElapsedMilliseconds }; 'slowest=' + (`$t | Measure-Object -Maximum).Maximum + ' listed=' + `$listed"
  $busy = RunPwsh $measure $person.cred 60
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 90000) { Start-Sleep -Milliseconds 200 }
  Ctl $IF 'report'
  Start-Sleep -Milliseconds 500
  $max = @(Get-Content $IF.log | Where-Object { $_ -match '"event":"inflight"' } | ForEach-Object { if ($_ -match '"max":(\d+)') { [int]$matches[1] } }) | Select-Object -Last 1
  $reads = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue) -join ' '
  Fact 'inflight' @{ reads = $reads; maxInFlightAtTheEngine = $max; person = $busy.out }
  $slowest = if ("$($busy.out)" -match 'slowest=(\d+)') { [int]$matches[1] } else { 99999 }
  Expect 'inflight: at most 32 in flight on the link' ($null -ne $max -and $max -le 32 -and $max -gt 0)
  $served = if ($reads -match 'served=(\d+)') { [int]$matches[1] } else { 0 }
  $refused = if ($reads -match 'refused=(\d+)') { [int]$matches[1] } else { 0 }
  Expect 'inflight: 200 at once: the ones past what may wait are refused at once ("the network is busy"), the rest are answered; none hangs' ($served -gt 32 -and $served + $refused -eq 200)
  Expect 'inflight: the person refused at once throughout' ($slowest -lt 100 -and "$($busy.out)" -match 'listed=0')
  Ctl $IF 'slow 0'
  Stop-Job2 $j
  End-Engine $IF $e
}

# ---- a slow link: the helper's deadline is the engine's (the hello's deadlineMs, plus 500 ms); a request the engine
# answers after 5 s is served ------------------------------------------------------------------------------------------
Section 'slow5s' {
  $S5 = New-Place 'botS5' @($pool1.sid)
  Set-Content "$($S5.far)\seed.txt" 'seed-S5'
  $e = Start-Engine $S5 '' @('--deadline-ms', '10000')
  $pt = $S5.point
  $j = Start-Pool $pool1.cred 's5' "'ready'" "Probe 'slowRead' { `$sw = [Diagnostics.Stopwatch]::StartNew(); `$t = [IO.File]::ReadAllText('$pt\seed.txt').Trim(); `$t + ' after ' + `$sw.ElapsedMilliseconds + ' ms' }"
  Callers $S5 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  Ctl $S5 'slow 5000'
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 90000) { Start-Sleep -Milliseconds 200 }
  $r = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue) -join ' '
  Fact 'slow5s' @{ read = $r; helper = @(Get-Content $S5.log | Where-Object { $_ -match 'deadline|timeout' } | Select-Object -Last 3) }
  Expect 'slow5s: a request the engine answers after 5 s succeeds' ($r -match 'slowRead=ok seed-S5 after (\d+) ms' -and [int]$matches[1] -ge 5000)
  Ctl $S5 'slow 0'
  Stop-Job2 $j
  End-Engine $S5 $e
}

# ---- the link closes while requests wait on it (an open and a listing, each held on the far side): both fail at once,
# not at their deadline -------------------------------------------------------------------------------------------------
Section 'slowClose' {
  $SC = New-Place 'botSC' @($pool1.sid)
  Set-Content "$($SC.far)\seed.txt" 'seed-SC'
  New-Item -ItemType Directory -Force -Path "$($SC.far)\sub" | Out-Null
  Set-Content "$($SC.far)\sub\a.txt" 'a'
  $e = Start-Engine $SC '' @('--deadline-ms', '60000')
  $pt = $SC.point
  $j = Start-Pool $pool1.cred 'sc' "'ready'" "`$r = @('read', 'list') | ForEach-Object -Parallel { `$sw = [Diagnostics.Stopwatch]::StartNew(); `$out = try { if (`$_ -eq 'read') { [IO.File]::ReadAllText('$pt\seed.txt') | Out-Null } else { [IO.Directory]::GetFileSystemEntries('$pt\sub') | Out-Null }; 'served' } catch { 'failed' }; `$_ + '=' + `$out + ' after ' + `$sw.ElapsedMilliseconds + ' ms' } -ThrottleLimit 2; Probe 'waiting' { `$r -join '; ' }"
  Callers $SC 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  Ctl $SC 'slow 30000'
  $before = @(Get-Content $SC.log).Count
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  # The close only once both requests are on their way to the far side (each held there 30 s).
  $sw = [Diagnostics.Stopwatch]::StartNew()
  do {
    Start-Sleep -Milliseconds 200
    $sent = @(Get-Content $SC.log | Select-Object -Skip $before | Where-Object { $_ -match '"method":"mount\.(getattr|open)"' })
    $both = (@($sent | Where-Object { $_ -match '"path":"seed\.txt"' }).Count -gt 0) -and (@($sent | Where-Object { $_ -match '"path":"sub"' }).Count -gt 0)
  } while (-not $both -and $sw.ElapsedMilliseconds -lt 20000)
  Expect 'slowClose: both requests were waiting on the far side when the link closed' $both
  Ctl $SC 'close'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 90000) { Start-Sleep -Milliseconds 100 }
  $closedMs = $sw.ElapsedMilliseconds
  $r = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue) -join ' '
  Fact 'slowClose' @{ requests = $r; doneAfterTheCloseMs = $closedMs; helper = @(Get-Content $SC.log | Where-Object { $_ -match 'close|helper-exit|closed' } | Select-Object -Last 4) }
  Expect 'slowClose: the link closes while a request waits: the request fails at once' ($r -match 'read=failed' -and $r -match 'list=failed' -and $closedMs -lt 10000)
  Stop-Job2 $j
  Stop-Job2 $e
}

# ---- 40 requests at once to a slow engine (past its 32 in flight): every one is served; at most 32 reach the link ---
Section 'slow40' {
  $S4 = New-Place 'botS4' @($pool1.sid)
  1..40 | ForEach-Object { Set-Content "$($S4.far)\f$_.txt" "file $_" }
  $e = Start-Engine $S4 '' @('--deadline-ms', '10000')
  $pt = $S4.point
  $j = Start-Pool $pool1.cred 's40' "'ready'" "`$r = 1..40 | ForEach-Object -Parallel { try { [IO.File]::ReadAllText('$pt\f' + `$_ + '.txt').Trim() -eq ('file ' + `$_) } catch { `$false } } -ThrottleLimit 40; Probe 'reads' { 'served=' + @(`$r | Where-Object { `$_ }).Count + ' failed=' + @(`$r | Where-Object { -not `$_ }).Count }"
  Callers $S4 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  Ctl $S4 'slow 1000'
  Ctl $S4 'report'
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 120000) { Start-Sleep -Milliseconds 200 }
  Ctl $S4 'report'
  Start-Sleep -Milliseconds 500
  $max = @(Get-Content $S4.log | Where-Object { $_ -match '"event":"inflight"' } | ForEach-Object { if ($_ -match '"max":(\d+)') { [int]$matches[1] } }) | Select-Object -Last 1
  $r = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue) -join ' '
  Fact 'slow40' @{ reads = $r; ms = $sw.ElapsedMilliseconds; maxInFlightAtTheEngine = $max }
  Expect 'slow40: 40 requests at once all succeed' ($r -match 'served=40 failed=0')
  Expect 'slow40: at most 32 in flight on the link' ($null -ne $max -and $max -le 32 -and $max -gt 0)
  Ctl $S4 'slow 0'
  Stop-Job2 $j
  End-Engine $S4 $e
}

# ---- the ordinary heavy case on a slow engine (300 ms an answer): a folder of 200 small files in 4 subfolders, listed
# recursively and each file read (a recursive search: what bots do most) -------------------------------------------------
Section 'slow200' {
  $S2 = New-Place 'botS2' @($pool1.sid)
  foreach ($d in 1..4) { New-Item -ItemType Directory -Force -Path "$($S2.far)\d$d" | Out-Null; 1..50 | ForEach-Object { Set-Content "$($S2.far)\d$d\f$_.txt" "needle $d-$_" } }
  $e = Start-Engine $S2 '' @('--deadline-ms', '10000')
  $pt = $S2.point
  $j = Start-Pool $pool1.cred 's200' "'ready'" "Probe 'search' { `$sw = [Diagnostics.Stopwatch]::StartNew(); `$files = @(Get-ChildItem -LiteralPath '$pt' -Recurse -File -ErrorAction Stop); `$listMs = `$sw.ElapsedMilliseconds; `$hits = @(`$files | ForEach-Object -Parallel { (Select-String -LiteralPath `$_.FullName -Pattern 'needle' -SimpleMatch -ErrorAction Stop).Count } -ThrottleLimit 16 | Where-Object { `$_ -eq 1 }).Count; 'listed=' + `$files.Count + ' read=' + `$hits + ' listMs=' + `$listMs + ' totalMs=' + `$sw.ElapsedMilliseconds }"
  Callers $S2 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  Ctl $S2 'slow 300'
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 300000) { Start-Sleep -Milliseconds 500 }
  $r = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue) -join ' '
  Fact 'slow200' @{ search = $r; ms = $sw.ElapsedMilliseconds; busy = @(Get-Content $S2.log | Where-Object { $_ -match 'network is busy' } | Select-Object -Last 2) }
  Expect 'slow200: a folder of 200 small files is listed and each one read while the engine answers after 300 ms' ($r -match 'search=ok listed=200 read=200')
  Ctl $S2 'slow 0'
  Stop-Job2 $j
  End-Engine $S2 $e
}

# ---- a helper suspended with NO heartbeat: does WinFsp's own request timeout (80 s at the rows' deadline) complete a read
# blocked on it? ------------------------------------------------------------------------------------------------------
Section 'irpTimeout' {
  $IT = New-Place 'botIT' @($pool1.sid)
  Set-Content "$($IT.far)\seed.txt" 'seed-IT'
  $e = Start-Engine $IT
  $pt = $IT.point
  $j = Start-Pool $pool1.cred 'itA' "'ready'" "Probe 'blockedRead' { `$sw = [Diagnostics.Stopwatch]::StartNew(); try { [IO.File]::ReadAllText('$pt\seed.txt') | Out-Null; 'read' } catch { 'failed: ' + `$_.Exception.Message }; ' after ' + `$sw.ElapsedMilliseconds + ' ms' }"
  Callers $IT 1 @(Lease $pool1.sid $j.logon) | Out-Null
  $null = Step $j 'go1' 'ready.txt'
  $hp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount.exe' -and $_.CommandLine -like "*$pt*" } | Select-Object -First 1).ProcessId
  [void][Wm.Nt]::NtSuspendProcess((Get-Process -Id $hp).Handle)
  Set-Content -Path (Join-Path $j.dir 'go2') -Value 'go'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path (Join-Path $j.dir 'done.txt')) -and $sw.ElapsedMilliseconds -lt 100000) { Start-Sleep -Milliseconds 500 }
  Fact 'irpTimeout' @{ blockedRead = @(Get-Content (Join-Path $j.dir 'done.txt') -ErrorAction SilentlyContinue); waitedMs = $sw.ElapsedMilliseconds; helperAlive = [bool](Get-Process -Id $hp -ErrorAction SilentlyContinue) }
  [void][Wm.Nt]::NtResumeProcess((Get-Process -Id $hp).Handle)
  Stop-Job2 $j
  Stop-Job2 $e
}

# ---- change 9: the helper's process hardened; what WinFsp's installer did to Windows' network providers -------------
Section 'hardening' {
  $Z = New-Place 'botZ' @()
  $e = Start-Engine $Z
  $line = @(Get-Content $Z.log | Where-Object { $_ -match 'hardened:' }) -join ' '
  $hp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'moss-mount.exe' -and $_.CommandLine -like "*$($Z.point)*" } | Select-Object -First 1).ProcessId
  # The cmdlet's own names (its dynamic-code switch is BlockDynamicCode)...
  $mit = try { Get-ProcessMitigation -Id $hp | Select-Object @{n='dynamicCode';e={$_.DynamicCode.BlockDynamicCode}}, @{n='extensionPoints';e={$_.ExtensionPoint.DisableExtensionPoints}}, @{n='remoteImages';e={$_.ImageLoad.BlockRemoteImageLoads}}, @{n='lowLabelImages';e={$_.ImageLoad.BlockLowLabelImageLoads}}, @{n='strictHandles';e={$_.StrictHandle.Enable}} | ConvertTo-Json -Compress } catch { "unread: $($_.Exception.Message)" }
  # ...and the live process read with GetProcessMitigationPolicy (the counterpart of the call the helper makes): each
  # policy's flags word.
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class WmMit {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessMitigationPolicy(IntPtr p, int policy, out uint flags, IntPtr size);
  public static string Read(int pid) {
    IntPtr p = OpenProcess(0x400, false, pid); if (p == IntPtr.Zero) return "not opened " + Marshal.GetLastWin32Error();
    string o = "";
    foreach (var x in new[] { new { n = "dynamicCode", v = 2 }, new { n = "strictHandles", v = 3 }, new { n = "extensionPoints", v = 6 }, new { n = "fonts", v = 9 }, new { n = "imageLoad", v = 10 } }) {
      uint f; o += x.n + "=" + (GetProcessMitigationPolicy(p, x.v, out f, new IntPtr(4)) ? "0x" + f.ToString("x") : "err" + Marshal.GetLastWin32Error()) + " ";
    }
    return o.Trim();
  }
}
"@
  $live = [WmMit]::Read([int]$hp)
  Fact 'hardening' @{ helper = $line; cmdlet = $mit; liveProcess = $live; mounted = $e.mounted }
  Fact 'hardening.networkProviderOrder' ((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\NetworkProvider\Order' -ErrorAction SilentlyContinue).ProviderOrder)
  Expect 'hardening: the helper mounted, hardened, in a job of its own' ([bool]$e.mounted -and $line -match 'dynamic code off on' -and $line -match 'job: no child process')
  Expect 'hardening: the live process says so too' ($live -match 'dynamicCode=0x[0-9a-f]*[13579bdf]\b' -and $live -match 'extensionPoints=0x1' -and $live -match 'imageLoad=0x7')
  End-Engine $Z $e
}

Section 'end' {
  Ctl $PA 'end rows done'; Ctl $script:PB 'end rows done'
  Start-Sleep -Seconds 2
  Fact 'end.points' @{ A = (Test-Path -LiteralPath $PA.point); B = (Test-Path -LiteralPath $script:PB.point) }
  Fact 'end.logTailA' (Log $PA 6)
}

# WinFsp's own repair (the same installer, with the Developer feature added): what it does to the class value and the
# service's descriptor; the engine's check after it.
Section 'install.developer' { Fact 'install.developer' (Install-WinFsp 'F.Main,F.User,F.Developer') }
Section 'close.afterInstaller' {
  RunTask 'WM Class Get' 'close.afterInstaller.class'
  Fact 'close.afterInstaller.service' (SvcRegSddl)
  Fact 'close.afterInstaller.check' (Check)
}
Section 'R4.developer' {
  R4 'developer'
  $memfs = Find-Memfs
  $d = SrtCmd "`"$memfs`" -i -m C:\wmp\scratch\botB\memfs-by-pool & ping -n 6 127.0.0.1 >nul"
  Fact 'R4.developer.memfsAsPool' @{ exec = $d }
}
Section 'close.b' { LoadRow 'close.b' $byLauncher; & $launchctl stop memfs64 "wmrow$($script:places)" 2>&1 | Out-Null }
Section 'close.d' { LoadRow 'close.d' $byMemfs; Fact 'close.d.memfsWrites' (RunCmd "echo x>C:\wmp\memfs$($script:places - 1)\fs\x.txt && type C:\wmp\memfs$($script:places - 1)\fs\x.txt" $person.cred); Stop-Job2 $script:memfsJob }

# A WinFsp repair with the value in place (msiexec /fa: every file and key of the product written again).
Section 'close.repair' {
  $msi = Join-Path $env:RUNNER_TEMP "winfsp-$WinFspVersion.msi"
  $fa = Start-Process msiexec.exe -ArgumentList @('/fa', $msi, '/qn', '/norestart') -Wait -PassThru
  Fact 'close.repair.msiexec' $fa.ExitCode
  RunTask 'WM Class Get' 'close.repair.class'
  Fact 'close.repair.service' (SvcRegSddl)
  Fact 'close.repair.check' (Check)
}

# `sandbox remove`: the value put back byte for byte; then the controls of (b) and (d) without it; a second product works.
Section 'close.remove' {
  RunTask 'WM Class Remove' 'close.remove'
  Expect 'close.remove byte for byte' ((Get-Content -Raw "$state\WM Class Remove.out" -ErrorAction SilentlyContinue) -match 'back byte for byte: true')
  RunTask 'WM Class Get' 'close.remove.classNow'
  Fact 'close.remove.record' (Brief (Get-Content $record -Raw) 900)
}
Section 'close.ctl.b' { LoadRow 'close.ctl.b' $byLauncher; & $launchctl stop memfs64 "wmrow$($script:places)" 2>&1 | Out-Null }
Section 'close.ctl.d' { LoadRow 'close.ctl.d' $byMemfs; Fact 'close.ctl.d.memfsWrites' (RunCmd "echo x>C:\wmp\memfs$($script:places - 1)\fs\x.txt && type C:\wmp\memfs$($script:places - 1)\fs\x.txt" $person.cred); Stop-Job2 $script:memfsJob }

# Never over a value that is neither WinFsp's own nor ours: a foreign value (as another product or an administrator
# might set), then setup: refused, unchanged; then WinFsp's own put back.
Section 'close.foreign' {
  $fx = "$state\foreign.ps1"
  Set-Content -Path $fx -Value @'
$k = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties'
if (-not (Test-Path -LiteralPath $k)) { New-Item -Path $k -Force | Out-Null }
$sd = [Security.AccessControl.RawSecurityDescriptor]::new($args[0])
$b = New-Object byte[] $sd.BinaryLength; $sd.GetBinaryForm($b, 0)
Set-ItemProperty -LiteralPath $k -Name Security -Value $b -Type Binary
'@
  foreach ($x in @(@('WM Class Foreign', 'O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;WD)'), @('WM Class Default', 'O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)'))) {
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$fx`" `"$($x[1])`""
    Register-ScheduledTask -TaskName $x[0] -Action $action -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Force | Out-Null
  }
  Start-ScheduledTask -TaskName 'WM Class Foreign'; Start-Sleep -Seconds 4
  RunTask 'WM Class Get' 'close.foreign.before'
  Remove-Item -Force $record -ErrorAction SilentlyContinue
  RunTask 'WM Class Stamp' 'close.foreign.setup'
  Expect 'close.foreign refused' ((Get-Content -Raw "$state\WM Class Stamp.out" -ErrorAction SilentlyContinue) -match 'REFUSED')
  RunTask 'WM Class Get' 'close.foreign.after'
  Start-ScheduledTask -TaskName 'WM Class Default'; Start-Sleep -Seconds 4
  RunTask 'WM Class Get' 'close.foreign.defaultBack'
}
function SvcNow { (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name }
function SdShowNow { $n = SvcNow; "$n " + ((sc.exe sdshow $n 2>&1 | Out-String).Trim()) }
# The class value's bytes (base64), 'absent' or 'unread'; the task's row is printed, not returned.
function ClassB64([string]$k) { RunTask 'WM Class Get' $k | Out-Host; $o = Get-Content "$state\WM Class Get.out" -Raw -ErrorAction SilentlyContinue; if ($o -match '\(b64 ([^)]*)\)') { $matches[1] } elseif ($o -match 'class: absent') { 'absent' } else { 'unread' } }
# WinFsp installed after setup: its first load (by the person, with a bot's command racing raw opens) makes the devices
# with the deny from their first moment; the next check denies the new driver service through the repair task; then
# remove takes away what setup made (the value, and the keys setup created).
Section 'doors.installAfter' {
  $null = ClassB64 'doors.installAfter.classBeforeInstall'
  Fact 'doors.installAfter.install' (Install-WinFsp '')
  $script:launchctl = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'launchctl-x64.exe' | Select-Object -First 1).FullName
  $script:fsptool = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'fsptool-x64.exe' | Select-Object -First 1).FullName
  $script:svc = (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name
  $null = ClassB64 'doors.installAfter.classAfterInstall'
  LoadRow 'doors.afterSetupLoad' $byPersonMount
  $gate = Doors 'gate' $person.cred
  Fact 'doors.installAfter.gate' $gate
  Expect 'doors.installAfter: the new service denied by the repair, safe' ("$($gate.out)" -match 'answer.{0,4}:null')
  Fact 'doors.installAfter.remove' (Doors 'remove')
  $c = ClassB64 'doors.installAfter.classAfterRemove'
  $keys = @{ properties = (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties'); classKey = (Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}') }
  Fact 'doors.installAfter.keysAfterRemove' $keys
  Expect 'doors.installAfter: remove takes away what setup made' ($c -eq 'absent' -and -not $keys.properties)
  # The driver unloaded and loaded again: Windows makes the class key with WinFsp's own value, as on any computer.
  Unload 'doors.installAfter.unload'
  Fact 'doors.installAfter.reload' (RunCmd "`"$bin\moss-mount.exe`" --probe-create" $person.cred)
}
Section 'doors.before' {
  $script:sdBefore = SdShowNow
  $script:classBefore = ClassB64 'doors.before.class'
  Fact 'doors.before.service' $script:sdBefore
  Fact 'doors.before.gate' (Doors 'gate' $person.cred)
}
Section 'doors.setup' {
  Fact 'doors.setup' (Doors 'setup')
  Fact 'doors.setup.record' (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  Fact 'doors.setup.recordAsPerson' (RunCmd "type `"$doorPool\winfsp.json`"" $person.cred)
  Fact 'doors.setup.recordAsPool' (SrtCmd "type `"$doorPool\winfsp.json`"")
  Fact 'doors.setup.leftovers' @(Get-ChildItem $doorPool -Name)
  Fact 'doors.setup.taskGone' ((schtasks /query /tn "MOSS WinFsp Block $($person.sid)" 2>&1 | Out-String) -match 'cannot find|ERROR')
  Fact 'doors.setup.service' (SdShowNow)
  $null = ClassB64 'doors.setup.class'
  $gate = Doors 'gate' $person.cred
  Fact 'doors.setup.gate' $gate
  Expect 'doors.setup: safe' ("$($gate.out)" -match 'answer.{0,4}:null')
}
Section 'doors.loads' {
  LoadRow 'doors.loadA' $byPersonMount
  Fact 'doors.loadA.gate' (Doors 'gate' $person.cred)
  LoadRow 'doors.loadC' $byBoot
}
Section 'doors.remove' {
  Fact 'doors.remove' (Doors 'remove')
  $after = SdShowNow
  $cls = ClassB64 'doors.remove.class'
  Fact 'doors.remove.byteForByte' @{ service = ($after -eq $script:sdBefore); class = ($cls -eq $script:classBefore); classBefore = $script:classBefore; classAfter = $cls }
  Expect 'doors.remove byte for byte' (($after -eq $script:sdBefore) -and ($cls -eq $script:classBefore))
  Fact 'doors.remove.recordGone' (-not (Test-Path "$doorPool\winfsp.json"))
  Fact 'doors.remove.gate' (Doors 'gate' $person.cred)
}
Section 'doors.foreign' {
  $fx = "$state\foreign.ps1"
  Set-Content -Path $fx -Value @'
$k = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties'
if (-not (Test-Path -LiteralPath $k)) { New-Item -Path $k -Force | Out-Null }
$sd = [Security.AccessControl.RawSecurityDescriptor]::new($args[0])
$b = New-Object byte[] $sd.BinaryLength; $sd.GetBinaryForm($b, 0)
Set-ItemProperty -LiteralPath $k -Name Security -Value $b -Type Binary
'@
  foreach ($x in @(@('WM Class Foreign', 'O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;WD)'), @('WM Class Default', 'O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)'))) {
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$fx`" `"$($x[1])`""
    Register-ScheduledTask -TaskName $x[0] -Action $action -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Force | Out-Null
  }
  Start-ScheduledTask -TaskName 'WM Class Foreign'; Start-Sleep -Seconds 4
  $f0 = ClassB64 'doors.foreign.before'
  Fact 'doors.foreign.setup' (Doors 'setup')
  Fact 'doors.foreign.record' (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 600)
  $f1 = ClassB64 'doors.foreign.after'
  Fact 'doors.foreign.unchanged' ($f0 -eq $f1)
  Expect 'doors.foreign unchanged' ($f0 -eq $f1)
  Fact 'doors.foreign.serviceUnchanged' ((SdShowNow) -eq $script:sdBefore)
  Fact 'doors.foreign.gate' (Doors 'gate' $person.cred)
  Remove-Item -Force "$doorPool\winfsp.json" -ErrorAction SilentlyContinue
  Start-ScheduledTask -TaskName 'WM Class Default'; Start-Sleep -Seconds 4
  $null = ClassB64 'doors.foreign.defaultBack'
}
# A value whose entry Windows may grant by but the check can't judge (a conditional allow for anyone not an
# administrator): the kernel honours it (a pool raw open makes a volume); the check fails closed on it.
Section 'doors.callback' {
  $fx = "$state\foreign.ps1"
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$fx`" `"O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(XA;;GR;;;WD;(!(Member_of {SID(BA)})))`""
  Register-ScheduledTask -TaskName 'WM Class Callback' -Action $action -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Force | Out-Null
  Start-ScheduledTask -TaskName 'WM Class Callback'; Start-Sleep -Seconds 4
  $null = ClassB64 'doors.callback.class'
  Unload 'doors.callback.unload'
  $c = Wait-Limited (Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "`"$bin\moss-mount.exe`" --check-devices $G --load --member ${P}:$PS") $person.cred) 30 2500
  Fact 'doors.callback.check' @{ rc = $c.rc; out = $c.out }
  $raw = SrtCmd "`"$bin\moss-mount.exe`" --probe-raw"
  Fact 'doors.callback.poolRaw' $raw
  Expect 'doors.callback: the check fails closed on an entry it can''t judge' ($c.rc -ne 0 -and "$($c.out)" -match "can't be judged")
  Start-ScheduledTask -TaskName 'WM Class Default'; Start-Sleep -Seconds 4
  Unload 'doors.callback.unloadAgain'
  $null = ClassB64 'doors.callback.defaultBack'
}
# A foreign allow BEFORE MOSS's deny naming another local group the pool account is in: the walk over the well-known
# groups can't see it; the real access check (Authz, every group the account is in) does, and the check fails closed.
Section 'doors.authz' {
  net localgroup wm-other /add 2>&1 | Out-Null
  net localgroup wm-other $P /add 2>&1 | Out-Null
  $other = (New-Object System.Security.Principal.NTAccount('wm-other')).Translate([System.Security.Principal.SecurityIdentifier]).Value
  $fx = "$state\foreign.ps1"
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$fx`" `"O:SYG:SYD:P(A;;FA;;;$other)(D;;FA;;;$G)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)`""
  Register-ScheduledTask -TaskName 'WM Class Other' -Action $action -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Force | Out-Null
  Start-ScheduledTask -TaskName 'WM Class Other'; Start-Sleep -Seconds 4
  $null = ClassB64 'doors.authz.class'
  Unload 'doors.authz.unload'
  $c = Wait-Limited (Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "`"$bin\moss-mount.exe`" --check-devices $G --load --member ${P}:$PS") $person.cred) 30 3000
  Fact 'doors.authz.check' @{ rc = $c.rc; out = $c.out }
  $raw = SrtCmd "`"$bin\moss-mount.exe`" --probe-raw"
  Fact 'doors.authz.poolRaw' $raw
  Expect 'doors.authz: an allow for another group the pool account is in, before the deny, fails the check' ($c.rc -ne 0 -and "$($c.out)" -match 'may open WinFsp.s device')
  Start-ScheduledTask -TaskName 'WM Class Default'; Start-Sleep -Seconds 4
  Unload 'doors.authz.unloadAgain'
  net localgroup wm-other /delete 2>&1 | Out-Null
}
# WinFsp removed and installed again (its driver service gets a new name): the check fails closed until setup runs again.
Section 'doors.reinstall' {
  Fact 'doors.reinstall.setup' (Doors 'setup')
  # What the setup left in its record (missing, unreadable or another `after` show here when a setup is cut off).
  $recText = Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue
  Fact 'doors.reinstall.record' $(if ($null -eq $recText) { 'missing' } else { Brief $recText 1500 })
  Unload 'doors.reinstall.unload'
  $msi = Join-Path $env:RUNNER_TEMP "winfsp-$WinFspVersion.msi"
  $u = Start-Process msiexec.exe -ArgumentList @('/x', $msi, '/qn', '/norestart') -Wait -PassThru
  Start-Sleep -Seconds 2
  Fact 'doors.reinstall.uninstall' @{ exit = $u.ExitCode; driverServices = @(Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | ForEach-Object { $_.Name }) }
  $null = ClassB64 'doors.reinstall.classAfterUninstall'
  Fact 'doors.reinstall.install' (Install-WinFsp '')
  $script:svc = (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name
  Fact 'doors.reinstall.service' (SdShowNow)
  $gate = Doors 'gate' $person.cred
  Fact 'doors.reinstall.gate' $gate
  Expect 'doors.reinstall: healed by the repair task' ("$($gate.out)" -match 'answer.{0,4}:null' -and "$($gate.out)" -match 'repaired.{0,4}:true')
  Fact 'doors.reinstall.setupAgain' (Doors 'setup')
  Fact 'doors.reinstall.gateAfter' (Doors 'gate' $person.cred)
  Fact 'doors.reinstall.poolRaw' (SrtCmd "`"$bin\moss-mount.exe`" --probe-raw")
}
# The sandbox group made again (a new SID): the check says so; setup again names the new group, keeping what was there
# before MOSS; remove puts that back.
Section 'doors.group' {
  $c0 = ClassB64 'doors.group.classBefore'
  net localgroup sandbox-runtime-users /delete 2>&1 | Out-Null
  net localgroup sandbox-runtime-users /add 2>&1 | Out-Null
  net localgroup sandbox-runtime-users $P /add 2>&1 | Out-Null
  $G2 = (New-Object System.Security.Principal.NTAccount('sandbox-runtime-users')).Translate([System.Security.Principal.SecurityIdentifier]).Value
  Fact 'doors.group.newSid' @{ old = $G; new = $G2 }
  Fact 'doors.group.gate' (Doors 'gate' $person.cred)
  Fact 'doors.group.setupAgain' (Doors 'setup')
  Fact 'doors.group.record' (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  $prevB64 = try { $rec = (Get-Content "$doorPool\winfsp.json" -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json; if ($null -eq $rec.class.previous) { 'absent' } else { $rec.class.previous } } catch { 'unread' }
  $null = ClassB64 'doors.group.class'
  Fact 'doors.group.service' (SdShowNow)
  Fact 'doors.group.gateAfter' (Doors 'gate' $person.cred)
  Fact 'doors.group.remove' (Doors 'remove')
  $c1 = ClassB64 'doors.group.classAfterRemove'
  Fact 'doors.group.byteForByte' @{ class = ($c1 -eq $prevB64); recordedPrevious = $prevB64; now = $c1; service = ((SdShowNow) -match '\(D;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;') -eq $false }
}
# A setup cut off after its record was saved (the SYSTEM task ended with no final save): the record reads `pending` and
# the class holds what the cut-off left. Each row starts from the state such a setup leaves, made by the real setup and
# then the record put back to `pending` (the repair task, which only a finished setup registers, taken away), and ends
# with remove.
function DoorRec { try { (Get-Content -Raw "$doorPool\winfsp.json").TrimStart([char]0xFEFF) | ConvertFrom-Json } catch { $null } }
function RepairTaskName { "MOSS WinFsp Repair $($person.sid)" }
function RepairTaskThere { -not ((schtasks /query /tn (RepairTaskName) 2>&1 | Out-String) -match 'cannot find|ERROR') }
# The record as a cut-off setup leaves it: everything it had saved first, not finished.
function PutPending($r) {
  $r.outcome = 'pending'; $r.done = $false; $r.devices = @()
  if ($r.PSObject.Properties['reason']) { $r.PSObject.Properties.Remove('reason') }
  ($r | ConvertTo-Json -Compress -Depth 6) | Set-Content -LiteralPath "$doorPool\winfsp.json" -Encoding UTF8
}
function DropRepairTask {
  schtasks /delete /f /tn (RepairTaskName) 2>&1 | Out-Null
  Remove-Item -Force "$doorPool\winfsp-repair.ps1", "$doorPool\winfsp-repair.json" -ErrorAction SilentlyContinue
}
# Nothing of setup's anywhere, WinFsp's own value on the class: returns its bytes.
function CutBase([string]$k) {
  Fact "$k.clean" (Doors 'remove') | Out-Host
  Start-ScheduledTask -TaskName 'WM Class Default'; Start-Sleep -Seconds 4
  ClassB64 "$k.classDefault"
}
Section 'doors.cutoff.setup' {
  $k = 'doors.cutoff.setup'
  $c0 = CutBase $k
  $sd0 = SdShowNow
  Fact "$k.first" (Doors 'setup')
  $first = DoorRec
  $cStamped = ClassB64 "$k.classStamped"
  PutPending $first
  DropRepairTask
  Fact "$k.pending" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  $again = Doors 'setup'
  Fact "$k.again" $again
  $rec = DoorRec
  Fact "$k.record" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  $cNow = ClassB64 "$k.classAfter"
  $gate = Doors 'gate' $person.cred
  Fact "$k.gate" $gate
  Expect 'doors.cutoff: a setup cut off after its record was saved is finished by the next setup' (("$($again.out)" -match '"ok":true') -and $rec.outcome -eq 'stamped' -and $rec.done -eq $true -and ($rec.class.previous -ceq $first.class.previous) -and ($cNow -ceq $cStamped) -and (RepairTaskThere) -and ("$($gate.out)" -match 'answer.{0,4}:null'))
  Fact "$k.remove" (Doors 'remove')
  $c1 = ClassB64 "$k.classBack"
  Expect 'doors.cutoff: remove after the finished setup puts the class back byte for byte' (($c1 -ceq $c0) -and ((SdShowNow) -ceq $sd0))
}
Section 'doors.cutoff.remove' {
  $k = 'doors.cutoff.remove'
  $c0 = CutBase $k
  $sd0 = SdShowNow
  Fact "$k.first" (Doors 'setup')
  $first = DoorRec
  $cStamped = ClassB64 "$k.classStamped"
  PutPending $first
  DropRepairTask
  Fact "$k.pending" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  $rm = Doors 'remove'
  Fact "$k.remove" $rm
  $c1 = ClassB64 "$k.classBack"
  Fact "$k.service" (SdShowNow)
  Expect "doors.cutoff: sandbox remove puts WinFsp's class back from a record a cut-off setup left" (("$($rm.out)" -match '"ok":true') -and ($c1 -ceq $c0) -and ((SdShowNow) -ceq $sd0) -and (-not (Test-Path "$doorPool\winfsp.json")))
}
# The record was saved and the class not yet changed: the class holds WinFsp's own value, the record names the change.
Section 'doors.cutoff.before' {
  $k = 'doors.cutoff.before'
  $c0 = CutBase $k
  $sd0 = SdShowNow
  Fact "$k.first" (Doors 'setup')
  $saved = DoorRec
  $cStamped = ClassB64 "$k.classStamped"
  Fact "$k.putBack" (Doors 'remove')
  PutPending $saved
  Fact "$k.pending" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  $rm = Doors 'remove'
  Fact "$k.remove" $rm
  $c1 = ClassB64 "$k.classAfterRemove"
  Expect 'doors.cutoff: remove from a record whose change was never made leaves the class as it is' (("$($rm.out)" -match '"ok":true') -and ($c1 -ceq $c0) -and ((SdShowNow) -ceq $sd0) -and (-not (Test-Path "$doorPool\winfsp.json")))
  PutPending $saved
  $again = Doors 'setup'
  Fact "$k.again" $again
  $rec = DoorRec
  $cNow = ClassB64 "$k.classAfter"
  Expect 'doors.cutoff: a setup cut off before the class was changed is finished by the next setup' (("$($again.out)" -match '"ok":true') -and $rec.outcome -eq 'stamped' -and $rec.done -eq $true -and ($rec.class.previous -ceq $saved.class.previous) -and ($cNow -ceq $cStamped) -and (RepairTaskThere))
  Fact "$k.removeEnd" (Doors 'remove')
  $c2 = ClassB64 "$k.classBack"
  Expect 'doors.cutoff: remove after that setup puts the class back byte for byte' (($c2 -ceq $c0) -and ((SdShowNow) -ceq $sd0))
}
# The standing repair task with a record a later, cut-off setup left (its deny is on the class): the driver service
# that lost its deny gets it back.
Section 'doors.cutoff.repair' {
  $k = 'doors.cutoff.repair'
  # The sandbox group as it is now (doors.group made it again with a new SID).
  $Gnow = (New-Object System.Security.Principal.NTAccount('sandbox-runtime-users')).Translate([System.Security.Principal.SecurityIdentifier]).Value
  $c0 = CutBase $k
  $sd0 = SdShowNow
  Fact "$k.first" (Doors 'setup')
  $first = DoorRec
  Expect 'doors.cutoff.repair: the repair task is there' (RepairTaskThere)
  PutPending $first
  # The driver service as WinFsp makes it (no deny of ours): what a reinstall leaves.
  $svcName = SvcNow
  $plain = (($first.services | Where-Object { $_.name -eq $svcName } | Select-Object -First 1).previous -split 'S:')[0]
  sc.exe sdset $svcName $plain | Out-Null
  Fact "$k.serviceLost" (SdShowNow)
  Remove-Item -Force "$doorPool\winfsp-repair.json" -ErrorAction SilentlyContinue
  Start-ScheduledTask -TaskName (RepairTaskName)
  for ($i = 0; $i -lt 60 -and -not (Test-Path "$doorPool\winfsp-repair.json"); $i++) { Start-Sleep -Seconds 1 }
  Fact "$k.status" (Brief (Get-Content "$doorPool\winfsp-repair.json" -Raw -ErrorAction SilentlyContinue) 600)
  $svcNow = SdShowNow
  Fact "$k.service" $svcNow
  $rec = DoorRec
  $gate = Doors 'gate' $person.cred
  Fact "$k.gate" $gate
  Expect 'doors.cutoff: the repair task finishes a record a cut-off setup left' (($svcNow -match "\(D;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;$([regex]::Escape($Gnow))\)") -and $rec.outcome -eq 'stamped' -and ("$($gate.out)" -match 'answer.{0,4}:null'))
  Fact "$k.remove" (Doors 'remove')
  $c1 = ClassB64 "$k.classBack"
  Expect 'doors.cutoff.repair: remove puts everything back' (($c1 -ceq $c0) -and ((SdShowNow) -ceq $sd0))
}
# MOSS's deny on WinFsp's class with the record gone: the class value deleted as SYSTEM (one task, run once) still lets
# setup run, and remove then leaves the class as it was (no value).
Section 'doors.cutoff.byhand' {
  $k = 'doors.cutoff.byhand'
  $c0 = CutBase $k
  Fact "$k.first" (Doors 'setup')
  $cStamped = ClassB64 "$k.classStamped"
  Remove-Item -Force "$doorPool\winfsp.json"
  DropRepairTask
  $key = 'HKLM\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties'
  $tn = 'WM Class Delete By Hand'
  schtasks /create /f /tn $tn /sc once /st 00:00 /ru SYSTEM /rl HIGHEST /tr "reg delete $key /v Security /f" | Out-Null
  schtasks /run /tn $tn | Out-Null
  Start-Sleep -Seconds 5
  schtasks /delete /f /tn $tn 2>&1 | Out-Null
  $cGone = ClassB64 "$k.classDeleted"
  $again = Doors 'setup'
  Fact "$k.again" $again
  Fact "$k.record" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  Expect 'doors.cutoff: with MOSS''s deny on the class and no record, deleting the class value as SYSTEM lets setup run again' (($cGone -ceq 'absent') -and ("$($again.out)" -match '"ok":true') -and ((DoorRec).outcome -eq 'stamped'))
  Fact "$k.remove" (Doors 'remove')
  $cEnd = ClassB64 "$k.classBack"
  Expect 'doors.cutoff: remove after the by-hand deletion leaves the class as it was (no value)' ($cEnd -ceq 'absent')
}
# MOSS's own deny on WinFsp's class and no usable record (gone, or empty): setup takes its deny out, finds exactly WinFsp's
# own value left, records that as what was before, and goes on as a normal setup; remove puts WinFsp's own back.
function ClassSet([string]$sddl) {
  $fx = "$state\class-set.ps1"
  Set-Content -Path $fx -Value @'
$k = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties'
if (-not (Test-Path -LiteralPath $k)) { New-Item -Path $k -Force | Out-Null }
$sd = [Security.AccessControl.RawSecurityDescriptor]::new($args[0])
$b = New-Object byte[] $sd.BinaryLength; $sd.GetBinaryForm($b, 0)
Set-ItemProperty -LiteralPath $k -Name Security -Value $b -Type Binary
'@
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$fx`" `"$sddl`""
  Register-ScheduledTask -TaskName 'WM Class Set' -Action $action -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Force | Out-Null
  Start-ScheduledTask -TaskName 'WM Class Set'; Start-Sleep -Seconds 5
  Unregister-ScheduledTask -TaskName 'WM Class Set' -Confirm:$false -ErrorAction SilentlyContinue
}
Section 'doors.adopt.record' {
  $k = 'doors.adopt.record'
  $c0 = CutBase $k
  $sd0 = SdShowNow
  foreach ($how in @('gone', 'empty')) {
    Fact "$k.$how.first" (Doors 'setup')
    $cStamped = ClassB64 "$k.$how.classStamped"
    if ($how -eq 'gone') { Remove-Item -Force "$doorPool\winfsp.json" } else { Set-Content -LiteralPath "$doorPool\winfsp.json" -Value '' -NoNewline }
    DropRepairTask
    $again = Doors 'setup'
    Fact "$k.$how.again" $again
    $rec = DoorRec
    Fact "$k.$how.record" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
    $cNow = ClassB64 "$k.$how.classAfter"
    $gate = Doors 'gate' $person.cred
    Fact "$k.$how.gate" $gate
    Expect "doors.adopt: setup finishes when MOSS's own deny is on the class and its record is $how" (("$($again.out)" -match '"ok":true') -and $rec.outcome -eq 'stamped' -and $rec.done -eq $true -and ($rec.adopted -eq $true) -and ($rec.class.previous -ceq $c0) -and ($rec.class.keyExisted -eq $true) -and ($rec.class.classKeyExisted -eq $true) -and ($cNow -ceq $cStamped) -and (RepairTaskThere) -and ("$($gate.out)" -match 'answer.{0,4}:null'))
    Fact "$k.$how.remove" (Doors 'remove')
    $c1 = ClassB64 "$k.$how.classBack"
    Expect "doors.adopt: remove after that setup puts WinFsp's own value back ($how)" (($c1 -ceq $c0) -and ((SdShowNow) -ceq $sd0) -and (-not (Test-Path "$doorPool\winfsp.json")))
  }
}
# The class holds more than WinFsp's own and MOSS's deny (another entry beside it): with no record setup refuses and
# changes nothing.
Section 'doors.adopt.more' {
  $k = 'doors.adopt.more'
  $c0 = CutBase $k
  $sd0 = SdShowNow
  Fact "$k.first" (Doors 'setup')
  $Gnow = (New-Object System.Security.Principal.NTAccount('sandbox-runtime-users')).Translate([System.Security.Principal.SecurityIdentifier]).Value
  $sdStamped = SdShowNow
  # Two values that hold MOSS's deny with no record: another entry beside it, and a different owner and group.
  foreach ($v in @(@('entry', "O:SYG:SYD:P(D;;FA;;;$Gnow)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)(A;;GR;;;BU)", 'foreign'), @('owner', "O:BAG:BAD:P(D;;FA;;;$Gnow)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;WD)", 'unrecorded'))) {
    $n = $v[0]
    Remove-Item -Force "$doorPool\winfsp.json" -ErrorAction SilentlyContinue
    DropRepairTask
    ClassSet $v[1]
    $cMore = ClassB64 "$k.$n.class"
    $again = Doors 'setup'
    Fact "$k.$n.again" $again
    Fact "$k.$n.record" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 600)
    $cAfter = ClassB64 "$k.$n.classAfter"
    Expect "doors.adopt: setup still refuses when the class holds more than WinFsp's own plus MOSS's deny ($n), and changes nothing" (("$($again.out)" -match '"ok":false') -and ((DoorRec).outcome -eq $v[2]) -and ($cAfter -ceq $cMore) -and ((SdShowNow) -ceq $sdStamped) -and (-not (RepairTaskThere)))
  }
  # Clean up: WinFsp's own value and the service as they were.
  Remove-Item -Force "$doorPool\winfsp.json" -ErrorAction SilentlyContinue
  Start-ScheduledTask -TaskName 'WM Class Default'; Start-Sleep -Seconds 4
  sc.exe sdset (SvcNow) ($sd0 -replace '^\S+ ', '') | Out-Null
  $cEnd = ClassB64 "$k.classEnd"
  Expect 'doors.adopt: the row cleaned up WinFsp''s class and service' (($cEnd -ceq $c0) -and ((SdShowNow) -ceq $sd0))
}
# A setup whose script fails late (here after its record was saved: the last save of the record is made to throw, in a
# harness that wraps the real script) says why at once, with the reason, and remove still puts everything back.
Section 'doors.silence.late' {
  $k = 'doors.silence.late'
  $c0 = CutBase $k
  $sd0 = SdShowNow
  $repo = (Resolve-Path "$PSScriptRoot/../../../..").Path -replace '\\', '/'
  Set-Content -LiteralPath "$bin\late.ts" -Encoding utf8 -Value @"
import { winfspCliStep, winfspEditScript } from "$repo/packages/core/src/fence/win-winfsp.ts";
const arg = (k: string): string => { const i = process.argv.indexOf(k); return process.argv[i + 1]!; };
const run = async (argv: readonly string[], timeoutMs?: number): Promise<{ code: number; out: string }> => {
  const p = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const timer = timeoutMs === undefined ? null : setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  if (timer !== null) clearTimeout(timer);
  return { code, out: o + e };
};
const anchor = "`$rec.done = `$true; Save `$recordPath `$rec; `$recFinal = `$true";
const t0 = Date.now();
const r = await winfspCliStep("add", {
  run, poolDir: arg("--pool"), ownerSid: arg("--owner"), systemRoot: process.env.SystemRoot ?? "C:\\Windows",
  editScript: (o) => {
    const s = winfspEditScript(o);
    if (!s.includes(anchor)) throw new Error("the script's last save is not where the row expects it");
    return s.split(anchor).join("throw 'the record could not be saved (made to fail by the row)'");
  },
});
console.log(JSON.stringify({ ...r, ms: Date.now() - t0 }));
"@
  $b = & bun build "$bin\late.ts" --target bun --outfile "$bin\late.js" 2>&1
  Fact "$k.build" @{ rc = $LASTEXITCODE; out = (Brief $b 300) }
  $o = & "$bin\bun.exe" "$bin\late.js" --pool $doorPool --owner "$($person.sid)" 2>&1
  $res = Brief $o 2500
  Fact "$k.setup" $res
  $rec = DoorRec
  Fact "$k.record" (Brief (Get-Content "$doorPool\winfsp.json" -Raw -ErrorAction SilentlyContinue) 1500)
  $ms = if ("$res" -match '"ms":(\d+)') { [int]$matches[1] } else { 999999 }
  Expect 'doors.silence: a setup whose script fails late says why' (("$res" -match '"ok":false') -and ("$res" -match 'the setup failed: the record could not be saved \(made to fail by the row\)') -and ("$res" -notmatch 'no result in') -and $ms -lt 100000 -and $rec.outcome -eq 'failed' -and $rec.done -eq $true -and ($rec.reason -match 'made to fail by the row'))
  Fact "$k.remove" (Doors 'remove')
  $c1 = ClassB64 "$k.classBack"
  Fact "$k.afterRemove" @{ class = ($c1 -ceq $c0); service = ((SdShowNow) -ceq $sd0); recordGone = (-not (Test-Path "$doorPool\winfsp.json")); serviceNow = (SdShowNow); serviceBefore = $sd0 }
  Expect 'doors.silence: remove after that failed setup puts everything back' (($c1 -ceq $c0) -and ((SdShowNow) -ceq $sd0) -and (-not (Test-Path "$doorPool\winfsp.json")))
  Fact "$k.again" (Doors 'setup')
  Expect 'doors.silence: setup run again after the failure finishes' ((DoorRec).outcome -eq 'stamped')
  Fact "$k.removeEnd" (Doors 'remove')
  $c2 = ClassB64 "$k.classEnd"
  Fact "$k.afterRemoveEnd" @{ class = ($c2 -ceq $c0); service = ((SdShowNow) -ceq $sd0) }
  Expect 'doors.silence: and remove puts the class back again' (($c2 -ceq $c0) -and ((SdShowNow) -ceq $sd0))
}
# What `schtasks /Delete /F` does to a task instance that is still running, and what `/End` does.
Section 'doors.silence.task' {
  $k = 'doors.silence.task'
  $tn = 'WM Running Task'
  $tag = [guid]::NewGuid().ToString('N').Substring(0, 8)
  function MarkedPids([string]$mark) { @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object { $_.CommandLine -like "*$mark*" } | ForEach-Object { $_.ProcessId }) }
  function RunningTask([string]$mark) {
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -NonInteractive -Command `"Start-Sleep -Seconds 120 # $mark`""
    Register-ScheduledTask -TaskName $tn -Action $action -Principal (New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest) -Force | Out-Null
    schtasks /Run /TN $tn | Out-Null
    Start-Sleep -Seconds 4
  }
  $m1 = "moss-delete-$tag"; $m2 = "moss-end-$tag"
  RunningTask $m1
  $running = @(MarkedPids $m1).Count -gt 0
  $del = (schtasks /Delete /F /TN $tn 2>&1 | Out-String)
  Start-Sleep -Seconds 3
  $afterDelete = @(MarkedPids $m1).Count -gt 0
  Fact "$k.delete" @{ runningBefore = $running; out = (Brief $del 200); aliveAfterDelete = $afterDelete }
  foreach ($id in @(MarkedPids $m1)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  RunningTask $m2
  $running2 = @(MarkedPids $m2).Count -gt 0
  $end = (schtasks /End /TN $tn 2>&1 | Out-String)
  Start-Sleep -Seconds 3
  $afterEnd = @(MarkedPids $m2).Count -gt 0
  schtasks /Delete /F /TN $tn 2>&1 | Out-Null
  foreach ($id in @(MarkedPids $m2)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  Fact "$k.end" @{ runningBefore = $running2; out = (Brief $end 200); aliveAfterEnd = $afterEnd }
  Expect 'doors.silence: /End stops a task instance that is still running' ($running2 -and -not $afterEnd)
}
# A WinFsp installed in a folder of its own and with no install record of its own (as a product that bundles WinFsp
# might leave it): found by its driver service; before setup every command is refused; setup denies it; a load raced
# by a bot's command has no window; a pool raw open is refused.
Section 'custom' {
  # (PowerShell's names ignore case: never `$p` here, which would hide the pool account `$P`.)
  New-Item -ItemType Directory -Force -Path $doorPool | Out-Null
  icacls $doorPool /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($person.sid):(RX)" | Out-Null
  $inst = Install-WinFsp '' 'INSTALLDIR=C:\Tools\BundledFs\'
  $script:fsptool = (Get-ChildItem 'C:\Tools\BundledFs' -Recurse -Filter 'fsptool-x64.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
  $script:svc = (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name
  Remove-Item -Recurse -Force 'HKLM:\SOFTWARE\WOW6432Node\WinFsp' -ErrorAction SilentlyContinue
  Fact 'custom.install' @{ exit = $inst.exitCode; folder = (Test-Path 'C:\Tools\BundledFs'); defaultFolder = (Test-Path 'C:\Program Files (x86)\WinFsp'); record = (Test-Path 'HKLM:\SOFTWARE\WOW6432Node\WinFsp'); service = $script:svc; fsptool = $script:fsptool }
  $gate = Doors 'gate' $person.cred
  Fact 'custom.gateBeforeSetup' $gate
  Expect 'custom: found by its driver service and refused before setup' ("$($gate.out)" -notmatch 'answer.{0,4}:null')
  Fact 'custom.setup' (Doors 'setup')
  $gate = Doors 'gate' $person.cred
  Fact 'custom.gate' $gate
  Expect 'custom: safe after setup' ("$($gate.out)" -match 'answer.{0,4}:null')
  # (The person's own mount needs WinFsp's install record to find its DLL, which this install hasn't: not asked here.)
  LoadRow 'custom.load' $byBoot -NoMount
  Fact 'custom.remove' (Doors 'remove')
}

Fact 'expect.failed' @($script:failed)
if ($script:failed.Count -gt 0) { exit 1 }
exit 0
