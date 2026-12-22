# On a GitHub-hosted Windows runner, before a Windows acceptance or computers unit runs: take Windows Defender's real-time scanning off the
# folders this job writes and executes from, turn real-time monitoring off for the job, and print the Defender status before and after, so
# the job log shows what was actually set.
#
# Why: those units fail only on the hard line "the engine's main thread was held N s with no named step" while every row passes and the held
# block holds almost no CPU of the engine's own (5.7 s at 0.0 s CPU while a sync spawn was under way in the Windows fence; 8.9 s at 0.1 s
# CPU for a sync read of the program file). Wall time with no CPU spent by the process, on a spawn or a first read of a fresh executable,
# is real-time file scanning holding the file — not the engine, and not the machine's load (the harness's own loop was held the same way
# with the CPUs 6% busy). The runner-images Windows image already tries to disable this at build time (its Configure-WindowsDefender
# script sets DisableRealtimeMonitoring and an ExclusionPath of C:\ and D:\), but runner-images issue 14326 reports Defender may not be
# properly disabled there, and nothing in a job log says what the image's settings were. So this step sets the exclusions and the switch
# for the job itself and prints both states; a setting a runner refuses (tamper protection) is a printed warning, never a failed job.
#
# The folders: the checkout (which holds the built engine at dist\daemon\windows-x64, named again on its own), the runner temp folder and
# TEMP (where the harness keeps its homes and logs), and the packaged engine's folder as the installer lays it out
# (%LOCALAPPDATA%\Programs\MOSS Code\resources), which does not exist yet when this step runs and is excluded by name for when it does.
#
# Runner only: it refuses unless GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted, before any Defender command — a self-hosted
# runner is someone's own machine and its Defender settings are theirs. The runner is thrown away after the job; nothing is restored.
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  Write-Host "::error::win-quiet: refused: this runs on a GitHub-hosted Windows runner only (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted); nothing was changed"
  exit 2
}

function Show-DefenderState([string]$When) {
  try {
    $status = Get-MpComputerStatus -ErrorAction Stop
    Write-Host "win-quiet: $When : RealTimeProtectionEnabled=$($status.RealTimeProtectionEnabled) IsTamperProtected=$($status.IsTamperProtected) AntivirusEnabled=$($status.AntivirusEnabled)"
  } catch {
    Write-Host "win-quiet: $When : Get-MpComputerStatus unread ($($_.Exception.Message))"
  }
  try {
    $pref = Get-MpPreference -ErrorAction Stop
    $excluded = @($pref.ExclusionPath) -join "; "
    Write-Host "win-quiet: $When : DisableRealtimeMonitoring=$($pref.DisableRealtimeMonitoring) ExclusionPath=$excluded"
  } catch {
    Write-Host "win-quiet: $When : Get-MpPreference unread ($($_.Exception.Message))"
  }
}

$paths = @()
foreach ($p in @($env:GITHUB_WORKSPACE, $env:RUNNER_TEMP, $env:TEMP)) {
  if ($p) { $paths += $p }
}
if ($env:GITHUB_WORKSPACE) { $paths += Join-Path $env:GITHUB_WORKSPACE "dist\daemon\windows-x64" }
if ($env:LOCALAPPDATA) { $paths += Join-Path $env:LOCALAPPDATA "Programs\MOSS Code\resources" }
$paths = @($paths | Sort-Object -Unique)

Show-DefenderState "at the start"
foreach ($p in $paths) {
  try {
    Add-MpPreference -ExclusionPath $p -ErrorAction Stop
    Write-Host "win-quiet: excluded from real-time scanning: $p"
  } catch {
    Write-Host "::warning::win-quiet: could not exclude $p : $($_.Exception.Message)"
  }
}
try {
  Set-MpPreference -DisableRealtimeMonitoring $true -ErrorAction Stop
  Write-Host "win-quiet: real-time monitoring turned off for this job"
} catch {
  Write-Host "::warning::win-quiet: could not turn real-time monitoring off : $($_.Exception.Message)"
}
Show-DefenderState "after"
Write-Host "win-quiet: done (this runner is thrown away after the job; nothing is restored)"
