# CI only (lane WM): WinFsp's block with the real fence, on a GitHub Windows runner. The compiled moss-core (this job's
# build has WINFSP_BLOCK on; a package never does) is set up from its protected copy with `moss-core sandbox setup`; a
# bot's fenced commands run while WinFsp changes under them (packages/core/test/fence/win-winfsp.e2e.test.ts); then
# `moss-core sandbox remove`, and what it put back is compared with what was there before setup. One `[wm]` line a fact.
#   fence.ps1 -Helper <moss-mount.exe>
param([string]$Helper)
$env:WM_PROBE = '1'
. "$PSScriptRoot/lib.ps1"
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../../../..')).Path
$Helper = (Resolve-Path $Helper).Path
$Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$Protected = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "MOSS Sandbox\$Sid"
$Core = Join-Path $Protected 'moss-core.exe'
$PoolDir = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) "MOSS Sandbox\pool\$Sid"
$Repair = "MOSS WinFsp Repair $Sid"

Section 'fence.install' { Fact 'fence.install' (Install-WinFsp '') }
$msi = Join-Path $env:RUNNER_TEMP "winfsp-$WinFspVersion.msi"
$fsptool = (Get-ChildItem 'C:\Program Files (x86)\WinFsp' -Recurse -Filter 'fsptool-x64.exe' | Select-Object -First 1).FullName
# The driver loaded once, as on any computer where WinFsp was used (Windows makes the class key then).
Fact 'fence.firstLoad' (Brief (& $Helper --probe-create 2>&1) 200)

