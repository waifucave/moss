# CI only (lane WM): the Windows live folder's function rows as the daemon runs for real on Windows: a standard user
# whose password startup task puts it in Session 0, the sandbox set up for it by an administrator from its protected
# copy by the product's own `sandbox first-run` (as scripts/ci/windows-fence/standard-user.ps1 does), and packages/core/test/mount/windows-mount.e2e.test.ts run
# inside the user's own task. First, before WinFsp is installed, the WinFsp-absent row; then the product's own setup installs
# WinFsp from its pinned installer beside the protected copy, `sandbox status` says live folders are available, and a second
# setup leaves that WinFsp as it is. The user and its password are
# made here for this job alone; the password is never printed or written. One `[wme]` line a fact.
#   session0.ps1 -Helper <moss-mount.exe>
param([string]$Helper)
$env:WM_PROBE = '1'
. "$PSScriptRoot/lib.ps1"
. "$PSScriptRoot/../../../../scripts/ci/windows-fence/lib.ps1"
$ErrorActionPreference = 'Stop'
$Helper = (Resolve-Path $Helper).Path

# 1. WinFsp not installed yet: the bot is told what to install (detection as the engine does it, as this administrator).
if (Test-Path 'C:\Program Files (x86)\WinFsp') { throw 'WinFsp is already on this runner: the absent row would prove nothing' }
Push-Location (Join-Path $Root 'packages/core')
try {
  $env:MOSS_WIN_MOUNT_ABSENT = '1'; $env:WM_HELPER = $Helper
  $absentOut = @(& bun test --timeout 300000 test/mount/windows-mount.e2e.test.ts 2>&1 | ForEach-Object { "$_" })
  $absentExit = $LASTEXITCODE
  $absentOut | Write-Output
  if (@($absentOut | Where-Object { $_ -match '\(pass\) WinFsp not installed' }).Count -ne 1) { $absentExit = 99 }
} finally { Pop-Location; Remove-Item Env:MOSS_WIN_MOUNT_ABSENT -ErrorAction SilentlyContinue }
Write-Output "[wme] absent.exit=$absentExit"

# 2. WinFsp's pinned installer, unmodified, fetched and checked here; `sandbox setup` installs it (step 4).
$msi = Get-WinFspMsi

# A command run by this administrator with a time limit, its output kept and printed: @{ code; out }.
function Invoke-Captured([string]$Name, [string]$Exe, [string[]]$ArgList, [int]$Seconds = 900) {
  Write-Host "== $Name"
  $o = [System.IO.Path]::GetTempFileName(); $e = [System.IO.Path]::GetTempFileName()
  $p = Start-Process -FilePath $Exe -ArgumentList $ArgList -NoNewWindow -PassThru -RedirectStandardOutput $o -RedirectStandardError $e
  if (-not $p.WaitForExit($Seconds * 1000)) { & taskkill.exe /T /F /PID $p.Id | Out-Null; throw "$Name timed out" }
  $p.WaitForExit()
  $text = ((Get-Content $o, $e) -join "`n")
  Write-Host $text
  Write-Host "-- exit: $($p.ExitCode)"
  return @{ code = $p.ExitCode; out = $text }
}

