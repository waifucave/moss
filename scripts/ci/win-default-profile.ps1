# On a GitHub-hosted Windows runner: what a new Windows account's profile is made from. After every fenced command the
# sandbox's reset deletes that account's profile and has Windows make it again from the default profile
# (packages/core/src/fence/win-sandbox.ts `remakeProfileArgs`), which copies everything in it. A person's default profile is
# a few MB. This prints the runner image's: files and MB, whole and by top-level entry (names of the image's own folders).
#
# Runner only: it refuses unless GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted, as win-quiet.ps1 does.
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  Write-Host "::error::win-default-profile: refused: this runs on a GitHub-hosted Windows runner only (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted); nothing was read"
  exit 2
}
$default = (Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList").Default
if (-not $default -or -not (Test-Path -LiteralPath $default)) { throw "win-default-profile: the default profile's folder can't be read" }

# Files and bytes under a path, never through a link or a junction (the profile has old names that point back into it).
function Measure-Tree([string]$Path) {
  $files = 0; $bytes = [long]0
  $todo = [Collections.Generic.Stack[string]]::new()
  $top = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  if ($null -eq $top -or ($top.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return @(0, [long]0) }
  if (-not $top.PSIsContainer) { return @(1, [long]$top.Length) }
  $todo.Push($Path)
  while ($todo.Count -gt 0) {
    foreach ($e in (Get-ChildItem -LiteralPath $todo.Pop() -Force -ErrorAction SilentlyContinue)) {
      if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
      if ($e.PSIsContainer) { $todo.Push($e.FullName) } else { $files++; $bytes += $e.Length }
    }
  }
  return @($files, $bytes)
}
function Show-Default([string]$When) {
  $rows = foreach ($e in (Get-ChildItem -LiteralPath $default -Force)) {
    $m = Measure-Tree $e.FullName
    [pscustomobject]@{ Name = $e.Name; Files = $m[0]; Bytes = $m[1] }
  }
  $files = ($rows | Measure-Object Files -Sum).Sum; $bytes = ($rows | Measure-Object Bytes -Sum).Sum
  Write-Host ("win-default-profile: {0}: a new account's profile copies {1} files, {2:F1} MB" -f $When, $files, ($bytes / 1MB))
  $rows | Sort-Object Bytes -Descending | Where-Object Files -gt 0 | Select-Object -First 12 | ForEach-Object { Write-Host ("win-default-profile:   {0}: {1} files, {2:F1} MB" -f $_.Name, $_.Files, ($_.Bytes / 1MB)) }
}
Show-Default "as the image has it"
