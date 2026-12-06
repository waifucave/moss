# Every file the built Windows package carries (lane WM, step 1 of the WinFsp FLOSS check): run after
# `scripts/release/build.ts` on a Windows runner. One line per file:
#   [pkg] <app>|<path>|<bytes>|<company>|<product>|<file version>|<copyright>|<signer>|<static MSVC runtime>|<imports>
# then the JavaScript packages inside app.asar, the bundled plugins and the engine's own bundle (licences.ts).
param([string]$Repo, [string]$SrtWin = '')
$ErrorActionPreference = 'Continue'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { Write-Error 'runner only'; exit 2 }
Set-Location $Repo
$dumpbin = (Get-ChildItem 'C:\Program Files\Microsoft Visual Studio' -Recurse -Filter dumpbin.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match 'Hostx64\\x64' } | Select-Object -First 1).FullName
$binExt = @('.exe', '.dll', '.node', '.sys')
function Clean([string]$s) { if ($null -eq $s) { return '' }; ($s -replace '[\r\n|]+', ' ').Trim() }
function Describe([string]$app, [string]$root, [string]$f) {
  $it = Get-Item -LiteralPath $f
  $rel = $f.Substring($root.Length + 1)
  $co = ''; $pr = ''; $ver = ''; $copy = ''; $signer = ''; $static = ''; $imports = ''
  if ($binExt -contains $it.Extension.ToLower()) {
    $vi = $it.VersionInfo
    $co = Clean $vi.CompanyName; $pr = Clean $vi.ProductName; $ver = Clean $vi.FileVersion; $copy = Clean $vi.LegalCopyright
    $sig = Get-AuthenticodeSignature -LiteralPath $f
    $signer = if ($sig.SignerCertificate) { Clean ($sig.SignerCertificate.Subject -replace ',.*$', '') } else { "unsigned ($($sig.Status))" }
    # A statically linked Microsoft C/C++ runtime leaves its own error strings in the binary.
    $text = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($f))
    $static = if ($text -match 'Microsoft Visual C\+\+ Runtime Library|R6025|_CrtDbgReport') { 'yes' } else { 'no' }
    if ($dumpbin) { $imports = (& $dumpbin /nologo /dependents $f 2>$null | Where-Object { $_ -match '^\s+\S+\.(dll|DLL)\s*$' } | ForEach-Object { $_.Trim() }) -join ' ' }
  }
  Write-Output "[pkg] $app|$rel|$($it.Length)|$co|$pr|$ver|$copy|$signer|$static|$imports"
}

foreach ($app in 'desktop', 'moss') {
  $dist = Join-Path $Repo "apps\$app\out\dist"
  $u = Join-Path $dist 'win-unpacked'
  if (-not (Test-Path $u)) { Write-Output "[pkg] $app|MISSING win-unpacked"; continue }
  Get-ChildItem -LiteralPath $dist -File | ForEach-Object { Describe "$app-dist" $dist $_.FullName }
  Get-ChildItem -LiteralPath $u -Recurse -File | Sort-Object FullName | ForEach-Object { Describe $app $u $_.FullName }
  # Fonts and media: named apart for the review.
  Get-ChildItem -LiteralPath $u -Recurse -File -Include *.ttf, *.otf, *.woff, *.woff2, *.mp3, *.mp4, *.ogg, *.wav | ForEach-Object { Write-Output "[pkg-media] $app|$($_.FullName.Substring($u.Length + 1))" }
  # The JavaScript inside app.asar, the unpacked part and the bundled plugins.
  $asar = Join-Path $u 'resources\app.asar'
  if (Test-Path $asar) {
    $x = Join-Path $env:RUNNER_TEMP "asar-$app"
    & bun x --bun @electron/asar extract $asar $x 2>&1 | Select-Object -Last 2 | ForEach-Object { Write-Output "  $_" }
    & bun spikes/wm-win-mount/licences.ts tree $x "$app/app.asar"
  }
  & bun spikes/wm-win-mount/licences.ts tree (Join-Path $u 'resources') "$app/resources"
}

# The Chromium notices Electron ships: the entries the review asks for, with the start of their licence text.
$notes = Join-Path $Repo 'apps\desktop\out\dist\win-unpacked\LICENSES.chromium.html'
if (Test-Path $notes) {
  $html = Get-Content -Raw $notes
  $blocks = $html -split '<div class="product">'
  Write-Output "[notice-count] $($blocks.Count - 1) products in LICENSES.chromium.html"
  foreach ($b in $blocks) {
    $title = if ($b -match '<span class="title">(.*?)</span>') { $matches[1] } else { '' }
    if ($title -match 'DirectX|dxc|d3d|Shader Compiler|ffmpeg|FFmpeg|SwiftShader|Vulkan|Dawn|ANGLE') {
      $text = if ($b -match '(?s)<pre>(.*?)</pre>') { ($matches[1] -replace '\s+', ' ').Trim() } else { '' }
      if ($text.Length -gt 700) { $text = $text.Substring(0, 700) }
      Write-Output "[notice] $title|$text"
    }
  }
}

