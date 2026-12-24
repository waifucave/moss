# On a GitHub-hosted Windows runner, before a sandbox is set up on it: PowerShell finds a command in the time it takes on a
# person's computer. MOSS's setup, its status, its removal and the SYSTEM task that remakes an account after a command each start
# Windows PowerShell with a clean environment. The first cmdlet such a process names is looked for in every module folder of the
# machine, and a process that short keeps no index of what it read, so the next one reads them all again. The runner image adds
# large modules of its own to those folders (cloud toolkits, analysers), which Windows as a person has it does not hold: they are
# set aside here (moved on the same disk, nothing deleted). What Windows itself ships with stays, and what is left is printed.
#
# Runner only: it refuses unless GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted, as win-quiet.ps1 does.
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  Write-Host "::error::win-modules: refused: this runs on a GitHub-hosted Windows runner only (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted); nothing was changed"
  exit 2
}
# What a Windows installation has in %ProgramFiles%\WindowsPowerShell\Modules (its own modules live under System32 and are not looked at here).
$windowsOwn = @("Microsoft.PowerShell.Operation.Validation", "PackageManagement", "Pester", "PowerShellGet", "PSReadline")
$programModules = Join-Path $env:ProgramFiles "WindowsPowerShell\Modules"
$machinePath = [Environment]::GetEnvironmentVariable("PSModulePath", "Machine")
Write-Host "win-modules: the machine's module folders: $machinePath"
$aside = Join-Path $env:SystemDrive "\runner-image-modules"
New-Item -ItemType Directory -Force -Path $aside | Out-Null

function Measure-Lookup([string]$When) {
  # As MOSS starts it: no profile, a clean environment, one cmdlet.
  $b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("Test-Path -LiteralPath C:\ | Out-Null"))
  $psi = [Diagnostics.ProcessStartInfo]::new((Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"), "-NoProfile -NoLogo -NonInteractive -EncodedCommand $b64")
  $psi.UseShellExecute = $false
  $psi.Environment.Clear()
  foreach ($n in "SystemRoot", "SystemDrive", "ProgramFiles", "ProgramData", "PATH", "TEMP", "TMP", "windir") { $v = [Environment]::GetEnvironmentVariable($n); if ($v) { $psi.Environment[$n] = $v } }
  $sw = [Diagnostics.Stopwatch]::StartNew(); $p = [Diagnostics.Process]::Start($psi); $p.WaitForExit(); $sw.Stop()
  Write-Host ("win-modules: {0}: a clean Windows PowerShell runs one cmdlet in {1} ms (exit {2})" -f $When, $sw.ElapsedMilliseconds, $p.ExitCode)
}
Measure-Lookup "as the image has it"
$folders = @("$machinePath" -split ";" | Where-Object { $_ } | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd("\") }) + @($programModules, (Join-Path $env:SystemDrive "\Modules")) | Sort-Object -Unique
$system = Join-Path $env:SystemRoot "System32\WindowsPowerShell"
$pwsh = Join-Path $env:ProgramFiles "PowerShell"
foreach ($f in $folders) {
  if (-not (Test-Path -LiteralPath $f)) { Write-Host "win-modules: $f is not there"; continue }
  if ($f.StartsWith($system, [StringComparison]::OrdinalIgnoreCase) -or $f.StartsWith($pwsh, [StringComparison]::OrdinalIgnoreCase)) { Write-Host "win-modules: $f stays"; continue }
  foreach ($e in (Get-ChildItem -LiteralPath $f -Force -Directory)) {
    if ($f -ieq $programModules -and $windowsOwn -contains $e.Name) { Write-Host "win-modules: $f\$($e.Name) stays (Windows' own)"; continue }
    try {
      Move-Item -LiteralPath $e.FullName -Destination (Join-Path $aside "$(($f -replace '[:\\ ]', '_'))_$($e.Name)") -ErrorAction Stop
      Write-Host "win-modules: set aside: $f\$($e.Name)"
    } catch { Write-Host "::warning::win-modules: could not set aside $f\$($e.Name): $($_.Exception.Message)" }
  }
}
Measure-Lookup "as a person's computer has it"
