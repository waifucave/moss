# The WinFsp mount probe through MOSS's Windows fence (spikes/wm-win-mount/README.md): pool commands launched by the
# patched srt-win exactly as the engine launches them (`exec --quiet --user <pool> --write-restricted-token`, a write
# root held by a session, per-exec deny stamps), against a memfs volume mounted at a directory in the bot's scratch.
# The runner stands for the engine here (it hosts memfs and calls srt-win), elevated, where the product's engine is
# the person's standard account; fence-unrelated host facts are probe.ps1's.
. "$PSScriptRoot/lib.ps1"
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
icacls $Shared /grant '*S-1-1-0:(OI)(CI)RX' | Out-Null

Section 'build' {
  Push-Location $root
  & powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-srt-win.ps1 2>&1 | Select-Object -Last 3 | ForEach-Object { Write-Output "  $_" }
  Pop-Location
  Fact 'build.srtWin' @{ exists = (Test-Path "$root\vendor\srt-win\srt-win.exe") }
}
$Srt = "$root\vendor\srt-win\srt-win.exe"
if (-not (Test-Path $Srt)) { Fact 'abort' 'no srt-win'; exit 1 }

$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$P1 = 'moss-sb-0a0b0c-1'; $P2 = 'moss-sb-0a0b0c-2'
Section 'pool' {
  foreach ($p in $P1, $P2) {
    $out = & $Srt install --sandbox-user $p --sublayer-guid ([guid]::NewGuid().ToString().ToUpper()) --owner-sid $me 2>&1
    Fact "pool.install.$p" @{ rc = $LASTEXITCODE; out = (Brief $out 300) }
  }
}
$S1 = (New-Object System.Security.Principal.NTAccount($P1)).Translate([System.Security.Principal.SecurityIdentifier]).Value
$S2 = (New-Object System.Security.Principal.NTAccount($P2)).Translate([System.Security.Principal.SecurityIdentifier]).Value
# `acl grant --persistent` takes the machine-wide record's sandbox user (the engine reads it from the registry too): the
# grant is the sandbox group's, so every pool account's, and a root's capability SID is what a command's token carries.
$GS = (Get-ItemProperty 'HKLM:\SOFTWARE\sandbox-runtime' -ErrorAction SilentlyContinue).SandboxUserSid
Fact 'pool.sids' @{ p1 = $S1; p2 = $S2; grantSid = $GS; groups = (Brief (net user $P1 | Select-String -Pattern 'Local Group') 200) }

Section 'install' { Fact 'install.core' (Install-WinFsp '') }
$launchctl = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'launchctl-x64.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
# With the Core feature only: what WinFsp's launcher (LocalSystem) does for a pool command.
Section 'coreLauncher' {
  $f = Join-Path $Shared 'core-launch.cmd'
  Set-Content -Path $f -Encoding ascii -Value @('@echo off', "`"$launchctl`" list", "`"$launchctl`" start memfs64 wmc \wmcore\share Q:", "`"$launchctl`" getinfo memfs64 wmc")
  $o = & $Srt exec --quiet --user $P1 --write-restricted-token -- "$env:SystemRoot\System32\cmd.exe" /d /c $f 2>&1
  Fact 'coreLauncher.pool1' @{ rc = $LASTEXITCODE; out = (Brief $o 400); runnerSees = (RunCmd 'dir \\wmcore\share' $null 10) }
}
Section 'installDev' { Fact 'install.developer' (Install-WinFsp 'F.Main,F.User,F.Developer') }
$memfs = Find-Memfs

