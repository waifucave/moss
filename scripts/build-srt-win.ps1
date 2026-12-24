#Requires -Version 5.1
<#
.SYNOPSIS
  Build MOSS's pinned srt-win launcher with a static CRT, MOSS's
  per-principal patch set applied, and check its Authenticode digest.

.DESCRIPTION
  Lane C, C-M2 part 2 (spec §4; controller ruling 1). Vendors the launcher from
  `anthropics/sandbox-runtime` at the pinned tag/commit into `vendor/srt-win-src`
  (a build input, never committed — like `.clover-sdk/`), applies
  `vendor/srt-win/patches/*.patch`, builds `srt-win.exe` with the CRT
  linked statically (no VC++ redistributable prerequisite, per S2),
  and fails closed when the result's Authenticode digest differs from
  the pinned constant in `packages/core/src/fence/windows-launcher.ts`
  (`SRT_WIN_PINS`).

  Lane M's CI runs this build and signs the result; this script is the build.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/build-srt-win.ps1 -ExpectedDigest <hex>
  # Verifies the built binary's Authenticode digest against the pin.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/build-srt-win.ps1 -Target aarch64-pc-windows-msvc
  # Lane M: the arm64 launcher, cross-built on x64 (cargo --target). Without -Target the build is the host's,
  # unchanged, which is the build the x64 pin measures.
#>
[CmdletBinding()]
param(
  [string]$Tag = "v0.0.81",
  [string]$Commit = "c40cf14a65d025e3cd27f071f13a73c12b3b1f92",
  [string]$Repo = "https://github.com/anthropics/sandbox-runtime.git",
  [string]$ExpectedDigest = "",
  [string]$Target = ""
)

$ErrorActionPreference = "Stop"

function RepoRoot {
  $here = Split-Path -Parent $MyInvocation.ScriptName
  return (Resolve-Path (Join-Path $here "..")).Path
}

$root = RepoRoot
$srcDir = Join-Path $root "vendor/srt-win-src"
$crateDir = Join-Path $srcDir "vendor/srt-win-src"
$outDir = Join-Path $root "vendor/srt-win"
$outExe = Join-Path $outDir "srt-win.exe"

# Pinned MOSS patches (file name -> SHA-256). `Apply-Patches` refuses
# unknown or extra `*.patch` files and any hash mismatch before building.
$PinnedPatches = @{
  "0001-per-principal-setup-records.patch" = "188ad4c0c5ed37bc9cdba8db821fc5d0a82fb380b79278c300a1507afe81f55d"
  "0002-session-0-named-objects.patch" = "60497de7a7c50a166eb73ff03e91e4cbe6389453d6f73fcfc9e06e029c0b3f81"
  "0003-network-open-principal.patch" = "4c12672bfdc91edd85c88a3b677b502a6c0eb0bf9a5d972fbeee803be7b1cfb9"
  "0004-delete-child-deny-on-the-parent-alone.patch" = "e3f2aa3b836f7af4a3d7e0ddc543f09b7b0de3ec1f19bd7fd62d4809da26dea8"
  "0005-cwd-unusable-is-not-a-mapped-drive.patch" = "251bb4f8f1279b9a99421e601a7f45a45ffc1467f7c673bddef640ba7185af8b"
  "0006-no-placeholder-folders-in-the-profile.patch" = "7c9140ed46f103e80865c1dcef18f001833652e215fc0d31768c880ceeb079bf"
  "0007-one-holder-several-accounts.patch" = "54223db0194fe3e61e5452c75141401bbede2c35810ed68cd240171b5c1e423c"
  "0008-profile-grant-refresh-children.patch" = "fca57f31ad5b3b79bd38d84f4c8918f0dc3cf85fbaf4837289d9d1f70b285b40"
  "0009-unrecorded-holds-count-for-every-account.patch" = "37a56d6f683e6cafb0984ecc41d2fecd7b96bc26d5894d55e9e3d29415a5a494"
  "0010-stamp-deny-delete-on-the-folders-above-a-target.patch" = "5a7d0fbd62cece1cc5b300a76db2da307f0c4a0ab89b6ca5b6a1be47b0181695"
  "0012-stamp-delete-child-deny-with-the-delete-deny.patch" = "d096c2545ffb47f8157c01ab12605dbc700868760e5f7380ea3f51732b47b64c"
  "0011-launch-checks-its-own-sublayers-loopback-mode.patch" = "cab1dfe4eda4a517998dadcc014b556e4c2433d7e4a7daa4cc241f2393dbdd01"
  "0013-a-replaced-file-takes-the-deny-of-its-path.patch" = "f7259fc26eb18b1365e3a97e89727b3f21c31ece7817747461965eb9f47114ad"
  "0014-a-kept-open-stdin-reaches-the-command.patch" = "1d95b30f752e7ba6297712bf2d8f6defb4a34e35363d5b8e9d306ce81c6e13bc"
}

