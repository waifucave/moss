# On a GitHub-hosted Windows runner, before an engine is measured on it: a new Windows account's profile is made the size a
# person's computer makes it. After every fenced command the sandbox's reset deletes that account's profile and has Windows
# make it again from the default profile (packages/core/src/fence/win-sandbox.ts `remakeProfileArgs`), which copies
# everything in it. The runner image keeps its own toolchains there: 760 files, 1,167 MB on 2026-12-22 (.rustup 889 MB,
# .dotnet 174 MB, .cargo 12 MB), so each bot command made Windows write 1.2 GB to the system disk. In run 50970884092 the
# two units did that 57 times (9 to 49 s each). In the packaged one a disk transfer took 6 ms on average outside a remake, 29 ms
# under one and 288 ms at worst, and both engines and the harness stood still for seconds with no work of their own. Windows
# as a person has it holds no toolchains in its default profile, so they are set aside here (moved on the same disk, nothing deleted): the folders at its top whose name starts with
# a dot, which Windows itself never makes. All else stays, the reset itself is the product's own, and what is left is printed.
#
# Runner only: it refuses unless GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted, as win-quiet.ps1 does.
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  Write-Host "::error::win-default-profile: refused: this runs on a GitHub-hosted Windows runner only (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted); nothing was changed"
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
$aside = Join-Path $env:SystemDrive "\runner-image-toolchains"
New-Item -ItemType Directory -Force -Path $aside | Out-Null
foreach ($e in (Get-ChildItem -LiteralPath $default -Force -Directory | Where-Object { $_.Name.StartsWith(".") })) {
  try {
    Move-Item -LiteralPath $e.FullName -Destination (Join-Path $aside $e.Name) -ErrorAction Stop
    Write-Host "win-default-profile: set aside: $($e.Name)"
  } catch { Write-Host "::warning::win-default-profile: could not set aside $($e.Name): $($_.Exception.Message)" }
}
Show-Default "as a person's computer has it"
