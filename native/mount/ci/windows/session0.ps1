# CI only (lane WM): the Windows live folder's function rows as the daemon runs for real on Windows: a standard user
# whose password startup task puts it in Session 0, the sandbox set up for it by an administrator from its protected
# copy (as scripts/ci/windows-fence/standard-user.ps1 does), and packages/core/test/mount/windows-mount.e2e.test.ts run
# inside the user's own task. First, before WinFsp is installed, the WinFsp-absent row. The user and its password are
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

# 2. WinFsp, the pinned installer, unmodified.
$inst = Install-WinFsp ''
Write-Output "[wme] install=$($inst | ConvertTo-Json -Compress)"
if ($inst.exitCode -ne 0) { throw "WinFsp's installer exited $($inst.exitCode)" }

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

# 4. The sandbox for the user, set up by the administrator from the user's protected copy.
$prot = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "MOSS Sandbox\$ownerSid"
New-Item -ItemType Directory -Force -Path $prot | Out-Null
Copy-Item -Force (Join-Path $Root 'dist/daemon/windows-x64/moss-core.exe') (Join-Path $prot 'moss-core.exe')
Copy-Item -Force (Join-Path $Root 'vendor/srt-win/srt-win.exe') (Join-Path $prot 'srt-win.exe')
Copy-Item -Force $Helper (Join-Path $prot 'moss-mount.exe')
$ucore = Join-Path $prot 'moss-core.exe'
$code = Invoke-Limited "setup for $name, by the administrator" $ucore @('sandbox', 'setup') 900
if ($code -ne 0) { throw "setup for the standard user exited $code" }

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

# 6. The uninstaller's order: the user forgets its grants, the administrator removes the rest.
$null = Invoke-AsUser 'forget' @("`"$ucore`" sandbox forget", 'echo exit=%ERRORLEVEL%') 300
$removeCode = Invoke-Limited "remove for $name, by the administrator" $ucore @('sandbox', 'remove') 900
Write-Output "[wme] remove.exit=$removeCode"

if ($absentExit -ne 0) { throw 'the WinFsp-absent row failed' }
if ($text -notmatch 'wme-rows=0') { throw 'the live folder rows failed as the standard user in Session 0' }
# Each of the six rows passed (the absent row is the step above's: skipped here).
$passed = ([regex]::Matches($text, '(?m)^(\S+Z )?\(pass\) a bot''s live folder on Windows')).Count
Write-Output "[wme] rows.passed=$passed"
if ($passed -ne 6) { throw "$passed of the 6 live folder rows passed" }
Write-Output 'the live folder rows passed as the standard user in Session 0'
exit 0