# What the pinned patch set must change (per-principal records; session 0's named objects; a network-open principal;
# the delete-child deny on a denied target's parent alone; a cwd seclogon turned down is a mapped drive only when it is remote;
# no placeholder folders in the person's profile; a hold record names the sandbox account it stands for;
# `profile grant --refresh-children`, what is new in the grant's containers; a launch as one account checks the loopback mode
# recorded for that account's own sublayer; `acl stamp` `denyDelete`, a DELETE deny on the folders above a denied target; a held
# file replaced at its path takes the deny of its path; `exec --forward-stdin`, a stdin kept open for a command reaches it). After
# applying, the tree must show exactly these files with this shape, or
# the build stops: a patch that applies cleanly but changes nothing
# (wrong -p level, already-applied upstream, CRLF damage) must fail
# loudly instead of shipping an unpatched launcher under a patched pin.
$ExpectedPatchFiles = @(
  "vendor/srt-win-src/src/cli.rs",
  "vendor/srt-win-src/src/install.rs",
  "vendor/srt-win-src/src/reg.rs",
  "vendor/srt-win-src/src/runner.rs",
  "vendor/srt-win-src/src/user.rs",
  "vendor/srt-win-src/src/winsta.rs",
  "vendor/srt-win-src/src/wfp.rs",
  "vendor/srt-win-src/src/acl.rs",
  "vendor/srt-win-src/src/logon.rs",
  "vendor/srt-win-src/src/profile_plan.rs",
  "vendor/srt-win-src/src/profile.rs",
  "vendor/srt-win-src/src/state_db.rs",
  "vendor/srt-win-src/tests/persistent_grant_access_check.rs"
)
$ExpectedPatchAdded = 2347
$ExpectedPatchDeleted = 128

function Check-Tools {
  foreach ($t in @("git", "cargo") ) {
    if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { throw "build-srt-win: $t is not on PATH" }
  }
}

function Sync-Source {
  if (Test-Path (Join-Path $srcDir ".git")) {
    Push-Location $srcDir
    try {
      git fetch --depth 1 origin $Commit 2>$null
      if ($LASTEXITCODE -ne 0) { git fetch origin 2>$null }
      git checkout --force $Commit
    } finally { Pop-Location }
  } else {
    New-Item -ItemType Directory -Force -Path $srcDir | Out-Null
    git clone --no-checkout $Repo $srcDir
    Push-Location $srcDir
    try { git checkout $Commit } finally { Pop-Location }
  }
  Push-Location $srcDir
  try {
    $head = (git rev-parse HEAD).Trim()
    if ($head -ne $Commit) { throw "build-srt-win: checked out $head, expected $Commit" }
    $tagCommit = (git rev-list -n 1 $Tag 2>$null)
    if ($tagCommit -and $tagCommit.Trim() -ne $Commit) { throw "build-srt-win: tag $Tag is $($tagCommit.Trim()), expected $Commit" }
  } finally { Pop-Location }
  Write-Host "build-srt-win: source at $Commit"
}

