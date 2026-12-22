# The MSVC toolset and Windows SDK the srt-win launcher pin was measured on, held fixed whatever the hosted image carries.
#
# The launcher links a static CRT (libcmt, libvcruntime) and is linked by link.exe, so its bytes follow the exact MSVC build.
# A hosted Windows image services its default toolset in place (the same 14.5x line, a newer build) with each Visual Studio
# update, so "the toolset on the image" is not a fixed input. This installs Visual Studio Build Tools at the pinned fixed
# version into its own folder (a different product from the image's Enterprise, so the two sit side by side and the image's
# is left alone), then loads that instance's compiler environment (vcvarsall) into this process: rustc and the cc crate take
# link.exe, cl.exe and the lib/include paths from it, and every child process (build-srt-win.ps1, cargo) inherits it.
#
# Pinned: Visual Studio 18.12.1 Build Tools, product build 18.12.12412.261: the release the images 20261123 to 20261207 carried
# (their VC.Tools component 18.12.12405.243), the toolset the pins in packages/core/src/fence/windows-launcher.ts (SRT_WIN_PINS)
# were measured on. The bootstrapper is the fixed-version one
# Microsoft publishes for that release (learn.microsoft.com/visualstudio/releases/2026/release-history); its URL carries its
# SHA-256, which is checked here before it runs. Bumping this is a deliberate act together with a new SRT_WIN_PINS.
$ErrorActionPreference = "Stop"

$script:PinnedMsvc = [ordered]@{
  Url = "https://download.visualstudio.microsoft.com/download/pr/646c5a89-4d3a-4f43-985e-9c4c6771f304/6a3058c089e2564cac188178cf918d4cca106ea007f04c9f8bc52d7f5d7fe20f/vs_BuildTools.exe"
  Sha256 = "6a3058c089e2564cac188178cf918d4cca106ea007f04c9f8bc52d7f5d7fe20f"
  InstallationVersion = "18.12.12412.261"
  ToolsetVersion = "14.52.37025"
  Sdk = "10.0.26100.0"
  Root = "C:\msvc-pin\18.12.1"
}

function Get-VsInstances {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
  if (-not (Test-Path -LiteralPath $vswhere)) { return @() }
  $json = & $vswhere -products * -format json
  if (-not $json) { return @() }
  # One item per instance. Windows PowerShell 5.1 (build-srt-win.ps1 runs under it) hands a JSON ARRAY back as ONE object, so with a second
  # instance on the image (the image's own Enterprise 18.13 beside the pinned 18.12) the one item was both instances: its `installationPath`
  # and `installationVersion` read as lists, the path filter let it through as "one instance at the pin", and the version check saw
  # "18.12.12412.261 18.13.12503.80" (the lane-int run 49609987343). Piping the result through ForEach-Object unrolls it in either shell.
  return @($json | ConvertFrom-Json | ForEach-Object { $_ })
}

function Install-PinnedBuildTools([string]$Arch) {
  $p = $script:PinnedMsvc
  $vcvars = Join-Path $p.Root "VC\Auxiliary\Build\vcvarsall.bat"
  if (Test-Path -LiteralPath $vcvars) { Write-Output "pinned-msvc: already installed at $($p.Root)"; return }
  $dl = Join-Path $env:TEMP "vs_BuildTools-18.12.1.exe"
  for ($i = 1; $i -le 3; $i++) {
    try { Invoke-WebRequest -UseBasicParsing -Uri $p.Url -OutFile $dl; break } catch { if ($i -eq 3) { throw }; Start-Sleep -Seconds (5 * $i) }
  }
  $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $dl).Hash.ToLower()
  if ($got -ne $p.Sha256) { throw "pinned-msvc: the Build Tools bootstrapper's SHA-256 is $got, expected $($p.Sha256)" }
  $components = @("Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "Microsoft.VisualStudio.Component.Windows11SDK.26100")
  if ($Arch -eq "arm64") { $components += "Microsoft.VisualStudio.Component.VC.Tools.ARM64" }
  $installArgs = @("--quiet", "--wait", "--norestart", "--nocache", "--installPath", $p.Root)
  foreach ($c in $components) { $installArgs += @("--add", $c) }
  Write-Output "pinned-msvc: installing Visual Studio Build Tools $($p.InstallationVersion) at $($p.Root) ($($components -join ', '))"
  # Exit 1 is Microsoft's installer ending by itself (an exception of its own, run 51017746076) before it installed anything: it runs
  # once more. Any other failure, and a second exit 1, fails the step; what was installed is checked against the pin either way.
  for ($try = 1; $try -le 2; $try++) {
    $started = Get-Date
    $proc = Start-Process -FilePath $dl -ArgumentList $installArgs -Wait -PassThru
    Write-Output "pinned-msvc: the installer exited $($proc.ExitCode) after $([int]((Get-Date) - $started).TotalSeconds) s (try $try of 2)"
    if ($proc.ExitCode -ne 1) { break }
    if ($try -eq 1) { Write-Output "::warning::pinned-msvc: Visual Studio's installer ended by itself (exit 1); it runs once more" }
  }
  if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) {
    foreach ($log in @(Get-ChildItem -Path $env:TEMP -Filter "dd_*.log" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 2)) {
      Write-Output "pinned-msvc: tail of $($log.Name)"
      Get-Content -LiteralPath $log.FullName -Tail 25 | ForEach-Object { Write-Output "  $_" }
    }
    throw "pinned-msvc: the Build Tools install failed (exit $($proc.ExitCode))"
  }
  if (-not (Test-Path -LiteralPath $vcvars)) { throw "pinned-msvc: no vcvarsall.bat at $vcvars after the install" }
}