# 3. The standard user, its batch right, its folder with bun.exe and the helper beside it (the engine looks beside itself).
$name = 'mosswme'
$bytes = New-Object byte[] 24; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$plain = 'Aa1!' + [Convert]::ToBase64String($bytes)
$secure = ConvertTo-SecureString $plain -AsPlainText -Force
New-LocalUser -Name $name -Password $secure -PasswordNeverExpires -AccountNeverExpires | Out-Null
Add-LocalGroupMember -Group 'Users' -Member $name -ErrorAction SilentlyContinue
$ownerSid = (Get-LocalUser -Name $name).SID.Value
$inf = Join-Path $env:RUNNER_TEMP 'wme-batch.inf'; $db = Join-Path $env:RUNNER_TEMP 'wme-batch.sdb'
& secedit /export /cfg $inf /areas USER_RIGHTS | Out-Null
$lines = Get-Content $inf
$lines = $lines | ForEach-Object { if ($_ -match '^SeBatchLogonRight') { "$_,*$ownerSid" } else { $_ } }
if (-not ($lines -match '^SeBatchLogonRight')) { $lines = $lines -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`nSeBatchLogonRight = *$ownerSid" }
Set-Content -Path $inf -Value $lines
& secedit /configure /db $db /cfg $inf /areas USER_RIGHTS | Out-Null

$ci = 'C:\moss-wme'
New-Item -ItemType Directory -Force -Path $ci | Out-Null
& icacls $ci /grant "*${ownerSid}:(OI)(CI)M" | Out-Null
Copy-Item -Force (Get-Command bun).Source (Join-Path $ci 'bun.exe')
Copy-Item -Force $Helper (Join-Path $ci 'moss-mount.exe')
$bun = Join-Path $ci 'bun.exe'

function Invoke-AsUser([string]$Label, [string[]]$Lines, [int]$Seconds = 1800) {
  $cmd = Join-Path $ci "$Label.cmd"; $log = Join-Path $ci "$Label.log"
  Set-Content -Path $cmd -Encoding ascii -Value (@('@echo off') + $Lines)
  $task = "moss-wme-$Label"
  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/d /c $cmd > $log 2>&1"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds $Seconds) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $task -Action $action -Settings $settings -User $name -Password $plain -RunLevel Limited -Force | Out-Null
  Start-ScheduledTask -TaskName $task
  $deadline = (Get-Date).AddSeconds($Seconds + 60)
  do { Start-Sleep -Seconds 5; $state = (Get-ScheduledTask -TaskName $task).State } while ($state -eq 'Running' -and (Get-Date) -lt $deadline)
  $info = Get-ScheduledTaskInfo -TaskName $task
  Write-Host "== $Label (as $name, task result $($info.LastTaskResult))"
  if (Test-Path $log) { Get-Content $log | Write-Host }
  Unregister-ScheduledTask -TaskName $task -Confirm:$false
  return $info.LastTaskResult
}

# The user's first logon (its profile), and where its task runs.
$probe = "powershell -NoProfile -Command `"'session: ' + (Get-Process -Id `$PID).SessionId`""
if ((Invoke-AsUser 'whoami' @('whoami', $probe) 300) -ne 0) { throw "the user's first task failed" }
$where = Get-Content (Join-Path $ci 'whoami.log') -Raw
Write-Output "[wme] session0=$($where -match 'session: 0')"

# 4. The sandbox for the user, set up by the product's own step: what the installer leaves (the engine, the launcher, the
#    mount helper and WinFsp's installer side by side, as in an installed app's resources\daemon), then the administrator's
#    `moss-core sandbox first-run --owner <the user's SID>`, which copies the engine, the launcher and WinFsp's installer to
#    the user's protected copy and runs its `sandbox setup` (fence/win-first-run.ts).
$install = Join-Path $ci 'install'
New-Item -ItemType Directory -Force -Path $install | Out-Null
Copy-Item -Force (Join-Path $Root 'dist/daemon/windows-x64/moss-core.exe') (Join-Path $install 'moss-core.exe')
Copy-Item -Force (Join-Path $Root 'vendor/srt-win/srt-win.exe') (Join-Path $install 'srt-win.exe')
Copy-Item -Force $Helper (Join-Path $install 'moss-mount.exe')
Copy-Item -Force $msi (Join-Path $install "winfsp-$WinFspVersion.msi")
$icore = Join-Path $install 'moss-core.exe'
$prot = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "MOSS Sandbox\$ownerSid"
$ucore = Join-Path $prot 'moss-core.exe'
# `sandbox status` as the person's app asks it: the user's own, from the install (its owner is the one who runs it).
function Status-AsUser([string]$Label) {
  $null = Invoke-AsUser $Label @("`"$icore`" sandbox status") 300
  return @{ out = (Get-Content (Join-Path $ci "$Label.log") -Raw -ErrorAction SilentlyContinue) }
}
$before = Status-AsUser 'status-before'
$saysAbsent = $before.out -match "Live folders aren't available: WinFsp isn't installed"
Write-Output "[wme] status.before.saysInstallWinFsp=$saysAbsent"
$setup = Invoke-Captured "first run for $name, by the administrator" $icore @('sandbox', 'first-run', '--owner', $ownerSid) 1200
if ($setup.code -ne 0) { throw "the first run for the standard user exited $($setup.code)" }
if (-not (Test-Path -LiteralPath (Join-Path $prot "winfsp-$WinFspVersion.msi"))) { throw "the first run did not copy WinFsp's installer to the protected copy" }
# WinFsp is no longer installed by the sandbox's setup: the product asks for it on purpose when the person picks by-folder
# (installWinFspWithPrompt). Run that for real here, from a folder whose name has a space (the pinned installer copied there):
# the real PowerShell, the real elevated msiexec; the live folder rows below then run on the WinFsp it installed.
$prompt = Invoke-Captured "WinFsp through the product's own prompt step, from a folder with a space in its name" $bun @("`"$(Join-Path $PSScriptRoot 'winfsp-prompt.ts')`"", "`"$msi`"", '"C:\moss test\winfsp"') 1200
$installedBySetup = ($prompt.code -eq 0) -and ($prompt.out -match 'prompt\.result=\{"kind":"installed"')
$dll = Test-Path 'C:\Program Files (x86)\WinFsp\bin\winfsp-x64.dll'
Write-Output "[wme] setup.installedWinFsp=$installedBySetup dll=$dll"
$after = Status-AsUser 'status-after'
# What the launcher's own status says to the user (the network filters' part of the user's status comes from it).
$null = Invoke-AsUser 'srt-status' @("`"$(Join-Path $prot 'srt-win.exe')`" status", 'echo srt-exit=%ERRORLEVEL%') 300
$srt = "$(Get-Content (Join-Path $ci 'srt-status.log') -Raw -ErrorAction SilentlyContinue)"
Write-Output "[wme] srt-win.status.asUser=$(ConvertTo-Json -Compress ($srt.Substring(0, [Math]::Min(1500, $srt.Length))))"
# Whether the sandbox is set up, as the administrator reads it from the user's protected copy (its path names the user).
$adminAfter = Invoke-Captured 'status after setup, from the protected copy' $ucore @('sandbox', 'status') 300
$readyAfter = $adminAfter.out -match "Bash is set up under MOSS's fence"
Write-Output "[wme] status.after.ready=$readyAfter (the user's own status: $("$((("$($after.out)") -split "`n")[0])".Trim()))"
$saysAvailable = $after.out -match 'Live folders are available: WinFsp is installed'
Write-Output "[wme] status.after.saysAvailable=$saysAvailable"

# 5. The rows, in the user's own task (Session 0).
$e2e = @(
  "cd /d `"$Root\packages\core`"",
  'set MOSS_WIN_MOUNT_E2E=1',
  "set WM_HELPER=$ci\moss-mount.exe",
  "`"$bun`" test --timeout 1800000 test/mount/windows-mount.e2e.test.ts",
  'echo wme-rows=%ERRORLEVEL%'
)
$null = Invoke-AsUser 'rows' $e2e 3600
$text = Get-Content (Join-Path $ci 'rows.log') -Raw

# 5b. The first run again (the app's Repair), WinFsp there now at the pinned version: it is left exactly as it was. Read from the
#     machine, not from a line the setup prints (the first run no longer touches WinFsp): the version in WinFsp's own uninstall
#     entry, its driver library (present, same bytes), and the repair's output naming no WinFsp install or removal.
function WinFsp-State {
  $versions = @(foreach ($k in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
    Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'WinFsp*' } | ForEach-Object { "$($_.DisplayVersion)" }
  })
  $dllPath = 'C:\Program Files (x86)\WinFsp\bin\winfsp-x64.dll'
  $sha = if (Test-Path -LiteralPath $dllPath) { (Get-FileHash -Algorithm SHA256 -LiteralPath $dllPath).Hash } else { 'missing' }
  return @{ versions = (@($versions | Sort-Object -Unique) -join ','); dll = $sha }
}
$winfspBefore = WinFsp-State
$again = Invoke-Captured "first run again for $name (the app's Repair)" $icore @('sandbox', 'first-run', '--owner', $ownerSid) 1200
$winfspAfter = WinFsp-State
$namesWinFspChange = $again.out -match '(?i)msiexec|installed for live folders|(install|remov|uninstall)\w*[^\r\n]{0,40}WinFsp|WinFsp[^\r\n]{0,40}(install|remov|uninstall)'
$leftAlone = ($winfspBefore.versions -eq $WinFspVersion) -and ($winfspAfter.versions -eq $WinFspVersion) -and ($winfspAfter.dll -ne 'missing') -and ($winfspAfter.dll -eq $winfspBefore.dll) -and (-not $namesWinFspChange)
Write-Output "[wme] setup.again.winfsp before=$($winfspBefore.versions) after=$($winfspAfter.versions) dllSame=$($winfspAfter.dll -eq $winfspBefore.dll) namesChange=$namesWinFspChange"
Write-Output "[wme] setup.again.leftAlone=$leftAlone exit=$($again.code)"