function Apply-Patches {
  # MOSS's per-principal patch set (vendor/srt-win/patches/*.patch).
  # Applied after the checkout, before the build, in sorted order.
  # Only pinned files may be present (unknown or extra files fail the
  # build), each must match its pinned hash, and afterwards the tree
  # must show the expected change (see $ExpectedPatchFiles below).
  $patchDir = Join-Path $root "vendor/srt-win/patches"
  $found = @(Get-ChildItem -Path $patchDir -Filter "*.patch" -ErrorAction SilentlyContinue | Sort-Object Name)
  $pinned = @($PinnedPatches.Keys | Sort-Object)
  $foundNames = @($found | ForEach-Object { $_.Name })
  $extra = @($foundNames | Where-Object { $_ -notin $pinned })
  if ($extra.Count -gt 0) { throw "build-srt-win: unpinned patch files: $($extra -join ', ')" }
  $missing = @($pinned | Where-Object { $_ -notin $foundNames })
  if ($missing.Count -gt 0) { throw "build-srt-win: pinned patch files missing: $($missing -join ', ')" }
  foreach ($p in $found) {
    $got = (Get-FileHash -Algorithm SHA256 $p.FullName).Hash.ToLower()
    $want = $PinnedPatches[$p.Name].ToLower()
    if ($got -ne $want) { throw "build-srt-win: patch hash mismatch for $($p.Name): got $got, expected $want" }
    Write-Host "build-srt-win: applying $($p.Name)"
    Push-Location $srcDir
    try {
      # The patches are the crate's own (`src/cli.rs`…): applied in vendor/srt-win-src of the checkout. From the
      # checkout's root without --directory they don't apply, and from inside the crate git applies nothing at all.
      git apply --check --directory=vendor/srt-win-src $p.FullName
      if ($LASTEXITCODE -ne 0) { throw "build-srt-win: patch does not apply: $($p.Name)" }
      git apply --directory=vendor/srt-win-src $p.FullName
      if ($LASTEXITCODE -ne 0) { throw "build-srt-win: patch failed: $($p.Name)" }
    } finally { Pop-Location }
  }
  if ($found.Count -eq 0) { Write-Host "build-srt-win: no patches to apply" }
  # The patch must really have changed the tree: exactly the expected
  # files, with the expected shape. A no-op apply (wrong -p level,
  # already-upstreamed hunk, CRLF damage) must fail here, not ship an
  # unpatched launcher under a patched pin.
  Push-Location $srcDir
  try {
    $stat = @(git diff --numstat -- $ExpectedPatchFiles)
    if ($stat.Count -ne $ExpectedPatchFiles.Count) {
      throw "build-srt-win: patch changed $($stat.Count) file(s), expected $($ExpectedPatchFiles.Count)"
    }
    $added = 0
    $deleted = 0
    foreach ($line in $stat) {
      $a, $d, $f = $line -split "\s+"
      if ($f -notin $ExpectedPatchFiles) { throw "build-srt-win: patch touched unexpected file: $f" }
      $added += [int]$a
      $deleted += [int]$d
    }
    if ($added -ne $ExpectedPatchAdded -or $deleted -ne $ExpectedPatchDeleted) {
      throw "build-srt-win: patch changed $added insertion(s) and $deleted deletion(s), expected $ExpectedPatchAdded/$ExpectedPatchDeleted"
    }
    Write-Host "build-srt-win: patch changed the tree as expected ($added insertions, $deleted deletions)"
  } finally { Pop-Location }
}

function Build-Launcher {
  Push-Location $crateDir
  try {
    # Static CRT: no VCRUNTIME140/MSVCP140 prerequisite on the target machine (S2).
    # /BREPRO: deterministic output — the Authenticode digest must be identical on every
    # rebuild of the same source, or the pinned digest could never match lane M's CI build.
    # And independent of where the build runs: the checkout's and cargo home's paths are remapped
    # (panic messages carry source paths), and no PDB is made, so no PDB path is written into the
    # image (/DEBUG:NONE). CARGO_ENCODED_RUSTFLAGS, one flag per 0x1f: a path with a space stays
    # one flag (RUSTFLAGS splits on spaces).
    $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME ".cargo" }
    $flags = @(
      "-Ctarget-feature=+crt-static",
      "-Clink-arg=/BREPRO",
      "-Clink-arg=/DEBUG:NONE",
      "-Cdebuginfo=0",
      "--remap-path-prefix=$srcDir=/srt",
      "--remap-path-prefix=$cargoHome=/cargo"
    )
    Remove-Item Env:RUSTFLAGS -ErrorAction SilentlyContinue
    $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]0x1f
    $env:CARGO_INCREMENTAL = "0"
    # The source pins its toolchain (rust-toolchain.toml, found from here upwards); rustup installs it if missing.
    rustup toolchain install
    if ($LASTEXITCODE -ne 0) { throw "build-srt-win: rustup could not install the source's toolchain" }
    if ($Target -ne "") {
      rustup target add $Target
      if ($LASTEXITCODE -ne 0) { throw "build-srt-win: rustup could not add $Target" }
      cargo build --release --locked --target $Target
    } else {
      cargo build --release --locked
    }
    if ($LASTEXITCODE -ne 0) { throw "build-srt-win: cargo build failed" }
  } finally { Pop-Location }
  $built = if ($Target -ne "") { Join-Path $crateDir "target/$Target/release/srt-win.exe" } else { Join-Path $crateDir "target/release/srt-win.exe" }
  if (-not (Test-Path $built)) { throw "build-srt-win: expected output not found at $built" }
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  Copy-Item -Force $built $outExe
  Write-Host "build-srt-win: built $outExe"
}

