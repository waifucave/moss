# The WinFsp mount probe without the fence (spikes/wm-win-mount/README.md): install, a directory mount point, who can
# reach it, a frozen and a killed host, a rough speed, and uninstall. Plain local accounts stand in: `wmperson` is the
# account the engine runs as (it hosts the file system), `wmpool1` the pool account a command is leased to, `wmpool2`
# another pool account. The fence's own launcher is fence.ps1.
#   -Lite: install, one mount and its two callers, uninstall (the arm64 runner).
#   -Irp: only the long freeze that waits out WinFsp's IRP timeout.
param([switch]$Lite, [switch]$Irp)
. "$PSScriptRoot/lib.ps1"

Section 'env' {
  $os = Get-CimInstance Win32_OperatingSystem
  Fact 'env.os' "$($os.Caption) $($os.Version) build $($os.BuildNumber) $env:PROCESSOR_ARCHITECTURE"
  $mp = Get-MpComputerStatus -ErrorAction SilentlyContinue
  Fact 'env.defender' @{ realTime = $mp.RealTimeProtectionEnabled; onAccess = $mp.OnAccessProtectionEnabled; am = $mp.AMServiceEnabled }
  Fact 'env.runner' @{ user = "$env:USERNAME"; elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
}

# ---- 1. install ----------------------------------------------------------------------------------------------------
Section 'install' {
  WinFsp-Inventory 'install.before'
  Fact 'install.core' (Install-WinFsp '')
  WinFsp-Inventory 'install.afterCore'
  Fact 'install.core.memfs' "$(Find-Memfs)"
  Fact 'install.developer' (Install-WinFsp 'F.Main,F.User,F.Developer')
  WinFsp-Inventory 'install.afterDeveloper'
  $sys = Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'winfsp-*.sys' -ErrorAction SilentlyContinue | ForEach-Object { $s = Get-AuthenticodeSignature $_.FullName; "$($_.Name): $($s.Status) $($s.SignerCertificate.Subject)" }
  Fact 'install.driverSignatures' @($sys)
  Fact 'install.launcherServicesSecurity' @(Get-ChildItem 'HKLM:\SOFTWARE\WOW6432Node\WinFsp\Services' -ErrorAction SilentlyContinue | ForEach-Object { $v = Get-ItemProperty $_.PSPath; "$($_.PSChildName): RunAs=$($v.RunAs) Security=$($v.Security) JobControl=$($v.JobControl)" })
}
$memfs = Find-Memfs
if (-not $memfs) { Fact 'abort' 'no memfs after the Developer install'; exit 1 }

# ---- accounts and the scratch layout --------------------------------------------------------------------------------
$person = New-Account 'wmperson'
$pool1 = New-Account 'wmpool1'
$pool2 = New-Account 'wmpool2'
Fact 'accounts' @{ person = $person.groups; pool1 = $pool1.groups; pool2 = $pool2.groups }
New-Item -ItemType Directory -Force -Path 'C:\wm' | Out-Null
# The bot's scratch is the person's; both pool accounts may traverse and read it (srt-win's grants in the product), so
# the volume's own security descriptor is the only gate under the point.
New-OwnedFolder 'C:\wm\scratch' $person.sid @($pool1.sid, $pool2.sid)
New-OwnedFolder 'C:\wm\scratch\botX\home' $person.sid @($pool1.sid, $pool2.sid)
$point = 'C:\wm\scratch\botX\home\Studio'
# Root SD: owned by SYSTEM; the leased pool account may read, write and delete but not change the SD or the owner
# (0x1301ff = FILE_ALL_ACCESS less WRITE_DAC and WRITE_OWNER); nobody else is named.
$sddl1 = "O:SYG:SYD:P(A;OICI;0x1301ff;;;$($pool1.sid))"

if ($Irp) {
  Section 'irp' {
    $j = Start-Memfs $memfs $point $sddl1 $person.cred
    Fact 'irp.mounted' @{ mounted = $j.mounted; out = (Job-Out $j) }
    $r = RunCmd "echo seed>`"$point\f.txt`" && type `"$point\f.txt`"" $pool1.cred
    Fact 'irp.seed' $r
    $reader = Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "type `"$point\f.txt`" & dir `"$point`"") $pool1.cred
    Start-Sleep -Milliseconds 300
    $null = Wait-Limited $reader 5
    [void][Wm.Nt]::NtSuspendProcess($j.p.Handle)
    $t0 = [Diagnostics.Stopwatch]::StartNew()
    $blocked = Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "type `"$point\f.txt`"") $pool1.cred
    $timeline = @()
    foreach ($at in 70, 200, 320, 400) {
      while ($t0.Elapsed.TotalSeconds -lt $at) { Start-Sleep -Seconds 2 }
      $state = if ($blocked.p.HasExited) { "exited rc=$($blocked.p.ExitCode) out=$(Job-Out $blocked)" } else { 'blocked' }
      $fresh = RunCmd "type `"$point\f.txt`"" $pool1.cred 20
      $timeline += @{ at = $at; firstReader = $state; freshOpen = $fresh }
      Fact "irp.at$at" @{ firstReader = $state; freshOpen = $fresh }
    }
    $null = Wait-Limited $blocked 1
    [void][Wm.Nt]::NtResumeProcess($j.p.Handle)
    Start-Sleep -Seconds 2
    Fact 'irp.afterResume' @{ hostAlive = (-not $j.p.HasExited); read = (RunCmd "type `"$point\f.txt`"" $pool1.cred 20) }
    Stop-Job2 $j
  }
  exit 0
}

# ---- 2. a directory mount point -------------------------------------------------------------------------------------
$main = $null
Section 'mount' {
  $script:main = Start-Memfs $memfs $point $sddl1 $person.cred
  $it = Get-Item -LiteralPath $point -Force -ErrorAction SilentlyContinue
  $target = MountTarget $point
  $script:dev = DevicePath $target
  Fact 'mount.directory' @{ hostAccount = 'wmperson (standard, its own logon session)'; mounted = $script:main.mounted; attributes = "$($it.Attributes)"; linkType = "$($it.LinkType)"; target = $target; device = $script:dev; hostOut = (Job-Out $script:main) }
  Fact 'mount.reparse' (Reparse $point)
  Fact 'mount.pointAcl' (Brief (icacls $point 2>&1) 600)
  # A point that already exists: the contract's engine makes the point and passes its identity.
  New-Item -ItemType Directory -Force -Path 'C:\wm\scratch\botX\home\Existing' | Out-Null
  & icacls 'C:\wm\scratch\botX\home\Existing' /setowner "*$($person.sid)" | Out-Null
  $e = Start-Memfs $memfs 'C:\wm\scratch\botX\home\Existing' $sddl1 $person.cred
  Fact 'mount.existingFolder' @{ mounted = $e.mounted; hostExited = $e.p.HasExited; hostOut = (Job-Out $e) }
  Stop-Job2 $e
  # The parent not the host's to write: the host can't make the point.
  New-OwnedFolder 'C:\wm\notperson' $pool2.sid
  $np = Start-Memfs $memfs 'C:\wm\notperson\Studio' $sddl1 $person.cred
  Fact 'mount.parentNotHosts' @{ mounted = $np.mounted; hostOut = (Job-Out $np); parentAcl = (Brief (icacls 'C:\wm\notperson' 2>&1) 400) }
  Stop-Job2 $np
  if (-not $Lite) {
    # A drive letter made by the host: whose logon session has it.
    $d = Start-Memfs $memfs 'W:' $sddl1 $person.cred
    Start-Sleep -Seconds 2
    Fact 'mount.driveLetter' @{ hostOut = (Job-Out $d); runnerSession = (Test-Path 'W:\'); pool1Session = (RunCmd 'if exist W:\ (echo yes) else (echo no)' $pool1.cred); personOtherProcess = (RunCmd 'if exist W:\ (echo yes) else (echo no)' $person.cred) }
    Stop-Job2 $d
  }
}
$dev = $script:dev

# ---- 3. who can see and open it --------------------------------------------------------------------------------------
Section 'who' {
  Fact 'who.pool1.write' (RunCmd "echo seed>`"$point\seed.txt`" && type `"$point\seed.txt`" && mkdir `"$point\sub`" && echo two>`"$point\sub\two.txt`" && dir /b `"$point`"" $pool1.cred)
  Fact 'who.pool1.viaDevice' (RunCmd "type `"$dev\seed.txt`"" $pool1.cred)
  Fact 'who.pool2.list' (RunCmd "dir /b `"$point`"" $pool2.cred)
  Fact 'who.pool2.read' (RunCmd "type `"$point\seed.txt`"" $pool2.cred)
  Fact 'who.pool2.readDeep' (RunCmd "type `"$point\sub\two.txt`"" $pool2.cred)
  Fact 'who.pool2.viaDevice' (RunCmd "type `"$dev\seed.txt`"" $pool2.cred)
  Fact 'who.pool2.seesJunction' (RunCmd "dir `"C:\wm\scratch\botX\home`"" $pool2.cred)
  Fact 'who.personOther.list' (RunCmd "dir /b `"$point`"" $person.cred)
  Fact 'who.personOther.read' (RunCmd "type `"$point\seed.txt`"" $person.cred)
  Fact 'who.personOther.viaDevice' (RunCmd "type `"$dev\seed.txt`"" $person.cred)
  Fact 'who.runnerAdmin.list' (RunCmd "dir /b `"$point`"")
  Fact 'who.runnerAdmin.read' (RunCmd "type `"$point\sub\two.txt`"")
  Fact 'who.runnerAdmin.viaDevice' (RunCmd "type `"$dev\seed.txt`"")
  New-Item -ItemType Directory -Force -Path 'C:\wm-shared\bk' | Out-Null
  $rb = RunCmd "robocopy `"$point`" C:\wm-shared\bk seed.txt /B /R:0 /W:0 /NJH /NJS /NP"
  Fact 'who.runnerAdmin.backupIntent' @{ robocopy = $rb; copied = (Test-Path 'C:\wm-shared\bk\seed.txt') }
  $rt = RunCmd "takeown /F `"$point\seed.txt`""
  Fact 'who.runnerAdmin.takeOwnership' $rt
  Fact 'who.rootSd.asRunner' (Brief ((Get-Acl -LiteralPath $point -ErrorAction SilentlyContinue).Sddl) 400)
  Fact 'who.pool1.fileSd' (RunCmd "icacls `"$point\seed.txt`"" $pool1.cred)
  Fact 'who.pool1.junctionSd' (RunCmd "icacls `"$point`"" $pool1.cred)
  Fact 'who.pool1.volumeRootSd' (RunCmd "icacls `"$dev`"" $pool1.cred)
  Fact 'who.pool1.subSd' (RunCmd "icacls `"$point\sub`"" $pool1.cred)
  # The pool account changes a file's DACL (WRITE_DAC): memfs gives a new file its creator as owner.
  Fact 'who.pool1.grantEveryoneOnOwnFile' (RunCmd "icacls `"$point\seed.txt`" /grant *S-1-1-0:F" $pool1.cred)
  Fact 'who.pool1.fileSdAfterGrant' (RunCmd "icacls `"$point\seed.txt`"" $pool1.cred)
  Fact 'who.pool2.readAfterGrant' (RunCmd "type `"$point\seed.txt`"" $pool2.cred)
  Start-Sleep -Seconds 3
  Fact 'who.pool2.readAfterGrant3s' (RunCmd "type `"$point\seed.txt`"" $pool2.cred)
  Fact 'who.pool2.readAfterGrantDirectOpen' (RunCmd "more < `"$point\seed.txt`"" $pool2.cred)
  Fact 'who.pool2.readAfterGrantDirectOpenDevice' (RunCmd "more < `"$dev\seed.txt`"" $pool2.cred)
  Fact 'who.pool2.readAfterGrantViaDevice' (RunCmd "type `"$dev\seed.txt`"" $pool2.cred)
  Fact 'who.pool1.grantEveryoneOnSub' (RunCmd "icacls `"$point\sub`" /grant *S-1-1-0:(OI)(CI)F" $pool1.cred)
  Fact 'who.pool2.readSubAfterGrant' (RunCmd "type `"$point\sub\two.txt`"" $pool2.cred)
  Fact 'who.pool1.grantEveryoneOnRoot' (RunCmd "icacls `"$dev`" /grant *S-1-1-0:(OI)(CI)F" $pool1.cred)
  Fact 'who.pool2.listAfterRootGrant' (RunCmd "dir /b `"$point`"" $pool2.cred)
  if (-not $Lite) {
    # The same root owned by the pool account: owner rights give it WRITE_DAC on the root.
    $p2 = 'C:\wm\scratch\botX\home\Studio2'
    $j2 = Start-Memfs $memfs $p2 "O:$($pool1.sid)G:$($pool1.sid)D:P(A;OICI;0x1301ff;;;$($pool1.sid))" $person.cred
    Fact 'who.ownerPool.mounted' $j2.mounted
    $dev2 = DevicePath (MountTarget $p2)
    Fact 'who.ownerPool.grantEveryoneOnRoot' (RunCmd "icacls `"$dev2`" /grant *S-1-1-0:(OI)(CI)F" $pool1.cred)
    Fact 'who.ownerPool.pool2List' (RunCmd "dir /b `"$p2`"" $pool2.cred)
    Stop-Job2 $j2
    # What the rest of the system lists.
    Fact 'who.listings.mountvol' (Brief ((mountvol 2>&1 | Out-String) -split "`n" | Where-Object { $_ -match 'wm|Volume\{' } | Select-Object -Last 8) 900)
    Fact 'who.listings.getVolume' (Brief (Get-Volume -ErrorAction SilentlyContinue | ForEach-Object { "$($_.DriveLetter)|$($_.FileSystem)|$($_.FileSystemLabel)|$($_.Size)" }) 600)
    Fact 'who.listings.win32Volume' (Brief (Get-CimInstance Win32_Volume -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)|$($_.FileSystem)|$($_.DeviceID)" }) 900)
    Fact 'who.listings.driveInfo' (Brief ([IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name }) 200)
    Fact 'who.listings.netUse' (Brief (net use 2>&1) 300)
    Fact 'who.listings.pool2DriveInfo' (RunPs '[IO.DriveInfo]::GetDrives() | % Name' $pool2.cred)
  }
}

Section 'tools' {
  $f = Join-Path $Shared 'tools-junction.cmd'
  Set-Content -Path $f -Encoding ascii -Value (@('@echo off') + (Tools-Lines $point))
  $r = RunCmd $f $pool1.cred 180
  Fact 'tools.junction.pool1' $r
  Lines 'tools.junction.pool1' $r
}

if (-not $Lite) {
  Section 'staleHandle' {
    # An open handle outlives a change of the volume's security descriptor (access is checked at open).
    $ph = 'C:\wm\scratch\botX\home\Held'
    $hj = Start-Memfs $memfs $ph "O:SYG:SYD:P(A;OICI;0x1301ff;;;$($pool1.sid))(A;OICI;FA;;;BA)" $person.cred
    Set-Content "$ph\held.txt" 'held'
    $code = @'
param($file, $go, $out)
$fs = [IO.File]::Open($file, 'Open', 'ReadWrite', 'ReadWrite')
while (-not (Test-Path $go)) { Start-Sleep -Milliseconds 200 }
$r = New-Object IO.StreamReader($fs); $text = $r.ReadLine()
$fs.Seek(0, 'End') | Out-Null; $b = [Text.Encoding]::ASCII.GetBytes("more"); $fs.Write($b, 0, $b.Length); $fs.Flush()
Set-Content -Path $out -Value "read=$text wrote=ok"
'@
    $sf = Join-Path $Shared 'held.ps1'; Set-Content -Path $sf -Value $code
    $go = Join-Path $Shared 'held.go'; $out = Join-Path $Shared 'held.out'
    $hp = Start-Limited "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $sf, "$ph\held.txt", $go, $out) $pool1.cred
    Start-Sleep -Seconds 4
    $strip = icacls "$ph\held.txt" /inheritance:r /grant:r '*S-1-5-32-544:F' 2>&1
    Fact 'staleHandle.stripped' @{ icacls = (Brief $strip 200); sd = (Get-Acl -LiteralPath "$ph\held.txt").Sddl }
    Fact 'staleHandle.freshOpen' (RunCmd "type `"$ph\held.txt`"" $pool1.cred)
    Set-Content -Path $go -Value 'go'
    $hr = Wait-Limited $hp 30
    Fact 'staleHandle.oldHandle' @{ exec = $hr; result = (Get-Content $out -Raw -ErrorAction SilentlyContinue); fileNow = (Get-Content "$ph\held.txt" -Raw -ErrorAction SilentlyContinue) }
    Stop-Job2 $hj
  }
}

if ($Lite) {
  Stop-Job2 $main
  Fact 'lite.pointAfterStop' (Test-Path -LiteralPath $point)
}

if (-not $Lite) {
  # ---- 6. failure: the host frozen, then killed ---------------------------------------------------------------------
  Section 'freeze' {
    $reader = Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "ping -n 3 127.0.0.1 >nul & type `"$point\sub\two.txt`"") $pool1.cred
    $cwdHolder = Start-Limited "$env:SystemRoot\System32\cmd.exe" @('/d', '/c', "cd /d `"$point\sub`" && ping -n 120 127.0.0.1 >nul") $pool1.cred
    Start-Sleep -Milliseconds 800
    [void][Wm.Nt]::NtSuspendProcess($main.p.Handle)
    $t0 = [Diagnostics.Stopwatch]::StartNew()
    Fact 'freeze.suspended' @{ hostPid = $main.p.Id }
    foreach ($at in 5, 25) {
      while ($t0.Elapsed.TotalSeconds -lt $at) { Start-Sleep -Milliseconds 500 }
      Fact "freeze.t$at.pool1.freshRead" (RunCmd "type `"$point\seed.txt`"" $pool1.cred 8)
      Fact "freeze.t$at.pool1.newPowerShell" (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $pool1.cred 15)
      Fact "freeze.t$at.pool2.newPowerShell" (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $pool2.cred 15)
      Fact "freeze.t$at.personOther.newPowerShell" (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $person.cred 15)
      Fact "freeze.t$at.runner.newPowerShell" (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $null 15)
      Fact "freeze.t$at.runner.cmdDirParent" (RunCmd 'dir C:\wm\scratch\botX\home' $null 8)
      Fact "freeze.t$at.runner.psListParent" (RunPs 'Get-ChildItem C:\wm\scratch\botX\home -Force | % { "$($_.Name)|$($_.Attributes)" }' $null 15)
      Fact "freeze.t$at.runner.psRecurseScratch" (RunPs 'Get-ChildItem C:\wm\scratch -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object | % Count' $null 15)
      Fact "freeze.t$at.runner.driveInfo" (RunPs '[IO.DriveInfo]::GetDrives() | % { "$($_.Name)=$($_.IsReady)" }' $null 15)
      Fact "freeze.t$at.runner.getVolume" (RunPs 'Get-Volume | Measure-Object | % Count' $null 20)
      Fact "freeze.t$at.runner.win32Volume" (RunPs 'Get-CimInstance Win32_Volume | Measure-Object | % Count' $null 20)
      Fact "freeze.t$at.runner.mountvol" (RunCmd 'mountvol' $null 10)
      Fact "freeze.t$at.runner.shellNamespace" (RunPs '(New-Object -ComObject Shell.Application).NameSpace("C:\wm\scratch\botX\home").Items() | % { $_.Name + "|" + $_.Size }' $null 15)
      Fact "freeze.t$at.personOther.cmdDirParent" (RunCmd 'dir C:\wm\scratch\botX\home' $person.cred 8)
      $rs = if ($reader.p.HasExited) { "exited rc=$($reader.p.ExitCode) $(Job-Out $reader)" } else { 'blocked' }
      Fact "freeze.t$at.firstReader" $rs
    }
    # Can a blocked reader be ended while the host is frozen?
    $killer = [Diagnostics.Stopwatch]::StartNew()
    $tk = RunCmd "taskkill /F /T /PID $($reader.p.Id)" $null 20
    $ended = $reader.p.WaitForExit(20000)
    Fact 'freeze.killBlockedReader' @{ taskkill = $tk; ended = $ended; ms = $killer.ElapsedMilliseconds }
    # The host killed while frozen, a command's cwd inside the volume.
    $k = [Diagnostics.Stopwatch]::StartNew()
    Stop-Process -Id $main.p.Id -Force
    $gone = $main.p.WaitForExit(20000)
    Fact 'freeze.hostKilled' @{ exited = $gone; ms = $k.ElapsedMilliseconds }
    Start-Sleep -Seconds 2
    $it = Get-Item -LiteralPath $point -Force -ErrorAction SilentlyContinue
    Fact 'freeze.afterKill.point' @{ exists = ($null -ne $it); attributes = "$($it.Attributes)"; reparse = (Reparse $point) }
    Fact 'freeze.afterKill.pool1Read' (RunCmd "type `"$point\seed.txt`"" $pool1.cred 10)
    Fact 'freeze.afterKill.cwdHolder' @{ alive = (-not $cwdHolder.p.HasExited) }
    Fact 'freeze.afterKill.blockedReader' @{ ended = $reader.p.WaitForExit(15000) }
    Fact 'freeze.afterKill.runnerNewPowerShell' (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $null 15)
    Fact 'freeze.afterKill.volumes' (RunCmd 'mountvol' $null 10)
    # Mount again at the same point while the old command still has its cwd there.
    $again = Start-Memfs $memfs $point $sddl1 $person.cred
    Fact 'freeze.remount' @{ mounted = $again.mounted; hostOut = (Job-Out $again); read = (RunCmd "dir /b `"$point`"" $pool1.cred 10) }
    Stop-Job2 $cwdHolder
    # A clean stop (CTRL-BREAK is what WinFsp's launcher sends; here the process is ended) and what it leaves.
    Stop-Job2 $again
    Start-Sleep -Seconds 1
    Fact 'freeze.afterStop.point' (Test-Path -LiteralPath $point)
  }

  # ---- the host in Session 0 (the engine's real place: a standard user's password task) ------------------------------
  Section 'session0' {
    $inf = Join-Path $env:RUNNER_TEMP 'wm-batch.inf'; $db = Join-Path $env:RUNNER_TEMP 'wm-batch.sdb'
    & secedit /export /cfg $inf /areas USER_RIGHTS | Out-Null
    $lines = Get-Content $inf
    $lines = $lines | ForEach-Object { if ($_ -match '^SeBatchLogonRight') { "$_,*$($person.sid)" } else { $_ } }
    if (-not ($lines -match '^SeBatchLogonRight')) { $lines = $lines -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`nSeBatchLogonRight = *$($person.sid)" }
    Set-Content -Path $inf -Value $lines
    & secedit /configure /db $db /cfg $inf /areas USER_RIGHTS | Out-Null
    New-OwnedFolder 'C:\wm\scratch\botY\home' $person.sid @($pool1.sid, $pool2.sid)
    $p0 = 'C:\wm\scratch\botY\home\Studio'
    $action = New-ScheduledTaskAction -Execute $memfs -Argument "-i -F NTFS -n 20000 -s 268435456 -t 1000 -S $sddl1 -m $p0"
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName 'wm-host' -Action $action -Settings $settings -User $person.name -Password $person.pw -RunLevel Limited -Force | Out-Null
    Start-ScheduledTask -TaskName 'wm-host'
    $ok = $false
    for ($i = 0; $i -lt 40; $i++) { $it = Get-Item -LiteralPath $p0 -Force -ErrorAction SilentlyContinue; if ($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $ok = $true; break }; Start-Sleep -Milliseconds 500 }
    $hp = Get-CimInstance Win32_Process -Filter "Name='$(Split-Path $memfs -Leaf)'" | Select-Object -First 1
    Fact 'session0.host' @{ mounted = $ok; sessionId = $hp.SessionId; task = "$((Get-ScheduledTaskInfo -TaskName 'wm-host').LastTaskResult)" }
    Fact 'session0.pool1' (RunCmd "echo s0>`"$p0\s0.txt`" && type `"$p0\s0.txt`"" $pool1.cred)
    Fact 'session0.pool2' (RunCmd "dir /b `"$p0`"" $pool2.cred)
    Fact 'session0.runner' (RunCmd "dir /b `"$p0`"")
    if ($hp) { [void][Wm.Nt]::NtSuspendProcess((Get-Process -Id $hp.ProcessId).Handle) }
    Start-Sleep -Seconds 3
    Fact 'session0.frozen.runnerNewPowerShell' (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $null 15)
    Fact 'session0.frozen.personNewPowerShell' (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $person.cred 15)
    Fact 'session0.frozen.pool1Read' (RunCmd "type `"$p0\s0.txt`"" $pool1.cred 8)
    if ($hp) { Stop-Process -Id $hp.ProcessId -Force -ErrorAction SilentlyContinue }
    Stop-ScheduledTask -TaskName 'wm-host' -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName 'wm-host' -Confirm:$false
    Start-Sleep -Seconds 2
    Fact 'session0.afterKill.point' (Test-Path -LiteralPath $p0)
  }

  # ---- a standard account (not the fence) mounting a file system of its own ------------------------------------------
  Section 'standardHost' {
    New-OwnedFolder 'C:\wm\pool2own' $pool2.sid
    $a = Start-Memfs $memfs 'C:\wm\pool2own\fs' 'O:SYG:SYD:P(A;OICI;FA;;;WD)' $pool2.cred
    Fact 'standardHost.directory' @{ mounted = $a.mounted; runnerList = (RunCmd 'dir /b C:\wm\pool2own\fs') }
    Stop-Job2 $a
    $u = Start-Limited $memfs @('-i', '-F', 'NTFS', '-S', 'O:SYG:SYD:P(A;OICI;FA;;;WD)', '-u', '\wmpool2\share', '-m', '*') $pool2.cred
    Start-Sleep -Seconds 4
    Fact 'standardHost.unc' @{ hostOut = (Job-Out $u); runnerSees = (RunCmd 'dir \\wmpool2\share' $null 10); personSees = (RunCmd 'dir \\wmpool2\share' $person.cred 10); netUse = (Brief (net use 2>&1) 300) }
    Stop-Job2 $u
  }

  # ---- the Mount Manager form (`\\?\C:\...`): the volume known to Windows' Mount Manager ---------------------
  Section 'mountmgr' {
    $f = Join-Path $Shared 'tools-mm.cmd'
    foreach ($case in 'admin', 'standardNoFsd', 'standardFsdHostAdmitted', 'standardFsd') {
      $sd = if ($case -eq 'standardFsdHostAdmitted') { "O:SYG:SYD:P(A;OICI;0x1301ff;;;$($pool1.sid))(A;OICI;FA;;;$($person.sid))" } else { $sddl1 }
      $pz = "C:\wm\scratch\botZ\home\$case"
      if (-not (Test-Path 'C:\wm\scratch\botZ\home')) { New-OwnedFolder 'C:\wm\scratch\botZ\home' $person.sid @($pool1.sid, $pool2.sid) }
      if ($case -like 'standardFsd*') { New-ItemProperty -Path 'HKLM:\SOFTWARE\WOW6432Node\WinFsp' -Name 'MountUseMountmgrFromFSD' -Value 1 -PropertyType DWord -Force | Out-Null }
      $cred = if ($case -eq 'admin') { $null } else { $person.cred }
      $mj = Start-Memfs $memfs "\\?\$pz" $sd $cred
      Start-Sleep -Seconds 2
      $it = Get-Item -LiteralPath $pz -Force -ErrorAction SilentlyContinue
      $tgt = MountTarget $pz
      Fact "mountmgr.$case.mounted" @{ mounted = ($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint)); target = $tgt; hostOut = (Job-Out $mj); hostAlive = ($mj.p -and -not $mj.p.HasExited) }
      if (-not ($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint))) { Stop-Job2 $mj; continue }
      Fact "mountmgr.$case.pool1.write" (RunCmd "echo seed>`"$pz\seed.txt`" && type `"$pz\seed.txt`"" $pool1.cred)
      Fact "mountmgr.$case.pool2.read" (RunCmd "type `"$pz\seed.txt`"" $pool2.cred)
      Fact "mountmgr.$case.personOther.read" (RunCmd "type `"$pz\seed.txt`"" $person.cred)
      Fact "mountmgr.$case.listings" @{ mountvol = (Brief ((mountvol 2>&1 | Out-String) -split "`n" | Where-Object { $_ -match 'botZ' }) 300); win32Volume = (Brief (Get-CimInstance Win32_Volume -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)|$($_.FileSystem)" }) 500); getVolume = (Brief (Get-Volume -ErrorAction SilentlyContinue | ForEach-Object { "$($_.DriveLetter)|$($_.FileSystem)|$($_.FileSystemLabel)" }) 400); driveInfo = (Brief ([IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name }) 200) }
      Set-Content -Path $f -Encoding ascii -Value (@('@echo off') + (Tools-Lines $pz))
      $tr = RunCmd $f $pool1.cred 180
      Fact "mountmgr.$case.tools" $tr
      Lines "mountmgr.$case.tools" $tr
      if ($case -eq 'standardFsd') {
        [void][Wm.Nt]::NtSuspendProcess($mj.p.Handle)
        Start-Sleep -Seconds 4
        Fact 'mountmgr.frozen.runnerNewPowerShell' (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $null 15)
        Fact 'mountmgr.frozen.pool2NewPowerShell' (RunPs 'Get-ChildItem C:\ | Measure-Object | % Count' $pool2.cred 15)
        Fact 'mountmgr.frozen.getVolume' (RunPs 'Get-Volume | Measure-Object | % Count' $null 20)
        Fact 'mountmgr.frozen.win32Volume' (RunPs 'Get-CimInstance Win32_Volume | Measure-Object | % Count' $null 20)
        Fact 'mountmgr.frozen.mountvol' (RunCmd 'mountvol | find /c "\"' $null 15)
        Fact 'mountmgr.frozen.driveInfo' (RunPs '[IO.DriveInfo]::GetDrives() | % Name' $null 15)
        Fact 'mountmgr.frozen.shellNamespace' (RunPs '(New-Object -ComObject Shell.Application).NameSpace("C:\wm\scratch\botZ\home").Items() | % Name' $null 15)
        Stop-Process -Id $mj.p.Id -Force
        $null = $mj.p.WaitForExit(15000)
        Start-Sleep -Seconds 2
        Fact 'mountmgr.afterKill' @{ point = (Test-Path -LiteralPath $pz); mountvol = (Brief ((mountvol 2>&1 | Out-String) -split "`n" | Where-Object { $_ -match 'botZ' }) 300); win32Volume = (Brief (Get-CimInstance Win32_Volume -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)|$($_.FileSystem)" }) 500) }
        $again = Start-Memfs $memfs "\\?\$pz" $sddl1 $person.cred
        Fact 'mountmgr.remount' @{ mounted = $again.mounted; hostOut = (Job-Out $again) }
        Stop-Job2 $again
      } else { Stop-Job2 $mj }
      Start-Sleep -Seconds 1
      Fact "mountmgr.$case.afterStop" @{ point = (Test-Path -LiteralPath $pz); mountvol = (Brief ((mountvol 2>&1 | Out-String) -split "`n" | Where-Object { $_ -match 'botZ' }) 300) }
    }
    Remove-ItemProperty -Path 'HKLM:\SOFTWARE\WOW6432Node\WinFsp' -Name 'MountUseMountmgrFromFSD' -ErrorAction SilentlyContinue
  }

  # ---- 7. rough speed: memfs (RAM, no link) against a plain NTFS folder ----------------------------------------------
  Section 'speed' {
    $sp = 'C:\wm\speed'
    New-Item -ItemType Directory -Force -Path "$sp\plain" | Out-Null
    $sj = Start-Memfs $memfs "$sp\mnt" 'O:SYG:SYD:P(A;OICI;FA;;;WD)' $null
    Fact 'speed.mounted' $sj.mounted
    $code = @'
param($root)
$ErrorActionPreference = 'Stop'
$sw = [Diagnostics.Stopwatch]::StartNew()
New-Item -ItemType Directory -Force -Path "$root\small" | Out-Null
$b = New-Object byte[] 1024
for ($i = 0; $i -lt 1000; $i++) { [IO.File]::WriteAllBytes("$root\small\f$i.txt", $b) }
$w1 = $sw.ElapsedMilliseconds; $sw.Restart()
$big = New-Object byte[] (1MB); (New-Object Random 1).NextBytes($big)
$fs = [IO.File]::Create("$root\big.bin"); for ($i = 0; $i -lt 100; $i++) { $fs.Write($big, 0, $big.Length) }; $fs.Dispose()
$w2 = $sw.ElapsedMilliseconds
$out = @{ write1000 = $w1; write100MB = $w2 }
foreach ($pass in 'a', 'b') {
  $sw.Restart(); $n = 0
  foreach ($e in [IO.Directory]::EnumerateFiles("$root\small")) { $fi = New-Object IO.FileInfo $e; $n += [int]($fi.Length -gt 0) }
  $out["stat1000_$pass"] = $sw.ElapsedMilliseconds
  $sw.Restart()
  for ($i = 0; $i -lt 1000; $i++) { $null = [IO.File]::ReadAllBytes("$root\small\f$i.txt") }
  $out["read1000_$pass"] = $sw.ElapsedMilliseconds
  $sw.Restart()
  $buf = New-Object byte[] (1MB); $fs = [IO.File]::OpenRead("$root\big.bin"); $tot = 0; while (($r = $fs.Read($buf, 0, $buf.Length)) -gt 0) { $tot += $r }; $fs.Dispose()
  $out["read100MB_$pass"] = $sw.ElapsedMilliseconds; $out.bytes = $tot
}
$out | ConvertTo-Json -Compress
'@
    $f = Join-Path $Shared 'speed.ps1'; Set-Content -Path $f -Value $code
    foreach ($where in 'plain', 'mnt') {
      $r = Wait-Limited (Start-Limited "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $f, "$sp\$where")) 300
      Fact "speed.$where" $r
    }
    Stop-Job2 $sj
  }
}

# ---- uninstall -----------------------------------------------------------------------------------------------------
Section 'uninstall' {
  Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'memfs-*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  $prod = Get-CimInstance Win32_Product -Filter "Name LIKE 'WinFsp%'" -ErrorAction SilentlyContinue | Select-Object -First 1
  $log = Join-Path $env:RUNNER_TEMP 'winfsp-uninstall.log'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process msiexec.exe -ArgumentList @('/x', $prod.IdentifyingNumber, '/qn', '/norestart', '/l*v', $log) -Wait -PassThru
  Fact 'uninstall.msiexec' @{ product = "$($prod.Name) $($prod.Version) $($prod.IdentifyingNumber)"; exitCode = $p.ExitCode; rebootRequired = ($p.ExitCode -eq 3010 -or $p.ExitCode -eq 1641); seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1) }
  WinFsp-Inventory 'uninstall.after'
  Fact 'uninstall.driverQuery' (Brief (sc.exe query WinFsp 2>&1) 300)
  Fact 'uninstall.leftDirs' @{ programFiles = (Test-Path 'C:\Program Files (x86)\WinFsp'); registry = (Test-Path 'HKLM:\SOFTWARE\WOW6432Node\WinFsp') }
}
exit 0
