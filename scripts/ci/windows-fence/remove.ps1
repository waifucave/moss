# `moss-core sandbox remove`, twice (the second finds nothing and exits 0), then what is left: every pool account, its
# profile folder and ProfileList key, its WFP filters, the marker, and the persistent grants. Fails on any leftover.
. "$PSScriptRoot/lib.ps1"
$reapLog = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\reap-$Sid.log"
if (Test-Path -LiteralPath $reapLog) { Write-Output "reap task log (one line per run: startup, first process list, whole):"; Get-Content -LiteralPath $reapLog | Select-Object -Last 400 | ForEach-Object { Write-Output "reap log: $_" } }
$pool = Get-Pool
# Long commands of pool accounts (lane WS5, the WS4 reviewer's item 1), started the way the daemon starts them and still
# running when remove begins: a foreground one, and (lane WS7) a bot's background command, each on its own account.
# Remove must end both (no process of a pool account outlives remove) and wait out neither; the background command's
# end comes back to its session as a failed or stopped task, with its log.
# The step before this one ran commands as pool accounts, and each account's reset (SYSTEM remakes its profile and generation, 20 s to two minutes) runs after
# its command. The hold engine below is ANOTHER engine using the same accounts: this is the test giving one engine's resets time to end before it does. Quiet
# means no process of a pool account, the reset task Ready, and no account that is used and not yet remade (its `.used` word equal to its `.gen` word).
$quietState = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\pool\$Sid"
function PoolIsQuiet {
  if (@(Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object { $_.UserName -like "*\moss-sb-*" }).Count -gt 0) { return "a process of a pool account runs" }
  $st = (Get-ScheduledTask -TaskName "MOSS Sandbox Reset $Sid" -ErrorAction SilentlyContinue).State
  if ($null -eq $st -or "$st" -ne "Ready") { return "the reset task is $st" }
  foreach ($m in $pool) {
    $gen = Join-Path $quietState "$($m.principal).gen"; $used = Join-Path $quietState "$($m.principal).used"
    $genWord = if (Test-Path -LiteralPath $gen) { "$(Get-Content -Raw -LiteralPath $gen -ErrorAction SilentlyContinue)".Trim() } else { "" }
    $usedWord = if (Test-Path -LiteralPath $used) { "$(Get-Content -Raw -LiteralPath $used -ErrorAction SilentlyContinue)".Trim() } else { "" }
    if ($genWord -ne "" -and $genWord -eq $usedWord) { return "$($m.principal) is used and its reset has not remade it" }
  }
  return $null
}
& schtasks.exe /run /tn "MOSS Sandbox Reset $Sid" | Out-Null
$qsw = [Diagnostics.Stopwatch]::StartNew()
$notQuiet = PoolIsQuiet
while ($null -ne $notQuiet -and $qsw.Elapsed.TotalSeconds -lt 300) { Start-Sleep -Seconds 2; $notQuiet = PoolIsQuiet }
if ($null -ne $notQuiet) { throw "the pool never got quiet in 300 s after the last command, so a second engine would meet an account still being reset: $notQuiet" }
Write-Output "the pool is quiet after $([int]$qsw.Elapsed.TotalSeconds) s: every account's reset has run"
$holdOut = Join-Path $env:RUNNER_TEMP "moss-hold-result.json"
Remove-Item -LiteralPath $holdOut -Force -ErrorAction SilentlyContinue
$bunExe = (Get-Command bun).Source
$hold = Start-Process -FilePath $bunExe -ArgumentList @("scripts/ci/windows-fence/hold-account.ts", $holdOut) -WorkingDirectory $Root -NoNewWindow -PassThru
function PoolProcs { @(Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object { $_.UserName -like "*\moss-sb-*" }) }
$sw = [Diagnostics.Stopwatch]::StartNew()
function HeldAccounts { @(PoolProcs | ForEach-Object { ("$($_.UserName)" -split '\\')[-1] } | Sort-Object -Unique) }
while ((HeldAccounts).Count -lt 2 -and $sw.Elapsed.TotalSeconds -lt 300) { Start-Sleep -Milliseconds 500 }
$running = PoolProcs
$heldAccounts = HeldAccounts
Write-Output "pool accounts' commands are running: $($running.Count) process(es) after $([int]$sw.Elapsed.TotalSeconds) s ($($heldAccounts -join ', '))"
if ($heldAccounts.Count -lt 2) { throw "the two held commands never both started (accounts: $($heldAccounts -join ', '))" }
# The race remove must win (lane WS4): every account marked used and the reset task started (SYSTEM remakes each
# profile, ~20 s apiece), then remove at once, while the rebuild runs.
$poolState = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\pool\$Sid"
foreach ($m in $pool) {
  $gen = Join-Path $poolState "$($m.principal).gen"; $used = Join-Path $poolState "$($m.principal).used"
  if (Test-Path -LiteralPath $gen) { Set-Content -LiteralPath $used -Value ((Get-Content -Raw -LiteralPath $gen).Trim()) -NoNewline }
}
& schtasks.exe /run /tn "MOSS Sandbox Reset $Sid" | Out-Null
Start-Sleep -Seconds 3
Write-Output "the reset task is $((Get-ScheduledTask -TaskName "MOSS Sandbox Reset $Sid").State) when remove starts"
# Round 1 watched (lane WS5, the WS4 reviewer's item 3): the install marker must be gone before the first account is,
# so a running daemon (which reads it at every command) never leases an account remove has already deleted.
$first = $pool[0].principal
$rOut = [System.IO.Path]::GetTempFileName(); $rErr = [System.IO.Path]::GetTempFileName()
$rsw = [Diagnostics.Stopwatch]::StartNew()
$removeStartedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$rp = Start-Process -FilePath $Core -ArgumentList @("sandbox", "remove") -NoNewWindow -PassThru -RedirectStandardOutput $rOut -RedirectStandardError $rErr
$markerGone = $null; $accountGone = $null; $sameLook = $null
while (-not $rp.HasExited -and $rsw.Elapsed.TotalSeconds -lt 900) {
  # The account first, then the marker: Get-LocalUser is slow, so with the marker first both could go between the two looks and the
  # marker read a poll late. Account gone with the marker still there at the look after it is a real ordering fault (marker > account);
  # both seen gone in this one poll is one moment (the same time), not a fault.
  if ($null -eq $accountGone -and -not (Get-LocalUser -Name $first -ErrorAction SilentlyContinue)) { $accountGone = $rsw.Elapsed.TotalSeconds; $sameLook = $accountGone }
  if ($null -eq $markerGone -and -not (Test-Path -LiteralPath $Marker)) { $markerGone = if ($null -ne $sameLook) { $sameLook } else { $rsw.Elapsed.TotalSeconds } }
  $sameLook = $null
  Start-Sleep -Milliseconds 200
}
if (-not $rp.HasExited) { & taskkill.exe /T /F /PID $rp.Id | Out-Null; throw "remove round 1 timed out" }
$rp.WaitForExit()
if ($null -eq $accountGone -and -not (Get-LocalUser -Name $first -ErrorAction SilentlyContinue)) { $accountGone = $rsw.Elapsed.TotalSeconds }
$removeSaid = @(Get-Content $rOut, $rErr | Where-Object { $_ -ne "" })
$removeSaid | Write-Output
$round1 = $rsw.Elapsed.TotalSeconds
Write-Output ("remove round 1: exit {0} in {1:N1} s; marker gone at {2} s, {3} gone at {4} s" -f $rp.ExitCode, $round1, $markerGone, $first, $accountGone)
if ($rp.ExitCode -ne 0) {
  Write-Output "pool account processes now: $((PoolProcs | ForEach-Object { "$($_.ProcessName)#$($_.Id) $($_.UserName)" }) -join '; ')"
  Write-Output "the held command's caller: $(if ($hold.HasExited) { "exited $($hold.ExitCode)" } else { 'still running' }); result file: $(Test-Path -LiteralPath $holdOut)"
  throw "remove round 1 exited $($rp.ExitCode)"
}
if ($null -eq $markerGone -or $null -eq $accountGone -or $markerGone -gt $accountGone) { throw "the marker was not gone before the first account (marker $markerGone s, account $accountGone s)" }
# Remove ended each held command's processes itself (its own line names how many), before it deleted the account.
foreach ($heldAccount in $heldAccounts) {
  $endedCount = 0
  foreach ($l in $removeSaid) { if ("$l" -match "sandbox remove: $([regex]::Escape($heldAccount)): ended (\d+)") { $endedCount += [int]$Matches[1] } }
  if ($endedCount -lt 1) { throw "remove did not say it ended the held account's ($heldAccount) processes" }
}
$after = PoolProcs
if ($after.Count -gt 0) { throw "a pool account's process outlived remove: $(($after | ForEach-Object { "$($_.ProcessName)#$($_.Id) $($_.UserName)" }) -join '; ')" }
$hsw = [Diagnostics.Stopwatch]::StartNew()
while (-not (Test-Path -LiteralPath $holdOut) -and $hsw.Elapsed.TotalSeconds -lt 120) { Start-Sleep -Milliseconds 500 }
if (-not (Test-Path -LiteralPath $holdOut)) { throw "the held command's caller never heard back" }
$held = Get-Content -Raw -LiteralPath $holdOut | ConvertFrom-Json
$endedAfter = ($held.endedAt - $removeStartedAt) / 1000
Write-Output ("the held command ended: kind {0}, code {1}, {2:N1} s after remove started (its account was gone at {3:N1} s)" -f $held.kind, $held.code, $endedAfter, $accountGone)
if ("$($held.stdout)" -match "finished") { throw "the held command ran to its end" }
if ($endedAfter -gt ($accountGone + 30)) { throw "the held command ended only $endedAfter s after remove started, past its account's removal ($accountGone s)" }
$bg = $held.background
$bgAfter = ($bg.endedAt - $removeStartedAt) / 1000
Write-Output ("the held background command ended: told {0}, {1:N1} s after remove started; log: {2}" -f $bg.status, $bgAfter, (("$($bg.log)" -replace '\s+', ' ').Trim()))
if ($bg.isError) { throw "the background command was not started: $($bg.answer)" }
if (@("failed", "stopped") -notcontains $bg.status) { throw "the background command's end was told as $($bg.status), not failed or stopped" }
if ("$($bg.log)" -notmatch "started" -or "$($bg.log)" -match "finished") { throw "the background command's log does not show it started and was cut short" }
if ($bgAfter -gt ($accountGone + 30)) { throw "the background command ended only $bgAfter s after remove started, past its account's removal ($accountGone s)" }
$r2 = [Diagnostics.Stopwatch]::StartNew()
$code = Invoke-Limited "remove (round 2)" $Core @("sandbox", "remove") 900
$r2.Stop()
Write-Output ("remove round 2: exit {0} in {1:N1} s" -f $code, $r2.Elapsed.TotalSeconds)
if ($code -ne 0) { throw "remove round 2 exited $code" }
# Lane WS8 (run 45450396166: round 1 took 744 s and round 2 was still running after 7 minutes): a person uninstalling
# never waits that long. Round 1 here ends two held commands and races a running reset; round 2 finds nothing.
if ($round1 -gt 300) { throw ("remove round 1 took {0:N0} s (over 300 s)" -f $round1) }
if ($r2.Elapsed.TotalSeconds -gt 90) { throw ("remove round 2 took {0:N0} s (over 90 s)" -f $r2.Elapsed.TotalSeconds) }
if (-not $hold.HasExited) { & taskkill.exe /T /F /PID $hold.Id | Out-Null }
Remove-Item -LiteralPath (Join-Path $env:USERPROFILE ".moss-hold") -Recurse -Force -ErrorAction SilentlyContinue
# A rebuild still running after remove must not bring anything back: look again after it would have finished.
Start-Sleep -Seconds 60
# What the raced reset did (its own log): a member it found gone says "no such account, left".
$resetLog = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\reset-$Sid.log"
if (Test-Path -LiteralPath $resetLog) { Get-Content -LiteralPath $resetLog -Tail 4 | ForEach-Object { Write-Output "reset log: $_" } }
$left = @()
foreach ($m in $pool) {
  if (Get-LocalUser -Name $m.principal -ErrorAction SilentlyContinue) { $left += "account $($m.principal)" }
  if (Test-Path -LiteralPath (Join-Path "C:\Users" $m.principal)) { $left += "profile folder $($m.principal)" }
  $st = & $Srt status --sublayer-guid $m.sublayer | ConvertFrom-Json
  if ($st.wfp.filters -gt 0) { $left += "$($st.wfp.filters) WFP filters under $($m.sublayer)" }
}
$profiles = Get-ChildItem "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList" | Where-Object { (Get-ItemProperty $_.PSPath).ProfileImagePath -like "*\moss-sb-*" }
foreach ($k in $profiles) { $left += "ProfileList $($k.PSChildName)" }
if (Test-Path -LiteralPath $Marker) { $left += "marker $Marker" }
if (Test-Path -LiteralPath $poolState) { $left += "pool state $poolState" }
$us = & $Srt user status | ConvertFrom-Json
if ($us.persistent_grants.state -ne "none") { $left += "persistent grants: $($us.persistent_grants | ConvertTo-Json -Compress)" }
if ($us.profile_grant.state -ne "none") { $left += "profile read grant: $($us.profile_grant | ConvertTo-Json -Compress)" }
if ($left.Count -gt 0) { Write-Output "left after remove:"; $left | ForEach-Object { Write-Output "  $_" }; throw "remove left $($left.Count) thing(s)" }
Write-Output "remove left nothing: no pool account, profile, ProfileList key, WFP filter, marker, pool state or persistent grant"
# The COM launch restriction is as it was before setup, byte for byte.
$comNow = (Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -ErrorAction SilentlyContinue).MachineLaunchRestriction
$comNowText = if ($null -eq $comNow) { "none" } else { [Convert]::ToBase64String($comNow) }
$comBeforeFile = Join-Path $env:RUNNER_TEMP "moss-com-launch-before.txt"
if (Test-Path -LiteralPath $comBeforeFile) {
  $comBeforeText = (Get-Content -Raw -LiteralPath $comBeforeFile).Trim()
  Write-Output "COM launch restriction after remove equals the one before setup, byte for byte: $($comNowText -eq $comBeforeText)"
  if ($comNowText -ne $comBeforeText) { throw "sandbox remove did not leave the COM launch restriction as it was before setup" }
}
