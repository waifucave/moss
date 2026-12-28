# The daemon as it runs for real on Windows: a standard (non-admin) user, started by its startup task with the user's
# password ("run whether the user is logged on or not"), which puts it in Session 0 with a password logon (spec §14.1
# item 2: the Session 0 launch and the password-principal startup task). An administrator sets the sandbox up for
# that user from the user's protected copy; the user's own unelevated `sandbox setup` must say it needs elevation
# (exit 2); then the fenced end-to-end suite runs inside the user's task, and the administrator removes the sandbox.
# The user and its password are made here, for this job alone; the password is never printed or written.
# -Pass: "interactive" (only the pass in the administrator's own session, where every launch must fail closed),
# "session0" (only the password startup task's pass) or "both". The workflow runs the two as parallel jobs: each pass is
# 25-30 minutes on the shared runner, and together they outgrew one step's cap as tests were added.
# -Part: which part of the rows (packages/core/test/fence/win-parts.ts says which files and rows a part has), or "all". The workflow runs each part
# of each pass as a job of its own, with its own runner, setup, task and removal, so no run waits for one long one; each part prints its own total
# (the "[part]" line) and fails when a file of it ran fewer rows than it has (the "[part-rows]" lines).
param([ValidateSet("both", "interactive", "session0")][string]$Pass = "both", [string]$Part = "all")
. "$PSScriptRoot/lib.ps1"
$files = Get-PartFiles "list" $Part
Write-Output "[part] $Part ($Pass): $(($files | ForEach-Object { "$($_.marker) $($_.rows)" }) -join ', ') row(s)"
$name = "mossowner"
$bytes = New-Object byte[] 24; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$plain = "Aa1!" + [Convert]::ToBase64String($bytes)
$secure = ConvertTo-SecureString $plain -AsPlainText -Force
New-LocalUser -Name $name -Password $secure -PasswordNeverExpires -AccountNeverExpires | Out-Null
Add-LocalGroupMember -Group "Users" -Member $name -ErrorAction SilentlyContinue
$ownerSid = (Get-LocalUser -Name $name).SID.Value
# Log on as a batch job, which a password task needs.
$inf = Join-Path $env:RUNNER_TEMP "batch.inf"; $db = Join-Path $env:RUNNER_TEMP "batch.sdb"
& secedit /export /cfg $inf /areas USER_RIGHTS | Out-Null
$lines = Get-Content $inf
$lines = $lines | ForEach-Object { if ($_ -match '^SeBatchLogonRight') { "$_,*$ownerSid" } else { $_ } }
if (-not ($lines -match '^SeBatchLogonRight')) { $lines = $lines -replace '^\[Privilege Rights\]$', "[Privilege Rights]`r`nSeBatchLogonRight = *$ownerSid" }
Set-Content -Path $inf -Value $lines
& secedit /configure /db $db /cfg $inf /areas USER_RIGHTS | Out-Null

$ci = "C:\moss-ci"
New-Item -ItemType Directory -Force -Path $ci | Out-Null
& icacls $ci /grant "*${ownerSid}:(OI)(CI)M" | Out-Null
Copy-Item -Force (Get-Command bun).Source (Join-Path $ci "bun.exe")
$bun = Join-Path $ci "bun.exe"

# A task lookup that fails for a moment ("The system cannot find the file specified", seen once before the suite began) is tried again.
function Get-TaskRetry([scriptblock]$Look) {
  for ($i = 1; ; $i++) {
    try { return (& $Look) } catch { if ($i -ge 6) { throw }; Write-Host "task lookup failed ($($_.Exception.Message.Trim())); trying again ($i of 5)"; Start-Sleep -Seconds 5 }
  }
}