# A pool command: the command line goes into a .cmd file (srt-win re-quotes argv; a file keeps `&&` and quotes intact).
function SrtExec([string]$user, [string[]]$extra, [string]$cmd, [int]$t = 90) {
  $f = Join-Path $Shared ('x-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.cmd')
  Set-Content -Path $f -Encoding ascii -Value @('@echo off', $cmd)
  $argv = @('exec', '--quiet', '--user', $user, '--write-restricted-token') + $extra + @('--', "$env:SystemRoot\System32\cmd.exe", '/d', '/c', $f)
  Wait-Limited (Start-Limited $Srt $argv) $t
}
function SrtStart([string]$user, [string[]]$extra, [string]$cmd) {
  $f = Join-Path $Shared ('x-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.cmd')
  Set-Content -Path $f -Encoding ascii -Value @('@echo off', $cmd)
  Start-Limited $Srt (@('exec', '--quiet', '--user', $user, '--write-restricted-token') + $extra + @('--', "$env:SystemRoot\System32\cmd.exe", '/d', '/c', $f))
}
function Grant([string[]]$write, [string[]]$read = @()) {
  $doc = @{ read = @($read); write = @($write) } | ConvertTo-Json -Compress
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $out = $doc | & $Srt acl grant --holder-pid $PID --sandbox-user-sid $GS --persistent 2>&1
  return @{ rc = $LASTEXITCODE; ms = $sw.ElapsedMilliseconds; out = (Brief $out 300) }
}

$scratch = 'C:\wmf\scratch\bot'
New-Item -ItemType Directory -Force -Path "$scratch\home" | Out-Null
$wr = @('--write-root', $scratch, '--held-by', "$PID")
Section 'grant' { Fact 'grant.scratch' (Grant @($scratch)) }

$rw = "$scratch\home\Studio"; $ro = "$scratch\home\Ro"
$m1 = Start-Memfs $memfs $rw "O:SYG:SYD:P(A;OICI;0x1301ff;;;$S1)(A;OICI;FA;;;BA)"
$m2 = Start-Memfs $memfs $ro "O:SYG:SYD:P(A;OICI;FRFX;;;$S1)(A;OICI;FA;;;BA)"
Fact 'mounts' @{ rw = $m1.mounted; ro = $m2.mounted; rwOut = (Job-Out $m1) }
foreach ($d in $rw, $ro) { Set-Content "$d\seed.txt" 'seed'; Set-Content "$d\secret.txt" 'secret' }

# ---- 4. a pool command through the mount ----------------------------------------------------------------------------
Section 'exec' {
  Fact 'exec.control.scratchWrite' (SrtExec $P1 $wr "echo c>$scratch\c.txt && type $scratch\c.txt")
  Fact 'exec.p1.rw.readWrite' (SrtExec $P1 $wr "type $rw\seed.txt && echo w1>$rw\w1.txt && type $rw\w1.txt && dir /b $rw")
  Fact 'exec.p1.rw.noWriteRoot' (SrtExec $P1 @() "echo w2>$rw\w2.txt && type $rw\w2.txt")
  Fact 'exec.p1.ro.read' (SrtExec $P1 $wr "type $ro\seed.txt")
  Fact 'exec.p1.ro.write' (SrtExec $P1 $wr "echo x>$ro\w.txt")
  Fact 'exec.p1.ro.delete' (SrtExec $P1 $wr "del $ro\seed.txt & if exist $ro\seed.txt (echo still-there) else (echo gone)")
  Fact 'exec.p2.rw.read' (SrtExec $P2 @() "type $rw\seed.txt")
  Fact 'exec.p2.rw.list' (SrtExec $P2 @() "dir /b $rw")
  Fact 'exec.p1.writeDacOwnFile' (SrtExec $P1 $wr "icacls $rw\w1.txt /grant *S-1-1-0:F")
  Fact 'exec.p1.writeDacRoot' (SrtExec $P1 $wr "icacls $rw /grant *S-1-1-0:(OI)(CI)F")
  Fact 'exec.p2.readAfterDac' (SrtExec $P2 @() "type $rw\w1.txt")
  Fact 'exec.p1.fileSd' (SrtExec $P1 $wr "icacls $rw\w1.txt")
}

