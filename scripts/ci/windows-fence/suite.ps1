# The fenced suite as the runner's own user (an administrator), one part of it: the slice win-parts.ts gives the part, each file under its own limit.
# A part whose file ran fewer rows than it has there fails, whatever bun's exit code was.
param([Parameter(Mandatory)][string]$Part, [int]$Seconds = 4800)
. "$PSScriptRoot/lib.ps1"
$files = Get-PartFiles "suite" $Part
$env:MOSS_WIN_FENCE_E2E = "1"
$env:MOSS_WIN_FENCE_TIMING = "1"
$env:MOSS_WIN_FENCE_PART = $Part

# The admin suite's reap fixture starts MMC. Its command can end while Windows still lists
# mmc.exe for the account. The test waits for stamps on ALL accounts, including earlier rows.
# Report the same process across samples by PID and start time. Never print command lines,
# generation values or the free text in the reset log. This observation changes no task.
$reported = @{}
function Show-PoolWait([string]$When) {
  $mmc = @()
  try {
    $base = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox"
    $poolDir = Join-Path $base "pool\$Sid"
    $log = Join-Path $base "reset-$Sid.log"
    $recent = Get-Content -LiteralPath $log -Tail 10 -ErrorAction SilentlyContinue
    $mmc = @(Get-Process -Name mmc -IncludeUserName -ErrorAction SilentlyContinue)
    $pending = 0
    foreach ($file in (Get-ChildItem -LiteralPath $poolDir -Filter "moss-sb-*.gen" -File)) {
      $account = $file.BaseName
      if ($account -notmatch '^moss-sb-[0-9a-f]{6}-(?:[0-9]+|e)$') { continue }
      $gen = Get-Content -LiteralPath $file.FullName -Raw -ErrorAction SilentlyContinue
      $used = Get-Content -LiteralPath (Join-Path $poolDir "$account.used") -Raw -ErrorAction SilentlyContinue
      if (-not $gen -or -not $used -or $gen.Trim() -ne $used.Trim()) { continue }
      $pending++
      $held = @($mmc | Where-Object { $_.UserName -eq "$env:COMPUTERNAME\$account" })
      $failed = @($recent | Where-Object { $_ -like "*${account}: a process of it still runs*" }).Count
      Write-Host "[suite-b] $When / $account still used, reset reports with processes left (last 10): $failed, MMC processes: $($held.Count)"
      foreach ($p in $held) {
        Write-Host "[suite-b] $account mmc.exe pid=$($p.Id) started=$($p.StartTime) exited=$($p.HasExited) threads=$($p.Threads.Count)"
      }
      if ($held.Count -and $failed -and !$reported[$account]) {
        $reported[$account] = $true
        Write-Host "::warning::Windows still lists the admin test's MMC on $account after reset attempts. A new spawner can wait 30 s for cleanup and the test then waits up to 240 s for all accounts' stamps, even after a command on another account finishes."
      }
    }
    if (!$pending) { Write-Host "[suite-b] $When / no account with a matching used generation observed" }
  } catch { Write-Host "[suite-b] $When / pool status unavailable ($($_.Exception.GetType().Name))" }
  finally { foreach ($p in $mmc) { $p.Dispose() } }
}

$onQuiet = $null
if ($Part -eq "suite-b") {
  $onQuiet = { param($elapsed) Show-PoolWait "no test output for $elapsed s" }
}
Push-Location (Join-Path $Root "packages/core")
try {
  foreach ($f in $files) {
    $code = Invoke-Streamed "the e2e suite, part $Part ($($f.rows) rows)" (Get-Command bun).Source @("test", "--timeout", "$($f.timeoutMs)", $f.path) $Seconds -OnQuiet $onQuiet
    if ($Part -eq "suite-b") { Show-PoolWait "suite exit $code" }
    if ($code -ne 0) { throw "$($f.fails) ($($f.path), part $Part, exit $code)" }
    Assert-PartRows $Part $script:StreamedText @($f)
  }
} finally { Pop-Location }
exit 0
