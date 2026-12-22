# Runs a command as a fresh standard (non-administrator) local user on a GitHub-hosted Windows runner, for lead L13's parity rows
# (.github/workflows/parity.yml, "parity · windows (standard user)"): its own profile loaded, its own TEMP/TMP/USERPROFILE/HOME,
# unelevated, Developer Mode off (what an ordinary Windows person is). It prints who the user is and what the user's groups and
# Developer Mode are before the command, prints the command's output into the job log, and exits with the command's exit code.
# The user and its password are made here, for this job alone; the password is never printed or written.
#   as-standard-user.ps1 -Dir <working folder> -Seconds <limit> -Command <cmd.exe line>
param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [Parameter(Mandatory = $true)][string]$Command,
  [int]$Seconds = 1800
)
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  Write-Host "::error::this script makes a local user and changes the machine: it runs on a GitHub-hosted runner only"
  exit 2
}
$Root = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$name = "mossparity"

# Developer Mode lets a standard user make symlinks; a normal Windows person has it off.
$devKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
$dev = (Get-ItemProperty -Path $devKey -Name AllowDevelopmentWithoutDevLicense -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
Write-Host "Developer Mode (AllowDevelopmentWithoutDevLicense) on the runner: $(if ($null -eq $dev) { 'not set' } else { $dev })"
if ($dev -eq 1) {
  Set-ItemProperty -Path $devKey -Name AllowDevelopmentWithoutDevLicense -Value 0
  $dev = (Get-ItemProperty -Path $devKey -Name AllowDevelopmentWithoutDevLicense).AllowDevelopmentWithoutDevLicense
  Write-Host "Developer Mode was on: switched it off on this runner; now $dev"
}

$exit = 1
$ci = "C:\moss-parity"
try {
  $bytes = New-Object byte[] 24; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secure = ConvertTo-SecureString ("Aa1!" + [Convert]::ToBase64String($bytes)) -AsPlainText -Force
  New-LocalUser -Name $name -Password $secure -PasswordNeverExpires -AccountNeverExpires | Out-Null
  Add-LocalGroupMember -Group "Users" -Member $name -ErrorAction SilentlyContinue
  $sid = (Get-LocalUser -Name $name).SID.Value
  $memberOf = @()
  foreach ($g in Get-LocalGroup) {
    $in = @(Get-LocalGroupMember -Group $g.Name -ErrorAction SilentlyContinue | Where-Object { $_.SID.Value -eq $sid })
    if ($in.Count -gt 0) { $memberOf += $g.Name }
  }
  Write-Host "the user $name ($sid) is a member of: $($memberOf -join ', ')"
  if ($memberOf -contains "Administrators") { throw "the user is in Administrators" }

  # What the user needs, on this runner only: the checkout and the folder of the working copy of bun and the log.
  New-Item -ItemType Directory -Force -Path $ci | Out-Null
  & icacls $ci /grant "*${sid}:(OI)(CI)M" | Out-Null
  & icacls $Root /grant "*${sid}:(OI)(CI)RX" | Out-Null
  & icacls $Dir /grant "*${sid}:(OI)(CI)M" | Out-Null
  $bunExe = Join-Path $ci "bun.exe"
  Copy-Item -Force (Get-Command bun).Source $bunExe

  $cmd = Join-Path $ci "run.cmd"; $log = Join-Path $ci "run.log"
  Remove-Item -Force -ErrorAction SilentlyContinue $log
  $profileDir = "C:\Users\$name"
  # Start-Process -Credential hands the child this (administrator's) environment block: the user's own folders are set here, as a logon would set them.
  $lines = @(
    "@echo off",
    "set USERPROFILE=$profileDir", "set HOME=$profileDir", "set USERNAME=$name",
    "set APPDATA=$profileDir\AppData\Roaming", "set LOCALAPPDATA=$profileDir\AppData\Local",
    "set TEMP=$profileDir\AppData\Local\Temp", "set TMP=$profileDir\AppData\Local\Temp",
    "set HOMEDRIVE=C:", "set HOMEPATH=\Users\$name",
    "set PATH=$ci;%PATH%",
    "whoami",
    "whoami /groups",
    "cd /d `"$Dir`"",
    $Command,
    "set rc=%ERRORLEVEL%",
    "echo exit=%rc%",
    "exit /b %rc%"
  )
  Set-Content -Path $cmd -Encoding ascii -Value $lines
  $cred = New-Object System.Management.Automation.PSCredential($name, $secure)
  $p = Start-Process -FilePath "cmd.exe" -ArgumentList "/d /c $cmd > $log 2>&1" -Credential $cred -LoadUserProfile -WindowStyle Hidden -PassThru
  $null = $p.Handle  # cached right away: without it ExitCode can read $null once the process is gone
  if (-not $p.WaitForExit($Seconds * 1000)) {
    & taskkill.exe /T /F /PID $p.Id | Out-Null
    Write-Host "::error::the command was ended by its time limit after $Seconds s"
  } else {
    $p.WaitForExit()
    $procExit = $p.ExitCode
    $logExit = $null
    if (Test-Path $log) {
      $m = [regex]::Matches((Get-Content $log -Raw), "(?m)^exit=(\d+)\s*$")
      if ($m.Count -gt 0) { $logExit = [int]$m[$m.Count - 1].Groups[1].Value }
    }
    Write-Host "== as $name (standard user, unelevated): process exit code $(if ($null -eq $procExit) { '<none>' } else { $procExit }), exit= line in the log $(if ($null -eq $logExit) { '<none>' } else { $logExit })"
    if ($null -eq $procExit) { Write-Host "::error::the process exit code is missing" }
    elseif ($null -eq $logExit) { Write-Host "::error::the log has no exit= line (the command did not finish)" }
    elseif ($procExit -eq 0 -and $logExit -eq 0) { $exit = 0 }
    else { $exit = if ($procExit -ne 0) { $procExit } else { $logExit } }
  }
  if (Test-Path $log) { Get-Content $log | Write-Host }
} finally {
  Get-LocalUser -Name $name -ErrorAction SilentlyContinue | Remove-LocalUser -ErrorAction SilentlyContinue
}
if ($exit -ne 0) { Write-Host "::error::the command failed as the standard user (exit $exit)" }
exit $exit
