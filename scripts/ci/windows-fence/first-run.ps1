# The first-run setup from what a person has after the installer: the engine and the launcher beside it in the install's resources\daemon, and NO
# protected copy. The rows (packages/core/test/fence/win-first-run.e2e.test.ts) press the product's own button through its own service: a No leaves the
# sentence; the real Windows prompt (the runner's account is an administrator without the consent screen, so it answers itself) sets the sandbox
# up; a bot's Bash and PowerShell then run; an update that changes nothing the sandbox must match asks nothing; Repair runs the step again.
# Then `sandbox remove` and a check that nothing is left. The real installer's layout is read back by the installers job (install-check.ts).
. "$PSScriptRoot/lib.ps1"
$install = Join-Path $env:LOCALAPPDATA "Programs\MOSS Code\resources\daemon"
New-Item -ItemType Directory -Force -Path $install | Out-Null
Copy-Item -Force (Join-Path $Root "dist/daemon/windows-x64/moss-core.exe") (Join-Path $install "moss-core.exe")
Copy-Item -Force (Join-Path $Root "vendor/srt-win/srt-win.exe") (Join-Path $install "srt-win.exe")
if (Test-Path -LiteralPath $Protected) { throw "a protected copy exists before the first run: $Protected" }
Write-Output "installed layout: $((Get-ChildItem -LiteralPath $install | ForEach-Object Name) -join ', '); no protected copy"
$env:MOSS_FIRST_RUN_E2E = "1"
$env:MOSS_FIRST_RUN_INSTALL = $install
Push-Location (Join-Path $Root "packages/core")
try {
  $code = Invoke-Streamed "the first-run rows" (Get-Command bun).Source @("test", "--timeout", "2400000", "test/fence/win-first-run.e2e.test.ts") 5400
} finally { Pop-Location }
if ($code -ne 0) { exit 1 }