# A task as the user, with its password: Session 0, a password logon, the user's profile loaded. Waits for it.
function Invoke-AsUser([string]$Label, [string[]]$Lines, [int]$Seconds = 1800) {
  $cmd = Join-Path $ci "$Label.cmd"; $log = Join-Path $ci "$Label.log"
  Set-Content -Path $cmd -Encoding ascii -Value (@("@echo off") + $Lines)
  $task = "moss-ci-$Label"
  # No spaces in either path: cmd's /c quoting stays out of it.
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/d /c $cmd > $log 2>&1"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds $Seconds) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $task -Action $action -Settings $settings -User $name -Password $plain -RunLevel Limited -Force | Out-Null
  Start-ScheduledTask -TaskName $task
  $deadline = (Get-Date).AddSeconds($Seconds + 60)
  do { Start-Sleep -Seconds 5; $info = Get-TaskRetry { Get-ScheduledTaskInfo -TaskName $task }; $state = (Get-TaskRetry { Get-ScheduledTask -TaskName $task }).State } while ($state -eq "Running" -and (Get-Date) -lt $deadline)
  Write-Host "== $Label (as $name, task result $($info.LastTaskResult))"
  if (Test-Path $log) { Get-Content $log | Write-Host }
  # 267014 (SCHED_S_TASK_TERMINATED): the task's execution limit ended it; said in one line, with the rows that had failed before it.
  if ($info.LastTaskResult -eq 267014) {
    $fails = if (Test-Path $log) { ([regex]::Matches((Get-Content $log -Raw), "(?m)^\(fail\) ")).Count } else { 0 }
    $rows = if ($fails -eq 0) { "no row failed before it" } else { "$fails row(s) had failed before it" }
    Write-Host "::error::the $Label task was ended by its time limit after $Seconds s; $rows"
  }
  Unregister-ScheduledTask -TaskName $task -Confirm:$false
  return $info.LastTaskResult
}

# The user's own process in this (interactive) session, as the login item MOSS registers starts it (an InteractiveToken
# task at the user's logon): seclogon with the user's password, its profile loaded, unelevated.
function Invoke-AsUserHere([string]$Label, [string[]]$Lines, [int]$Seconds = 1800) {
  $cmd = Join-Path $ci "$Label.cmd"; $log = Join-Path $ci "$Label.log"
  Set-Content -Path $cmd -Encoding ascii -Value (@("@echo off") + $Lines)
  $cred = New-Object System.Management.Automation.PSCredential($name, $secure)
  $p = Start-Process -FilePath "cmd.exe" -ArgumentList "/d /c $cmd > $log 2>&1" -Credential $cred -LoadUserProfile -WindowStyle Hidden -PassThru
  if (-not $p.WaitForExit($Seconds * 1000)) {
    & taskkill.exe /T /F /PID $p.Id | Out-Null
    $fails = if (Test-Path $log) { ([regex]::Matches((Get-Content $log -Raw), "(?m)^\(fail\) ")).Count } else { 0 }
    Write-Host "::error::the $Label process was ended by its time limit after $Seconds s; $(if ($fails -eq 0) { 'no row failed before it' } else { "$fails row(s) had failed before it" })"
  }
  Write-Host "== $Label (as $name, in this session, exit $($p.ExitCode))"
  if (Test-Path $log) { Get-Content $log | Write-Host }
}