# The class value's own SYSTEM tasks, for these rows only: read it (the helper's --class-get) and set it.
$pb = 'C:\wmp\prot'; $st = 'C:\wmp\prot-state'
New-Item -ItemType Directory -Force -Path $pb, $st | Out-Null
Copy-Item -Force $Helper "$pb\moss-mount.exe"
icacls $pb /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
icacls $st /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
Set-Content -Path "$st\class-set.ps1" -Value @'
param([string]$v)
$k = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties'
if (-not (Test-Path -LiteralPath $k)) { New-Item -Path $k -Force | Out-Null }
if ($v -eq 'absent') { Remove-ItemProperty -LiteralPath $k -Name Security -ErrorAction SilentlyContinue; exit 0 }
if ($v.StartsWith('O:') -or $v.StartsWith('D:')) { $sd = [Security.AccessControl.RawSecurityDescriptor]::new($v); $b = New-Object byte[] $sd.BinaryLength; $sd.GetBinaryForm($b, 0) } else { $b = [Convert]::FromBase64String($v) }
Set-ItemProperty -LiteralPath $k -Name Security -Value ([byte[]]$b) -Type Binary
'@
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'WM Class Get' -Principal $principal -Force -Action (New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/d /c `"`"$pb\moss-mount.exe`" --class-get > $st\class-get.txt 2>&1`"") | Out-Null
Register-ScheduledTask -TaskName 'WM Class Set' -Principal $principal -Force -Action (New-ScheduledTaskAction -Execute 'powershell' -Argument "-NoProfile -ExecutionPolicy Bypass -File $st\class-set.ps1 absent") | Out-Null
function ClassNow { Remove-Item -Force "$st\class-get.txt" -ErrorAction SilentlyContinue; Start-ScheduledTask -TaskName 'WM Class Get'; for ($i = 0; $i -lt 50 -and -not (Test-Path "$st\class-get.txt"); $i++) { Start-Sleep -Milliseconds 200 }; Start-Sleep -Milliseconds 500; (Get-Content -Raw "$st\class-get.txt" -ErrorAction SilentlyContinue) }
function B64Of([string]$t) { if ($t -match '\(b64 ([^)]*)\)') { $matches[1] } elseif ($t -match 'class: absent') { 'absent' } else { 'unread' } }
function SvcSd { $n = (Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name; "$n " + ((sc.exe sdshow $n 2>&1 | Out-String).Trim()) }
$before = ClassNow
$classOriginal = B64Of $before
Fact 'fence.before' @{ class = (Brief $before 300); service = (SvcSd) }

# The protected copy (as MOSS's installer leaves it), the helper beside it, and beside bun.exe for the test run from
# source (the fence's default check looks for the helper beside the running engine).
New-Item -ItemType Directory -Force -Path $Protected | Out-Null
Copy-Item -Force (Join-Path $Root 'dist/daemon/windows-x64/moss-core.exe') $Core
Copy-Item -Force (Join-Path $Root 'vendor/srt-win/srt-win.exe') (Join-Path $Protected 'srt-win.exe')
Copy-Item -Force $Helper (Join-Path $Protected 'moss-mount.exe')
Copy-Item -Force $Helper (Join-Path (Split-Path (Get-Command bun).Source) 'moss-mount.exe')

Section 'fence.setup' {
  $r = Wait-Limited (Start-Limited $Core @('sandbox', 'setup')) 1500 6000
  $lines = @(Get-Content "$($r.f).out", "$($r.f).err" -ErrorAction SilentlyContinue | Where-Object { $_ -match 'WinFsp|refused|failed' })
  Fact 'fence.setup' @{ rc = $r.rc; winfsp = $lines; result = $r.result }
  Fact 'fence.setup.record' (Brief (Get-Content -Raw (Join-Path $PoolDir 'winfsp.json') -ErrorAction SilentlyContinue) 1200)
  Fact 'fence.setup.repairTask' (Brief (schtasks /query /tn $Repair /fo list 2>&1) 300)
  Fact 'fence.setup.service' (SvcSd)
  # Every sandbox account setup made (the escape account for network opens included) is in the sandbox group: the
  # denies name the group, and an account outside it would be denied nothing.
  $marker = Get-Content -Raw (Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) "MOSS Sandbox\markers\$Sid.json") | ConvertFrom-Json
  $inGroup = @(net localgroup sandbox-runtime-users 2>&1 | ForEach-Object { "$_".Trim() })
  $members = @($marker.members | ForEach-Object { @{ principal = $_.principal; network = [bool]$_.network; inGroup = ($inGroup -contains $_.principal) } })
  Fact 'fence.setup.membersInGroup' $members
  if (@($members | Where-Object { -not $_.inGroup }).Count -gt 0 -or $members.Count -eq 0) { $script:setupFailed = $true }
}

Section 'fence.e2e' {
  $env:MOSS_WINFSP_E2E = '1'
  $env:WM_MSI = $msi
  $env:WM_FSPTOOL = $fsptool
  $env:WM_HELPER = $Helper
  $env:WM_GROUP = (New-Object System.Security.Principal.NTAccount('sandbox-runtime-users')).Translate([System.Security.Principal.SecurityIdentifier]).Value
  $env:WM_CLASS_SET = "$st\class-set.ps1"
  $env:WM_CLASS_GET_OUT = "$st\class-get.txt"
  $env:WM_CLASS_ORIGINAL = $classOriginal
  Push-Location (Join-Path $Root 'packages/core')
  try { & bun test --timeout 3000000 test/fence/win-winfsp.e2e.test.ts 2>&1 | ForEach-Object { "$_" } } finally { Pop-Location }
  $script:e2eExit = $LASTEXITCODE
  Fact 'fence.e2e.exit' $script:e2eExit
}

Section 'fence.remove' {
  $svcBefore = Get-Content -Raw (Join-Path $env:RUNNER_TEMP 'wm-service-after-reinstall.txt') -ErrorAction SilentlyContinue
  $r = Wait-Limited (Start-Limited $Core @('sandbox', 'remove')) 1200 6000
  $lines = @(Get-Content "$($r.f).out", "$($r.f).err" -ErrorAction SilentlyContinue | Where-Object { $_ -match 'WinFsp|refused|failed|couldn' })
  Fact 'fence.remove' @{ rc = $r.rc; winfsp = $lines; result = $r.result }
  $after = ClassNow
  $svcNow = SvcSd
  Fact 'fence.remove.byteForByte' @{ class = ((B64Of $after) -eq $classOriginal); classBefore = $classOriginal; classAfter = (B64Of $after); service = ($null -ne $svcBefore -and $svcNow.Trim() -eq $svcBefore.Trim()); serviceNow = $svcNow; serviceBeforeSetup = $svcBefore }
  Fact 'fence.remove.repairTaskGone' ((schtasks /query /tn $Repair 2>&1 | Out-String) -match 'cannot find|ERROR')
  Fact 'fence.remove.recordGone' (-not (Test-Path (Join-Path $PoolDir 'winfsp.json')))
}
# A failing row fails the job (the rows above are printed whatever happens).
if ($script:e2eExit -ne 0 -or $script:setupFailed) { exit 1 }
exit 0