# ---- a bot's tools with the working folder inside the mount, through srt-win ---------------------------------------
Section 'tools' {
  New-Item -ItemType Directory -Force -Path "$scratch\tmp", "$scratch\h" | Out-Null
  $envs = @('--env', "PATH=$(Tools-Env)", '--env', "SystemRoot=$env:SystemRoot", '--env', "ComSpec=$env:SystemRoot\System32\cmd.exe", '--env', 'PATHEXT=.COM;.EXE;.BAT;.CMD', '--env', "TEMP=$scratch\tmp", '--env', "TMP=$scratch\tmp", '--env', "USERPROFILE=$scratch\h", '--env', "HOME=$scratch\h")
  $mm = "$scratch\home\Mm"
  $m6 = Start-Memfs $memfs "\\?\$mm" "O:SYG:SYD:P(A;OICI;0x1301ff;;;$S1)(A;OICI;FA;;;BA)"
  Set-Content "$mm\seed.txt" 'seed'
  Fact 'tools.mountmgr.mounted' @{ mounted = $m6.mounted; target = (MountTarget $mm); hostOut = (Job-Out $m6) }
  $mm2 = "$scratch\home\MmOnly"
  $m7 = Start-Memfs $memfs "\\?\$mm2" "O:SYG:SYD:P(A;OICI;0x1301ff;;;$S1)"
  Fact 'tools.mountmgrNoHost.mounted' @{ mounted = $m7.mounted; hostOut = (Job-Out $m7) }
  foreach ($c in @(@{ k = 'junction'; d = $rw }, @{ k = 'mountmgr'; d = $mm }, @{ k = 'mountmgrNoHost'; d = $mm2 })) {
    $f = Join-Path $Shared "tools-$($c.k).cmd"
    Set-Content -Path $f -Encoding ascii -Value (@('@echo off') + (Tools-Lines $c.d))
    $r = Wait-Limited (Start-Limited $Srt (@('exec', '--quiet', '--user', $P1, '--write-restricted-token') + $wr + $envs + @('--', "$env:SystemRoot\System32\cmd.exe", '/d', '/c', $f))) 240
    Fact "tools.$($c.k).exec" $r
    Lines "tools.$($c.k)" $r
  }
  Stop-Job2 $m6; Stop-Job2 $m7
}

# ---- the fence's deny stamps on a WinFsp volume ---------------------------------------------------------------------
Section 'deny' {
  $before = (Get-Acl -LiteralPath "$rw\secret.txt").Sddl
  Fact 'deny.readInsideMount' (SrtExec $P1 (@('--deny-read', "$rw\secret.txt") + $wr) "type $rw\secret.txt & echo --- & type $rw\seed.txt")
  Fact 'deny.writeInsideMount' (SrtExec $P1 (@('--deny-write', "$rw\seed.txt") + $wr) "echo over>$rw\seed.txt & type $rw\seed.txt")
  $after = (Get-Acl -LiteralPath "$rw\secret.txt").Sddl
  Fact 'deny.stampLifted' @{ before = $before; after = $after; same = ($before -eq $after) }
  # A volume whose SD gives the stamper (the runner) no WRITE_DAC: the stamp can't be made.
  $nd = "$scratch\home\NoDac"
  $m3 = Start-Memfs $memfs $nd "O:SYG:SYD:P(A;OICI;FRFX;;;$S1)(A;OICI;FRFX;;;BA)"
  Fact 'deny.noDac.mounted' $m3.mounted
  Fact 'deny.noDac.exec' (SrtExec $P1 (@('--deny-read', $nd) + $wr) "dir /b $nd & echo ran")
  Fact 'deny.noDac.grantRead' (Grant @($scratch) @($nd))
  Stop-Job2 $m3
  # The deny on `home` itself (the engine's write deny on every scratch's home/): stamped on NTFS above the junction.
  Fact 'deny.homeWriteControl' (SrtExec $P1 $wr "type $rw\seed.txt & echo x>$rw\viaHomeControl.txt & type $rw\viaHomeControl.txt & echo y>$scratch\home\plantedControl.txt & if exist $scratch\home\plantedControl.txt (echo planted) else (echo not-planted)")
  Fact 'deny.homeWrite' (SrtExec $P1 (@('--deny-write', "$scratch\home") + $wr) "type $rw\seed.txt & echo x>$rw\viaDeniedHome.txt & type $rw\viaDeniedHome.txt & rmdir $rw 2>&1 & echo y>$scratch\home\planted.txt")
}