# The user's profile (its first logon), and where the task runs.
$probe = "powershell -NoProfile -Command `"'session: ' + (Get-Process -Id `$PID).SessionId + ' admin: ' + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')`""
$code = Invoke-AsUser "whoami" @("whoami", $probe) 300
if ($code -ne 0) { throw "the user's first task failed ($code)" }
# The user's own profile is made (its first logon, above) with the image's toolchains in it, as the runner's own user has them: the rows about a
# person's tools need them there. The accounts the sandbox makes from here on get the default profile a person's computer has.
& (Join-Path $Root "scripts/ci/win-default-profile.ps1")
# Lane PW (srt-win patch 0006): the home's own listing at each stage; MOSS makes nothing in it to protect a name. The
# registry hive's files (ntuser*) change names on their own and are left out.
function Home-Listing {
  @(Get-ChildItem -LiteralPath "C:\Users\$name" -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch '^ntuser' } |
    ForEach-Object { if ($_.PSIsContainer) { "$($_.Name)\" } else { $_.Name } } | Sort-Object) -join ", "
}
$homeBefore = Home-Listing
Write-Output "[nph] the home before setup: $homeBefore"

# What the installer leaves for the user: the engine and the launcher beside it (the per-user install folder, which the installer made as the
# user), and no protected copy. The product's own step (`moss-core sandbox first-run`) makes the copy and sets the sandbox up.
$install = Join-Path $ci "install"
New-Item -ItemType Directory -Force -Path $install | Out-Null
Copy-Item -Force (Join-Path $Root "dist/daemon/windows-x64/moss-core.exe") (Join-Path $install "moss-core.exe")
Copy-Item -Force (Join-Path $Root "vendor/srt-win/srt-win.exe") (Join-Path $install "srt-win.exe")
$icore = Join-Path $install "moss-core.exe"
$prot = Join-Path ([Environment]::GetFolderPath("ProgramFiles")) "MOSS Sandbox\$ownerSid"
$ucore = Join-Path $prot "moss-core.exe"

# Unelevated, the user's own first run says what it needs: exit 2, "needs elevation", and writes nothing.
$code = Invoke-AsUser "first-run-unelevated" @("`"$icore`" sandbox first-run --owner $ownerSid", "echo exit=%ERRORLEVEL%") 300
$text = Get-Content (Join-Path $ci "first-run-unelevated.log") -Raw
if ($text -notmatch "needs elevation" -or $text -notmatch "exit=2") { throw "an unelevated first run didn't refuse with exit 2 and the reason" }
if (Test-Path -LiteralPath $prot) { throw "an unelevated first run made the protected folder" }

# The administrator's prompt (this job is the administrator): the product's step for the USER's SID, not the administrator's.
$firstRunLog = Join-Path $ci "first-run.log"
$code = Invoke-Limited "first run for $name, by the administrator" $icore @("sandbox", "first-run", "--owner", $ownerSid, "--log", $firstRunLog) 1200
if ($code -ne 0) { throw "the first run for the standard user exited $code" }
if (-not (Test-Path -LiteralPath $ucore) -or -not (Test-Path -LiteralPath (Join-Path $prot "srt-win.exe"))) { throw "the first run left no protected copy for the user" }
# And it was the user's, not the administrator's: no folder under the administrator's SID.
$adminSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath("ProgramFiles")) "MOSS Sandbox\$adminSid")) { throw "the first run made a protected folder for the administrator" }

# Unelevated, the user's own setup from the copy says the same.
$code = Invoke-AsUser "setup-unelevated" @("`"$ucore`" sandbox setup", "echo exit=%ERRORLEVEL%") 300
$text = Get-Content (Join-Path $ci "setup-unelevated.log") -Raw
if ($text -notmatch "needs elevation" -or $text -notmatch "exit=2") { throw "an unelevated setup didn't refuse with exit 2 and the reason" }
$homeAfterSetup = Home-Listing
Write-Output "[nph] the home after setup: $homeAfterSetup"
if ($homeAfterSetup -ne $homeBefore) { throw "setup changed the user's home: before [$homeBefore], after [$homeAfterSetup]" }
# The pool's state as the owner sees it (`poolStateDir`): it may read a generation and write its used record, and may
# neither write a generation nor make a file of its own (no link can be planted where the SYSTEM reset opens files).
$pool1 = (Get-LocalUser | Where-Object Name -like "moss-sb-*" | Sort-Object Name | Select-Object -First 1).Name
$pdir = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\pool\$ownerSid"
$perm = "powershell -NoProfile -Command `"" +
  "`$d='$pdir'; " +
  "'read-gen=' + [bool](Get-Content -Raw -LiteralPath (Join-Path `$d '$pool1.gen') -ErrorAction SilentlyContinue); " +
  "try { [IO.File]::WriteAllText((Join-Path `$d '$pool1.used'), 'x'); 'write-used=True' } catch { 'write-used=False' }; " +
  "try { [IO.File]::WriteAllText((Join-Path `$d '$pool1.gen'), 'x'); 'write-gen=True' } catch { 'write-gen=False' }; " +
  "try { [IO.File]::WriteAllText((Join-Path `$d 'planted.lock'), 'x'); 'make-file=True' } catch { 'make-file=False' }`""
$null = Invoke-AsUser "pool-perms" @($perm) 300
$pp = Get-Content (Join-Path $ci "pool-perms.log") -Raw
if ($pp -notmatch "read-gen=True" -or $pp -notmatch "write-used=True" -or $pp -notmatch "write-gen=False" -or $pp -notmatch "make-file=False") { throw "the owner's rights on the pool's state aren't read-gen, write-used only: $pp" }
# The used record just written ("x") is no generation: the principal stays fresh for the suite below.

# The fenced suite in the user's own task: an unelevated daemon in Session 0.
$e2eHead = @(
  "cd /d `"$Root\packages\core`"",
  "set MOSS_WIN_FENCE_E2E=1",
  "set MOSS_WIN_FENCE_TIMING=1",
  $(if (Test-Path (Join-Path $Root ".github\e2e-facts.txt")) { "set MOSS_WIN_FENCE_FACTS=1" } else { "rem facts off" }),
  $probe
)
# Each file by its own bun, its exit code under its own marker.
$e2e = @($e2eHead) + @("set MOSS_WIN_FENCE_PART=$Part") + @($files | ForEach-Object { "`"$bun`" test --timeout $($_.timeoutMs) $($_.path)"; "echo $($_.marker)=%ERRORLEVEL%" })
if ($files.marker -contains "bots-read-rules") {
  # A separate dummy global config in the disposable user's registry. Leave the runner's npm installation alone.
  $etc = New-Item -ItemType Directory -Force -Path (Join-Path $ci 'admin-npm\etc')
  $config = Join-Path $etc.FullName 'npmrc'
  Set-Content -LiteralPath $config -Encoding ascii -Value '; MOSS test config'
  & icacls.exe $config /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F' "*${ownerSid}:R" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "the test npm config could not be made read-only for the standard user" }
  $e2e = @("reg.exe add HKCU\Environment /v NPM_CONFIG_GLOBALCONFIG /t REG_SZ /d `"$config`" /f || exit /b 1", "set MOSS_TEST_ADMIN_NPMRC=$config") + $e2e
}

# What a Session 0 part ran, in one line: its files' times, its rows, and how much of the task's limit it used.
function Write-PartTotal([string]$Which, [string]$Log, [double]$Wall, [int]$Limit) {
  $times = @([regex]::Matches($Log, "Ran (\d+) tests across 1 file\. \[([\d.]+)s\]") | ForEach-Object { [double]$_.Groups[2].Value })
  $row = [double]($times | Measure-Object -Sum).Sum
  $pass = ([regex]::Matches($Log, "(?m)^(\S+Z )?\(pass\) ")).Count; $skip = ([regex]::Matches($Log, "(?m)^(\S+Z )?\(skip\) ")).Count; $fail = ([regex]::Matches($Log, "(?m)^(\S+Z )?\(fail\) ")).Count
  Write-Output ("[part] {0}: {1} test file(s) finished, {2} pass, {3} skip, {4} fail; {5:N0} s of row time ({6}), {7:N0} s on the task's clock of its {8} s limit" -f $Which, $times.Count, $pass, $skip, $fail, $row, (($times | ForEach-Object { '{0:N0}' -f $_ }) -join " + "), $Wall, $Limit)
}
# 1. As the login item runs it: the user's interactive session.
# Start-Process -Credential hands the child this (administrator's) environment block: the user's own folders are set
# here, as a logon would set them.
$userProfile = (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $ownerSid }).LocalPath
if (-not $userProfile) { $userProfile = "C:\Users\$name" }
$own = @(
  "set USERPROFILE=$userProfile", "set HOME=$userProfile", "set USERNAME=$name",
  "set APPDATA=$userProfile\AppData\Roaming", "set LOCALAPPDATA=$userProfile\AppData\Local",
  "set TEMP=$userProfile\AppData\Local\Temp", "set TMP=$userProfile\AppData\Local\Temp",
  "set HOMEDRIVE=C:", "set HOMEPATH=$($userProfile.Substring(2))"
)
if ($Pass -ne "session0") {
  Invoke-AsUserHere "e2e-interactive" ($own + $e2e) 3600
  $here = Get-Content (Join-Path $ci "e2e-interactive.log") -Raw
}
# 2. As a password startup task runs it ("whether the user is logged on or not"): Session 0 (spec §14.1 item 2).
if ($Pass -ne "interactive") {
  # 5400 s a part (was 2400, then 3300, which a slow runner reached: task result 267014, then 4500, then 5400 for all of it, which
  # the stack's 20 new rows passed: 5249 s of row time and 15 rows to go). Now two parts, each in a job of its own: "rows" (the four
  # small files, about 2,160 s (run 46883195497): npm, cargo and go builds, ten more commands, a junction row, the engine stop's forgets, the
  # new-folder rows on a populated profile) and "suite" (win-fenced, about 2,420 s on that run). Neither is near 5400 s.
  # Now 5,760 s (96 minutes): the part's clock was 3,546 to 3,814 s in the last runs ("suite" 3,814 s, "rows-a" 3,718 s, "rows-b" 2,378 s, from the
  # "[part]" lines), 71% of 5,400 s, so the next slow runner would have ended a part that was still passing. The limit follows the measured time with
  # room (3,814 s x 1.5, up to the minute); the step's 130 minutes and the job's 150 hold it with the setup (11 to 13 minutes) and the removal (4 to 5).
  $limit = 5760
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $code = Invoke-AsUser "e2e" $e2e $limit
  $clock.Stop()
  $text = Get-Content (Join-Path $ci "e2e.log") -Raw
  Write-PartTotal $Part $text $clock.Elapsed.TotalSeconds $limit
}
# The uninstaller's order: the user forgets its own grants, then the administrator removes the rest.
$null = Invoke-AsUser "forget" @("`"$ucore`" sandbox forget", "echo exit=%ERRORLEVEL%", "`"$prot\srt-win.exe`" user status") 300
$forgot = Get-Content (Join-Path $ci "forget.log") -Raw
$removeCode = Invoke-Limited "remove for $name, by the administrator" $ucore @("sandbox", "remove") 900
$homeAfterRemove = Home-Listing
Write-Output "[nph] the home after forget and remove: $homeAfterRemove"
# What the suite itself wrote there (its own folders and dummies) is not the sandbox's: each name that differs is said.
$was = @($homeBefore -split ", "); $now = @($homeAfterRemove -split ", ")
Write-Output "[nph] names the home gained since before setup: $(@($now | Where-Object { $_ -and $_ -notin $was }) -join ', '); lost: $(@($was | Where-Object { $_ -and $_ -notin $now }) -join ', ')"
$left = @()
if ($forgot -notmatch "exit=0") { $left += "the user's forget failed" }
if ($forgot -notmatch '"persistent_grants":\{[^}]*"state":"none"') { $left += "the user's persistent grants" }
if ($forgot -notmatch '"profile_grant":\{"state":"none"') { $left += "the user's profile read grant" }
if (Get-LocalUser | Where-Object Name -like "moss-sb-*") { $left += "pool accounts" }
if (Get-ChildItem -Directory C:\Users -Filter "moss-sb-*" -ErrorAction SilentlyContinue) { $left += "pool profile folders" }
if (Get-ScheduledTask -TaskName "MOSS Sandbox Reset $ownerSid" -ErrorAction SilentlyContinue) { $left += "the reset task" }
if (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\markers\$ownerSid.json")) { $left += "the marker" }
if ($left.Count -gt 0) { Write-Output "left after forget and remove: $($left -join '; ')" }
# In Session 0 (a password startup task, as the daemon starts when the user isn't signed in) the suite must pass:
# srt-win's patch 0002 opens the global BaseNamedObjects there and goes on without its grant.
# In the user's own session the runner can't host it, and every launch must fail CLOSED: the runner's one interactive
# session is the administrator's, and srt-win's broker must own the session's BaseNamedObjects (0xC0000022 in another
# user's), so a standard user's own logon is an owner live check. No fenced command may run there at all (one that ran would
# print "-> ok"; one refused by the fence it ran under would print the fence's own error, not srt-win's). A command a card
# approved to run as the person has no fence and does run: packages/core/test/fence/fails-closed.ts knows how many and in which row, and judges the log.
function Assert-FailedClosed([string]$Log, [string]$Where, [string]$Known) {
  $say = & bun (Join-Path $Root "packages/core/test/fence/fails-closed.ts") $Part $Log $Known
  if ($LASTEXITCODE -ne 0 -or -not $say) { throw "as the standard user ${Where}: $say" }
  if ("$say" -like "every file*") { Write-Output "$say as the standard user $Where" } else { Write-Output "::warning::as the standard user ${Where}: $say" }
}
if ($Pass -ne "session0") {
  Assert-FailedClosed (Join-Path $ci "e2e-interactive.log") "in the administrator's interactive session" "BaseNamedObjects, READ_CONTROL|WRITE_DAC): NTSTATUS 0xC0000022"
  Assert-PartRows "$Part (interactive)" $here $files
}
if ($Pass -ne "interactive") {
  if ($text -notmatch "session: 0") { throw "the user's task didn't run in Session 0" }
  foreach ($f in $files) { if ($text -notmatch "(?m)^$([regex]::Escape($f.marker))=0") { throw "$($f.fails) as the standard user in Session 0 (a password startup task; $($f.path))" } }
  Assert-PartRows "$Part (Session 0)" $text $files
  Write-Output "the fenced suite passed as the standard user in Session 0 (part: $Part)"
}
if ($removeCode -ne 0) { throw "remove for the standard user exited $removeCode" }
if ($left.Count -gt 0) { throw "forget and remove left $($left.Count) thing(s)" }
Write-Output "a standard user: setup refused unelevated, set up by the administrator, the suite passed in Session 0, every launch failed closed in another user's session, forget and remove left nothing"
# Every failure above is a `throw` (it ends the script before this line); the step's exit code must not be a stale native one: the interactive pass runs tools that
# end non-zero on purpose (its fenced suite fails closed), and a pwsh `-command` whose last statement is not a native call exits with the last native exit code it saw.
exit 0