function Check-NoDynamicCrt {
  # The redistributable's DLLs must not be in the import table (UCRT's api-ms-win-*
  # forwarders and ucrtbase are system components and stay allowed).
  $dumpbin = $null
  foreach ($v in @("VS170COMNTOOLS", "VS160COMNTOOLS")) {
    $tools = [Environment]::GetEnvironmentVariable($v)
    if ($tools) {
      $cand = Join-Path (Split-Path $tools) "IDE/dumpbin.exe"
      if (Test-Path $cand) { $dumpbin = $cand }
    }
  }
  if (-not $dumpbin) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
      $path = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
      if ($path) {
        $cand = Get-ChildItem -Path (Join-Path $path "VC/Tools/MSVC") -Filter "dumpbin.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cand) { $dumpbin = $cand.FullName }
      }
    }
  }
  if (-not $dumpbin) {
    Write-Warning "build-srt-win: dumpbin not found; skipping the dynamic-CRT import check"
    return
  }
  $imports = & $dumpbin /dependents $outExe 2>$null | Out-String
  foreach ($bad in @("VCRUNTIME140", "MSVCP140", "VCOMP140", "CONCRT140", "MSVCR", "MSVCP")) {
    if ($imports -match $bad) { throw "build-srt-win: $outExe imports ${bad}.dll (dynamic CRT); the static-CRT build failed" }
  }
  Write-Host "build-srt-win: no dynamic-CRT imports"
}

Check-Tools
Sync-Source
Apply-Patches
# The launcher's bytes follow the exact MSVC toolset and SDK it links with, and a hosted image's toolset moves with each
# Visual Studio update. On CI (the fence's jobs and the release build alike) the host build runs on the toolset the pin was
# measured on (scripts/ci/windows-fence/pinned-msvc.ps1); a build by hand, and a cross-build with -Target, use the machine's.
$pinnedToolchain = $env:GITHUB_ACTIONS -eq "true" -and $Target -eq ""
if ($pinnedToolchain) {
  . (Join-Path $root "scripts/ci/windows-fence/pinned-msvc.ps1")
  if ($env:MOSS_PINNED_MSVC -eq "1") {
    # Loaded by the caller (build-launcher.ps1): trust it only if it really is the pinned instance's environment.
    Assert-PinnedMsvcEnvironment
  } else {
    Use-PinnedMsvc -Arch $(if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" })
  }
} else {
  Write-Warning "build-srt-win: the machine's own MSVC toolset is in use (not CI, or a -Target build); the Authenticode digest decides whether it is the pinned one"
}
Build-Launcher
if ($pinnedToolchain) { Write-BuiltLinkerVersion $outExe }
Check-NoDynamicCrt

if ($ExpectedDigest -eq "") {
  Write-Warning "build-srt-win: no -ExpectedDigest given; the Authenticode digest is checked at every launch (exit 3 on mismatch), not here"
} else {
  # The digest definition lives in core (authenticodeDigest) and so does
  # the check: ask bun for it rather than reimplementing PE parsing here.
  $probe = & bun -e "import{authenticodeDigest}from'./packages/core/src/fence/windows-launcher.ts';import{readFileSync}from'node:fs';console.log(authenticodeDigest(readFileSync(process.argv[1])))" $outExe 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $probe) { throw "build-srt-win: could not measure the Authenticode digest (needs bun)" }
  $got = $probe.Trim().ToLower()
  if ($got -ne $ExpectedDigest.ToLower()) {
    throw "build-srt-win: Authenticode digest mismatch: got $got, expected $($ExpectedDigest.ToLower())"
  }
  Write-Host "build-srt-win: Authenticode digest matches the pin"
}