# ---- engine-side ACL work on a folder that holds a live mount ------------------------------------------------------
Section 'propagation' {
  $b2 = 'C:\wmf\scratch\bot2'
  New-Item -ItemType Directory -Force -Path "$b2\home" | Out-Null
  $m4 = Start-Memfs $memfs "$b2\home\Studio" "O:SYG:SYD:P(A;OICI;FA;;;BA)"
  Set-Content "$b2\home\Studio\f.txt" 'f'
  $vroot = DevicePath (MountTarget "$b2\home\Studio")
  Fact 'propagation.volumeRoot' $vroot
  $r0 = (Get-Acl -LiteralPath $vroot -ErrorAction SilentlyContinue).Sddl; $f0 = (Get-Acl -LiteralPath "$b2\home\Studio\f.txt").Sddl
  Fact 'propagation.grantPersistent' (Grant @($scratch, $b2))
  $r1 = (Get-Acl -LiteralPath $vroot -ErrorAction SilentlyContinue).Sddl; $f1 = (Get-Acl -LiteralPath "$b2\home\Studio\f.txt").Sddl
  Fact 'propagation.volumeSd' @{ rootBefore = $r0; rootAfter = $r1; fileBefore = $f0; fileAfter = $f1; rootChanged = ($r0 -ne $r1); fileChanged = ($f0 -ne $f1) }
  $ic = icacls $b2 /grant '*S-1-5-32-545:(OI)(CI)RX' /T /C 2>&1
  Fact 'propagation.icaclsT' @{ lines = @($ic | Select-Object -Last 6 | ForEach-Object { Brief $_ 160 }); volumeRootAfter = (Get-Acl -LiteralPath $vroot -ErrorAction SilentlyContinue).Sddl; fileAfter = (Get-Acl -LiteralPath "$b2\home\Studio\f.txt").Sddl }
  # PowerShell's own walk and .NET's: do they enter the junction?
  Fact 'propagation.walkers' @{ gciRecurse = @(Get-ChildItem $b2 -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName.Substring($b2.Length) }); dotnetAll = @([IO.Directory]::EnumerateFileSystemEntries($b2, '*', [IO.SearchOption]::AllDirectories) | ForEach-Object { $_.Substring($b2.Length) }) }
  # The same with the host frozen.
  [void][Wm.Nt]::NtSuspendProcess($m4.p.Handle)
  $jf = Join-Path $Shared 'grant-bot2.json'
  Set-Content -Path $jf -Encoding ascii -Value (@{ read = @(); write = @($b2) } | ConvertTo-Json -Compress)
  Fact 'propagation.frozen.grant' (RunCmd "type $jf | $Srt acl grant --holder-pid $PID --sandbox-user-sid $GS --persistent" $null 60)
  Fact 'propagation.frozen.icaclsT' (RunCmd "icacls $b2 /grant *S-1-5-32-545:(OI)(CI)RX /T /C" $null 60)
  Fact 'propagation.frozen.dotnetWalk' (RunPs "[IO.Directory]::EnumerateFileSystemEntries('$b2', '*', [IO.SearchOption]::AllDirectories) | Measure-Object | % Count" $null 30)
  Fact 'propagation.frozen.robocopyList' (RunCmd "robocopy $b2 C:\wm-shared\rl /L /E /NJH /NJS /NP" $null 30)
  Fact 'propagation.frozen.execDenyInScratch' (SrtExec $P1 (@('--deny-read', "$b2\home") + $wr) "echo ran" 60)
  Fact 'propagation.frozen.execPlain' (SrtExec $P1 $wr "echo ran" 60)
  [void][Wm.Nt]::NtResumeProcess($m4.p.Handle)
  Stop-Job2 $m4
}

