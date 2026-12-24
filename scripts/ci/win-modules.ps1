# On a GitHub-hosted Windows runner, before a sandbox is set up on it: Windows PowerShell finds a command in the time it takes on a
# person's computer. MOSS's sandbox setup, its status, its removal and the SYSTEM task that remakes an account after every command
# each start Windows PowerShell with a clean environment, and the first cmdlet such a process names is looked for in every module
# folder of the machine. A process that short keeps no index of what it read, so the next one reads them all again. The runner image
# adds its own toolkits to those folders (Az, Microsoft.Graph, AWSPowerShell, SqlServer and some 40 more), which Windows as a person
# has it doesn't hold: measured on 2026-12-24 (run 51631383621), one cmdlet took 25 to 39 s with them and 0.3 to 0.4 s without, a
# sandbox setup 650 to 840 s with them and 59 s without, and an account's reset 12 to 37 s with them and 2.5 to 6.5 s without (the
# last two with win-default-profile.ps1 too). So they are set aside here (moved on the same disk, nothing deleted). What Windows
# itself ships with stays, as does PowerShell 7's own folder, and what is left is measured and printed.
#
# Runner only: it refuses unless GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted, as win-quiet.ps1 does.
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  Write-Host "::error::win-modules: refused: this runs on a GitHub-hosted Windows runner only (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted); nothing was changed"
  exit 2
}
# What a Windows installation has in %ProgramFiles%\WindowsPowerShell\Modules; the rest of its modules are under System32, which is not touched.
$windowsOwn = @("Microsoft.PowerShell.Operation.Validation", "PackageManagement", "Pester", "PowerShellGet", "PSReadLine")
$programModules = Join-Path $env:ProgramFiles "WindowsPowerShell\Modules"
$keep = @((Join-Path $env:SystemRoot "System32\WindowsPowerShell"), (Join-Path $env:ProgramFiles "PowerShell"))
$aside = Join-Path $env:SystemDrive "\runner-image-modules"
New-Item -ItemType Directory -Force -Path $aside | Out-Null

$machinePath = [Environment]::GetEnvironmentVariable("PSModulePath", "Machine")
Write-Host "win-modules: the machine's module folders: $machinePath"
$folders = @(@("$machinePath" -split ";" | Where-Object { $_ } | ForEach-Object { [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($_)).TrimEnd("\") }) + $programModules | Sort-Object -Unique)
$n = 0
foreach ($f in $folders) {
  if (-not (Test-Path -LiteralPath $f)) { Write-Host "win-modules: ${f}: not there"; continue }
  if ($keep | Where-Object { $f.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }) { Write-Host "win-modules: ${f}: stays"; continue }
  $n++
  $to = Join-Path $aside "$n"
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  $moved = @(); $left = @()
  foreach ($e in (Get-ChildItem -LiteralPath $f -Force -Directory)) {
    if ($f -ieq $programModules -and $windowsOwn -contains $e.Name) { $left += $e.Name; continue }
    try { Move-Item -LiteralPath $e.FullName -Destination (Join-Path $to $e.Name) -ErrorAction Stop; $moved += $e.Name }
    catch { $left += $e.Name; Write-Host "::warning::win-modules: could not set aside $($e.FullName): $($_.Exception.Message)" }
  }
  Write-Host "win-modules: ${f}: $($moved.Count) set aside; left: $(if ($left.Count) { $left -join ', ' } else { 'none' })"
}

# As MOSS starts it: no profile, a clean environment, one cmdlet.
$b64 = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("Test-Path -LiteralPath C:\ | Out-Null"))
$start = [Diagnostics.ProcessStartInfo]::new((Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"), "-NoProfile -NoLogo -NonInteractive -EncodedCommand $b64")
$start.UseShellExecute = $false
$start.Environment.Clear()
foreach ($v in "SystemRoot", "windir", "SystemDrive", "PATH", "TEMP", "TMP", "ProgramData", "LOCALAPPDATA") { $x = [Environment]::GetEnvironmentVariable($v); if ($x) { $start.Environment[$v] = $x } }
$sw = [Diagnostics.Stopwatch]::StartNew(); $p = [Diagnostics.Process]::Start($start); $p.WaitForExit(); $sw.Stop()
Write-Host "win-modules: a clean Windows PowerShell now runs one cmdlet in $($sw.ElapsedMilliseconds) ms (exit $($p.ExitCode))"
exit 0
