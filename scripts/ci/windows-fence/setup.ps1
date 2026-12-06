# `moss-core sandbox setup` from the protected copy, as lane M's installer runs it: the status before (not set up), setup
# twice (idempotent: the second run changes nothing and exits 0), and the status after (every pool member ready).
# With MOSS_FENCE_SETUP_ONCE=1 (the jobs that only need a ready sandbox for their own rows: the acceptance units, the
# computers unit, the peer probe): one setup, the status after it and the COM block's record, then nothing more. On a
# hosted runner a setup is about 13 minutes and a status over 2, so the whole script is about 36 minutes and this is 15.
$once = ($env:MOSS_FENCE_SETUP_ONCE -eq "1")
. "$PSScriptRoot/lib.ps1"
New-Item -ItemType Directory -Force -Path $Protected | Out-Null
Copy-Item -Force (Join-Path $Root "dist/daemon/windows-x64/moss-core.exe") $Core
Copy-Item -Force (Join-Path $Root "vendor/srt-win/srt-win.exe") $Srt
# The COM launch restriction as it is before setup (remove must leave it byte for byte), kept for remove.ps1.
function Get-ComLaunch { $v = (Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -ErrorAction SilentlyContinue).MachineLaunchRestriction; if ($null -eq $v) { "none" } else { [Convert]::ToBase64String($v) } }
$comBefore = Get-ComLaunch
Set-Content -LiteralPath (Join-Path $env:RUNNER_TEMP "moss-com-launch-before.txt") -Value $comBefore -NoNewline
Write-Output "COM launch restriction before setup: $(if ($comBefore -eq 'none') { 'absent' } else { "$($comBefore.Length) base64 chars" })"
& net.exe session 2>$null | Out-Null
$elevated = ($LASTEXITCODE -eq 0)
if (-not $once) {
  $code = Invoke-Limited "status before setup" $Core @("sandbox", "status", "--json") 300
  if ($code -eq 0) { throw "status says ready before setup" }
}
foreach ($round in $(if ($once) { @(1) } else { @(1, 2) })) {
  $code = Invoke-Limited "setup (round $round)" $Core @("sandbox", "setup") 900
  if ($code -ne 0) { throw "setup round $round exited $code" }
}
$code = Invoke-Limited "status after setup" $Core @("sandbox", "status", "--json") 300
if ($code -ne 0) { throw "status after setup exited $code" }
Write-Output "marker: $(Get-Content -Raw $Marker)"
$poolStateEarly = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\pool\$Sid"
$dcomFile = Join-Path $poolStateEarly "dcom.json"
if (-not (Test-Path -LiteralPath $dcomFile)) { throw "setup recorded no COM block (dcom.json)" }
$dcom = Get-Content -Raw -LiteralPath $dcomFile
Write-Output "COM block recorded by setup: $dcom"
if ($dcom -notmatch '"probe"\s*:\s*"refused"') { throw "setup's activation probe was not recorded as refused" }
$comAfter = Get-ComLaunch
if ($comAfter -eq $comBefore) { throw "the COM launch restriction did not change at setup" }
if ($once) { Write-Output "one setup only (MOSS_FENCE_SETUP_ONCE=1): setup's own rows run in the windows-fence jobs"; exit 0 }
# The block removed by hand (what a Windows update may do): status must say not ready; setup puts it back. Then a policy value: setup refuses.
if ($elevated) {
  if ($comBefore -eq "none") { Remove-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -ErrorAction SilentlyContinue }
  else { Set-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -Value ([Convert]::FromBase64String($comBefore)) -Type Binary }
  $code = Invoke-Limited "status with the COM block removed by hand (must NOT be ready)" $Core @("sandbox", "status", "--json") 300
  if ($code -eq 0) { throw "status says ready with the COM block removed by hand" }
  # Put the block back by hand rather than by a second setup (a setup is minutes long): the value as it was with the block in place.
  if ($comAfter -eq "none") { Remove-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -ErrorAction SilentlyContinue }
  else { Set-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Ole" -Name MachineLaunchRestriction -Value ([Convert]::FromBase64String($comAfter)) -Type Binary }
  if ((Get-ComLaunch) -ne $comAfter) { throw "the COM launch restriction with the block was not put back by hand" }
  $polKey = "HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\DCOM"
  $madeKey = -not (Test-Path -LiteralPath $polKey)
  New-Item -Path $polKey -Force | Out-Null
  New-ItemProperty -LiteralPath $polKey -Name MachineLaunchRestriction -Value "O:BAG:BAD:(A;;0x1f;;;WD)" -PropertyType String -Force | Out-Null
  try {
    $code = Invoke-Limited "setup with a group policy COM value present (must refuse and say why)" $Core @("sandbox", "setup") 900
    if ($code -eq 0) { throw "setup went on with a group policy COM value present" }
    $code = Invoke-Limited "status with a policy value present (must NOT be ready)" $Core @("sandbox", "status", "--json") 300
    if ($code -eq 0) { throw "status says ready with a policy COM value present" }
  } finally {
    Remove-ItemProperty -LiteralPath $polKey -Name MachineLaunchRestriction -ErrorAction SilentlyContinue
    if ($madeKey) { Remove-Item -LiteralPath $polKey -Force -ErrorAction SilentlyContinue }
  }
  $code = Invoke-Limited "status after the policy value is gone" $Core @("sandbox", "status", "--json") 300
  if ($code -ne 0) { throw "status after the policy value is gone exited $code" }
} else { Write-Output "not elevated: the hand-removal and policy checks run in the admin job" }
$poolState = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\pool\$Sid"
Get-ChildItem -LiteralPath $poolState | ForEach-Object { Write-Output "pool state: $($_.Name) [$((Get-Content -Raw -LiteralPath $_.FullName) -replace '\s','')]" }
& icacls.exe $poolState | ForEach-Object { Write-Output "pool acl: $_" }
# Every principal starts remade and unused: its profile there (the warm-up's), a generation, an empty used record.
foreach ($m in Get-Pool) {
  $sidOf = (Get-LocalUser -Name $m.principal).SID.Value
  $k = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sidOf"
  if (-not (Test-Path $k)) { throw "$($m.principal) has no profile after setup" }
  $gen = (Get-Content -Raw -LiteralPath (Join-Path $poolState "$($m.principal).gen")).Trim()
  if ($gen -notmatch '^[0-9a-f]{32}$') { throw "$($m.principal) has no generation after setup" }
}

# The reset task (SYSTEM), as the daemon starts it after a command, on a principal marked used: its profile is
# remade (deleted, made again by CreateProfile) and it gets a new generation; the others are left as they are.
$m1 = (Get-Pool)[0].principal
$genFile = Join-Path $poolState "$m1.gen"; $usedFile = Join-Path $poolState "$m1.used"
$before = (Get-Content -Raw -LiteralPath $genFile).Trim()
Set-Content -LiteralPath $usedFile -Value $before -NoNewline
$sw = [Diagnostics.Stopwatch]::StartNew()
& schtasks.exe /run /tn "MOSS Sandbox Reset $Sid" | Out-Null
do { Start-Sleep -Milliseconds 500; $st = (Get-ScheduledTask -TaskName "MOSS Sandbox Reset $Sid").State } while ($st -eq "Running" -or ((Get-Content -Raw -LiteralPath $genFile).Trim() -eq $before -and $sw.Elapsed.TotalSeconds -lt 120))
$sw.Stop()
$info = Get-ScheduledTaskInfo -TaskName "MOSS Sandbox Reset $Sid"
$after = (Get-Content -Raw -LiteralPath $genFile).Trim()
Write-Output ("timing: the reset task remakes one used principal (SYSTEM) {0} ms; result {1}" -f $sw.ElapsedMilliseconds, $info.LastTaskResult)
$resetLog = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\reset-$Sid.log"
if (Test-Path -LiteralPath $resetLog) { Get-Content -LiteralPath $resetLog | ForEach-Object { Write-Output "reset log: $_" } }
if ($info.LastTaskResult -ne 0) { throw "the reset task exited $($info.LastTaskResult)" }
if ($after -eq $before) { throw "the reset task didn't remake $m1 (its generation is unchanged)" }
$sid1 = (Get-LocalUser -Name $m1).SID.Value
if (-not (Test-Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid1")) { throw "$m1 has no profile after the reset" }
Write-Output "the reset task remade $m1 as SYSTEM and left the others"