# 6. The uninstaller's order: the user forgets its grants, the administrator removes the rest.
$null = Invoke-AsUser 'forget' @("`"$ucore`" sandbox forget", 'echo exit=%ERRORLEVEL%') 300
$removeCode = Invoke-Limited "remove for $name, by the administrator" $ucore @('sandbox', 'remove') 900
Write-Output "[wme] remove.exit=$removeCode"

if ($absentExit -ne 0) { throw 'the WinFsp-absent row failed' }
if (-not $saysAbsent) { throw "sandbox status did not say what to install while WinFsp was absent" }
if (-not ($installedBySetup -and $dll)) { throw "the product's own WinFsp step (from a folder with a space) did not leave WinFsp installed" }
if (-not $saysAvailable) { throw "sandbox status did not say live folders are available once WinFsp was installed" }
if (-not $readyAfter) { throw "sandbox status did not say the sandbox is set up after the first run" }
if (-not $leftAlone -or $again.code -ne 0) { throw "a second first run did not leave the installed WinFsp as it is" }
if ($text -notmatch 'wme-rows=0') { throw 'the live folder rows failed as the standard user in Session 0' }
# Each of the eight rows passed (the absent row is the step above's: skipped here).
$passed = ([regex]::Matches($text, '(?m)^(\S+Z )?\(pass\) a bot''s live folder on Windows')).Count
Write-Output "[wme] rows.passed=$passed"
if ($passed -ne 8) { throw "$passed of the 8 live folder rows passed" }
Write-Output 'the live folder rows passed as the standard user in Session 0'
exit 0