# elevate.exe: where electron-builder takes it from, and any licence beside it.
foreach ($c in @("$env:LOCALAPPDATA\electron-builder\Cache", (Join-Path $Repo 'node_modules'))) {
  Get-ChildItem -Path $c -Recurse -Filter 'elevate.exe' -ErrorAction SilentlyContinue | Select-Object -First 4 | ForEach-Object {
    Write-Output "[elevate] $($_.FullName)|$($_.Length)"
    Get-ChildItem -Path $_.DirectoryName, (Split-Path $_.DirectoryName) -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'LICEN|COPYING|README|NOTICE' } | ForEach-Object {
      $t = ((Get-Content -Raw $_.FullName) -replace '\s+', ' ').Trim(); if ($t.Length -gt 500) { $t = $t.Substring(0, 500) }
      Write-Output "[elevate-licence] $($_.FullName)|$t"
    }
  }
}

# The bundled plugins' own LICENSES\ files: each classified by its first lines.
foreach ($app in 'desktop', 'moss') {
  $pl = Join-Path $Repo "apps\$app\out\dist\win-unpacked\resources\plugins"
  Get-ChildItem -Path $pl -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.DirectoryName -match '\\LICENSES$' } | ForEach-Object {
    $head = ((Get-Content $_.FullName -TotalCount 6) -join ' ') -replace '\s+', ' '
    $kind = if ($head -match 'MIT License|Permission is hereby granted') { 'MIT' } elseif ($head -match 'Apache License') { 'Apache-2.0' } elseif ($head -match 'ISC') { 'ISC' } elseif ($head -match 'BSD') { 'BSD' } elseif ($head -match 'Mozilla Public') { 'MPL-2.0' } elseif ($head -match 'SIL OPEN FONT') { 'OFL-1.1' } else { 'UNKNOWN' }
    Write-Output "[plugin-licence] $app|$($_.FullName.Substring($pl.Length + 1))|$kind|$($head.Substring(0, [Math]::Min(120, $head.Length)))"
  }
}

# The Electron apps' own bundles: what each took from node_modules, by a metafile of the same entries.
$appEntries = @{
  'desktop' = @(@('node', 'src/main/index.ts src/main/preload.ts'), @('browser', 'src/core/root.ts src/layer/boot.tsx src/layer/moss/index.ts'));
  'moss' = @(@('node', 'src/main/index.ts src/main/preload.ts'), @('browser', 'src/window/App.tsx'))
}
foreach ($app in $appEntries.Keys) {
  Push-Location (Join-Path $Repo "apps\$app")
  foreach ($e in $appEntries[$app]) {
    $meta = Join-Path $env:RUNNER_TEMP "meta-$app-$($e[0]).json"
    $argsList = @('build') + ($e[1] -split ' ') + @('--target', $e[0], '--no-macros', '--external', 'electron', '--outdir', (Join-Path $env:RUNNER_TEMP "meta-out-$app-$($e[0])"), "--metafile=$meta")
    & bun @argsList 2>&1 | Select-Object -Last 2 | ForEach-Object { Write-Output "  $_" }
    & bun (Join-Path $Repo 'spikes\wm-win-mount\licences.ts') meta $meta "$app-$($e[0])"
  }
  Pop-Location
}

if ($SrtWin -and (Test-Path $SrtWin)) { Describe 'srt-win' (Split-Path $SrtWin) $SrtWin }

# The engine (moss-core.exe): what its bundle took from node_modules, by a metafile of the same entries.
Push-Location (Join-Path $Repo 'packages\cli')
$meta = Join-Path $env:RUNNER_TEMP 'core-meta.json'
& bun build src/main.ts src/embedded-worker.source.ts src/fd-receiver-worker.source.ts src/linux-supervisor-worker.source.ts ../core/src/plugin-host/process-main.ts ../core/src/plugin-host/worker-main.ts ../core/src/registry/client-build-main.ts --target bun --no-macros --outdir (Join-Path $env:RUNNER_TEMP 'core-meta-out') --metafile=$meta 2>&1 | Select-Object -Last 3 | ForEach-Object { Write-Output "  $_" }
& bun (Join-Path $Repo 'spikes\wm-win-mount\licences.ts') meta $meta 'moss-core'
Pop-Location
Write-Output "[pkg-tools] dumpbin=$dumpbin bun=$(bun --version)"
exit 0