# ---- srt-win's persistent grant on a fresh root that holds a mount whose root inherits ------------------------------
Section 'inherit' {
  foreach ($case in 'live', 'frozen') {
    $b = "C:\wmf\scratch\inh-$case"
    New-Item -ItemType Directory -Force -Path "$b\home" | Out-Null
    $mj = Start-Memfs $memfs "$b\home\Studio" 'O:SYG:SYD:(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)'
    New-Item -ItemType Directory -Force -Path "$b\home\Studio\d" | Out-Null
    Set-Content "$b\home\Studio\d\f.txt" 'f'
    $f0 = (Get-Acl -LiteralPath "$b\home\Studio\d\f.txt").Sddl
    if ($case -eq 'frozen') { [void][Wm.Nt]::NtSuspendProcess($mj.p.Handle) }
    $jf = Join-Path $Shared "grant-$case.json"
    Set-Content -Path $jf -Encoding ascii -Value (@{ read = @(); write = @($b) } | ConvertTo-Json -Compress)
    $g = RunCmd "type $jf | $Srt acl grant --holder-pid $PID --sandbox-user-sid $GS --persistent" $null 90
    if ($case -eq 'frozen') { [void][Wm.Nt]::NtResumeProcess($mj.p.Handle) }
    $f1 = (Get-Acl -LiteralPath "$b\home\Studio\d\f.txt").Sddl
    Fact "inherit.$case" @{ grant = $g; fileBefore = $f0; fileAfter = $f1; changed = ($f0 -ne $f1) }
    Stop-Job2 $mj
  }
}

# ---- can a pool command host a file system of its own? -------------------------------------------------------------
Section 'poolHosts' {
  New-Item -ItemType Directory -Force -Path "$scratch\own" | Out-Null
  Copy-Item $memfs "$scratch\own\fs.exe"
  $fs = "$scratch\own\fs.exe"
  $cases = @(
    @{ k = 'directory'; args = "-i -F NTFS -S O:SYG:SYD:P(A;OICI;FA;;;WD) -m $scratch\own\mnt"; look = "$scratch\own\mnt" },
    @{ k = 'driveLetter'; args = '-i -F NTFS -S O:SYG:SYD:P(A;OICI;FA;;;WD) -m Y:'; look = 'Y:\' },
    @{ k = 'unc'; args = '-i -F NTFS -S O:SYG:SYD:P(A;OICI;FA;;;WD) -u \wmbot\share -m *'; look = '\\wmbot\share' }
  )
  foreach ($c in $cases) {
    # The host runs in the foreground of the pool command; the runner looks after 8 s, then ends the command (its job
    # object ends whatever it started).
    $j = SrtStart $P1 $wr "$fs -d -1 -D $scratch\own\$($c.k).dbg $($c.args) > $scratch\own\$($c.k).log 2>&1"
    Start-Sleep -Seconds 8
    $fsptool = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'fsptool-x64.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
    $lsvol = Brief (& $fsptool lsvol 2>&1) 400
    $seen = RunCmd "dir $($c.look)" $null 10
    $netUse = Brief (net use 2>&1) 300
    $alive = @(Get-CimInstance Win32_Process -Filter "Name='fs.exe'" | ForEach-Object { "$($_.ProcessId):session$($_.SessionId)" })
    if ($j.p) { & taskkill.exe /F /T /PID $j.p.Id 2>&1 | Out-Null }
    $r = Wait-Limited $j 20
    Start-Sleep -Seconds 1
    Fact "poolHosts.$($c.k)" @{ lsvol = $lsvol; dbg = (Brief (Get-Content "$scratch\own\$($c.k).dbg" -TotalCount 6 -ErrorAction SilentlyContinue) 400); runnerSees = $seen; hostProcesses = $alive; netUse = $netUse; exec = $r; hostLog = (Brief (Get-Content "$scratch\own\$($c.k).log" -Raw -ErrorAction SilentlyContinue) 400) }
  }
  Fact 'poolHosts.leftRunning' @(Get-CimInstance Win32_Process -Filter "Name='fs.exe'" | ForEach-Object { $_.ProcessId })
  if ($launchctl) {
    # The Developer feature registers memfs with the launcher (SYSTEM) for Everyone: can a pool command start one?
    $l = SrtExec $P1 $wr "`"$launchctl`" start memfs64 wmx \wmlx\share Q: & ping -n 4 127.0.0.1 >nul & `"$launchctl`" list"
    Fact 'poolHosts.launcherStart' @{ exec = $l; runnerSees = (RunCmd 'dir \\wmlx\share' $null 10); list = (Brief (& $launchctl list 2>&1) 300) }
    & $launchctl stop memfs64 wmx 2>&1 | Out-Null
  }
}

Stop-Job2 $m1; Stop-Job2 $m2
Fact 'end.pointsLeft' @{ rw = (Test-Path -LiteralPath $rw); ro = (Test-Path -LiteralPath $ro) }
exit 0