function Import-PinnedMsvcEnvironment([string]$Arch) {
  $p = $script:PinnedMsvc
  $mine = @(Get-VsInstances | Where-Object { $_.installationPath.TrimEnd('\') -ieq $p.Root })
  if ($mine.Count -ne 1) { throw "pinned-msvc: $($mine.Count) Visual Studio instance(s) registered at $($p.Root), expected 1" }
  # Exact: ONE string, equal to the pin. A list of versions (two instances read as one) is a failure, never a match.
  if ($mine[0].installationVersion -isnot [string] -or $mine[0].installationVersion -cne $p.InstallationVersion) { throw "pinned-msvc: the instance at $($p.Root) is $($mine[0].installationVersion), expected $($p.InstallationVersion)" }
  $vcvars = Join-Path $p.Root "VC\Auxiliary\Build\vcvarsall.bat"
  # The host-native toolset for the machine's own architecture (no -Target: the launcher is built for the host).
  $bat = Join-Path $p.Root "load-env.cmd"
  Set-Content -LiteralPath $bat -Encoding ASCII -Value @(
    "@echo off",
    "call `"$vcvars`" $Arch $($p.Sdk)",
    "if errorlevel 1 exit /b 1",
    "set"
  )
  $lines = & cmd.exe /d /c $bat
  if ($LASTEXITCODE -ne 0) { throw "pinned-msvc: vcvarsall $Arch (SDK $($p.Sdk)) failed (exit $LASTEXITCODE)" }
  foreach ($l in $lines) {
    if ($l -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], "Process") }
  }
  Assert-PinnedMsvcEnvironment
  # Do not leave the choice of compiler and linker to PATH: cargo gets the pinned link.exe, and the cc crate (C code in a
  # dependency's build script) the pinned cl.exe and lib.exe, by full path.
  $triple = if ($Arch -eq "arm64") { "aarch64_pc_windows_msvc" } else { "x86_64_pc_windows_msvc" }
  $link = (Get-Command link.exe).Source
  $cl = (Get-Command cl.exe).Source
  $lib = (Get-Command lib.exe -ErrorAction Stop).Source
  if (-not $lib.StartsWith($p.Root, [StringComparison]::OrdinalIgnoreCase)) { throw "pinned-msvc: lib.exe resolves to $lib, not under $($p.Root)" }
  [Environment]::SetEnvironmentVariable("CARGO_TARGET_$($triple.ToUpper())_LINKER", $link, "Process")
  [Environment]::SetEnvironmentVariable("CC_$triple", $cl, "Process")
  [Environment]::SetEnvironmentVariable("CXX_$triple", $cl, "Process")
  [Environment]::SetEnvironmentVariable("AR_$triple", $lib, "Process")
}

# The loaded environment really is the pinned instance's: VCINSTALLDIR, VSINSTALLDIR and the tools on PATH are under its
# folder. Also what a build run inside an environment loaded earlier (MOSS_PINNED_MSVC) checks before it trusts it.
function Assert-PinnedMsvcEnvironment {
  $p = $script:PinnedMsvc
  if (-not $env:VCINSTALLDIR -or -not $env:VCINSTALLDIR.StartsWith($p.Root, [StringComparison]::OrdinalIgnoreCase)) { throw "pinned-msvc: VCINSTALLDIR is '$env:VCINSTALLDIR', not under $($p.Root)" }
  if (-not $env:VSINSTALLDIR -or -not $env:VSINSTALLDIR.StartsWith($p.Root, [StringComparison]::OrdinalIgnoreCase)) { throw "pinned-msvc: VSINSTALLDIR is '$env:VSINSTALLDIR', not under $($p.Root)" }
  # The include and library paths vcvarsall built hold nothing from another Visual Studio instance (the image's own, 18.13).
  foreach ($v in @("INCLUDE", "LIB", "LIBPATH")) {
    $other = @(([Environment]::GetEnvironmentVariable($v) -split ";") | Where-Object { $_ -match '\\Microsoft Visual Studio\\' })
    if ($other.Count -gt 0) { throw "pinned-msvc: $v still names another Visual Studio instance: $($other[0])" }
  }
  foreach ($t in @("link.exe", "cl.exe")) {
    $src = (Get-Command $t -ErrorAction Stop).Source
    if (-not $src.StartsWith($p.Root, [StringComparison]::OrdinalIgnoreCase)) { throw "pinned-msvc: $t resolves to $src, not under $($p.Root)" }
  }
  $toolsDir = if ($env:VCToolsInstallDir) { $env:VCToolsInstallDir.TrimEnd('\') } else { "" }
  $leaf = if ($toolsDir) { Split-Path -Leaf $toolsDir } else { "" }
  if ($leaf -ne $p.ToolsetVersion -or -not $toolsDir.StartsWith($p.Root, [StringComparison]::OrdinalIgnoreCase)) {
    throw "pinned-msvc: the MSVC toolset is '$toolsDir', expected $($p.ToolsetVersion) under $($p.Root)"
  }
}

# The linker version the BUILT exe records (the PE optional header's MajorLinkerVersion.MinorLinkerVersion), printed beside
# the pinned link.exe's own version: the two name a build that was not linked by the pinned link.exe.
function Write-BuiltLinkerVersion([string]$Exe) {
  $b = [System.IO.File]::ReadAllBytes($Exe)
  $pe = [BitConverter]::ToInt32($b, 0x3C)
  $opt = $pe + 24
  Write-Output "inputs: built $Exe records linker $($b[$opt + 2]).$($b[$opt + 3]); pinned link.exe $((Get-Item (Get-Command link.exe).Source).VersionInfo.FileVersion)"
}

# One block in the log naming every input the launcher's bytes depend on besides the source, so a future drift names itself:
# the toolset and its link.exe / cl.exe, the SDK, the SHA-256 of the static libraries that are linked in, and what the image
# itself carries (not used by the build).
function Write-MsvcInputs([string]$Arch) {
  $tools = $env:VCToolsInstallDir.TrimEnd('\')
  $sdkVer = ($env:WindowsSDKVersion).TrimEnd('\')
  $sdkLib = Join-Path (Join-Path $env:WindowsSdkDir "Lib") $sdkVer
  $link = (Get-Command link.exe).Source
  $cl = (Get-Command cl.exe).Source
  Write-Output "inputs: toolset=$(Split-Path -Leaf $tools) sdk=$sdkVer link=$((Get-Item $link).VersionInfo.FileVersion) cl=$((Get-Item $cl).VersionInfo.FileVersion) vs=$($script:PinnedMsvc.InstallationVersion) arch=$Arch"
  Write-Output "inputs: link.exe $link"
  # The compiler and linker this build uses, by full path and the banner each prints (cmd, so a banner on stderr is no error record).
  foreach ($t in @($cl, $link)) {
    $banner = (& cmd.exe /d /c "`"$t`" 2>&1" | Select-Object -First 1)
    Write-Output "inputs: compiler-used $t | $banner"
  }
  foreach ($f in @("$tools\lib\$Arch\libcmt.lib", "$tools\lib\$Arch\libvcruntime.lib", "$sdkLib\ucrt\$Arch\libucrt.lib", "$sdkLib\um\$Arch\kernel32.lib", $link)) {
    if (Test-Path -LiteralPath $f) { Write-Output "inputs: sha256 $((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLower()) $f" }
    else { Write-Output "inputs: missing $f" }
  }
  foreach ($i in @(Get-VsInstances)) {
    $def = Join-Path $i.installationPath "VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt"
    $v = if (Test-Path -LiteralPath $def) { (Get-Content -LiteralPath $def -TotalCount 1).Trim() } else { "none" }
    Write-Output "inputs: instance $($i.displayName) $($i.installationVersion) default-toolset=$v at $($i.installationPath)"
  }
}

function Use-PinnedMsvc([ValidateSet("x64", "arm64")][string]$Arch) {
  Install-PinnedBuildTools -Arch $Arch
  Import-PinnedMsvcEnvironment -Arch $Arch
  Write-MsvcInputs -Arch $Arch
  $env:MOSS_PINNED_MSVC = "1"
}
