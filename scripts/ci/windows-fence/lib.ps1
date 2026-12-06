# Shared by the windows-fence scripts: the protected copy (where lane M's installer puts moss-core.exe and srt-win.exe,
# `%ProgramFiles%\MOSS Sandbox\<user SID>\`), the owner's pool, and a step with a time limit.
$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$Sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$Protected = Join-Path ([Environment]::GetFolderPath("ProgramFiles")) "MOSS Sandbox\$Sid"
$Core = Join-Path $Protected "moss-core.exe"
$Srt = Join-Path $Protected "srt-win.exe"
$Marker = Join-Path ([Environment]::GetFolderPath("CommonApplicationData")) "MOSS Sandbox\markers\$Sid.json"

# The owner's pool (names and per-slot WFP sublayers), from core itself.
function Get-Pool {
  $js = "import{installedPool}from'./packages/core/src/fence/win-sandbox.ts';console.log(JSON.stringify(installedPool(process.argv[1])))"
  Push-Location $Root
  try { return (& bun -e $js $Sid | ConvertFrom-Json) } finally { Pop-Location }
}

# Runs `exe args` with a time limit; prints its output and exit code. On a timeout, names the processes it left running
# (names and pids only) and ends them, then throws.
function Invoke-Limited([string]$Name, [string]$Exe, [string[]]$ArgList, [int]$Seconds = 300) {
  Write-Host "== $Name"
  $out = [System.IO.Path]::GetTempFileName(); $err = [System.IO.Path]::GetTempFileName()
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $Exe -ArgumentList $ArgList -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  if (-not $p.WaitForExit($Seconds * 1000)) {
    $kids = Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $p.Id } | ForEach-Object { "$($_.Name)#$($_.ProcessId)" }
    Write-Host "-- TIMEOUT after $Seconds s; children: $($kids -join ', ')"
    Get-Content $out, $err | Write-Host
    & taskkill.exe /T /F /PID $p.Id | Out-Null
    throw "$Name timed out"
  }
  $p.WaitForExit()
  Get-Content $out, $err | Where-Object { $_ -ne "" } | Write-Host
  Write-Host "-- exit: $($p.ExitCode) in $([math]::Round($sw.Elapsed.TotalSeconds, 1)) s"
  return $p.ExitCode
}

# Runs `exe args` with a time limit like Invoke-Limited, but streams its output into the log as it comes (a long suite is read
# while it runs) and, when the limit ends it, says so in one plain line (a `^C` or a cancelled step says nothing). Returns the exit
# code, or 124 when the limit ended it. Counts the rows that had failed (`(fail)` lines) so the line can say "no row failed before it".
function Invoke-Streamed([string]$Name, [string]$Exe, [string[]]$ArgList, [int]$Seconds) {
  Write-Host "== $Name"
  $out = [System.IO.Path]::GetTempFileName(); $err = [System.IO.Path]::GetTempFileName()
  $start = Get-Date
  $p = Start-Process -FilePath $Exe -ArgumentList $ArgList -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $pos = @{ $out = 0L; $err = 0L }
  $state = @{ fails = 0 }
  $drain = {
    foreach ($f in @($out, $err)) {
      $fs = [System.IO.File]::Open($f, "Open", "Read", "ReadWrite")
      try {
        $null = $fs.Seek($pos[$f], "Begin")
        $sr = New-Object System.IO.StreamReader($fs)
        $text = $sr.ReadToEnd()
        $pos[$f] = $fs.Position
        if ($text -ne "") { Write-Host $text.TrimEnd(); $state.fails += ([regex]::Matches($text, "(?m)^\(fail\) ")).Count }
      } finally { $fs.Dispose() }
    }
  }
  $ended = $false
  while (-not $p.HasExited) {
    if (((Get-Date) - $start).TotalSeconds -ge $Seconds) {
      & taskkill.exe /T /F /PID $p.Id | Out-Null
      $ended = $true
      break
    }
    & $drain
    Start-Sleep -Seconds 2
  }
  $p.WaitForExit()
  & $drain
  $took = [int]((Get-Date) - $start).TotalSeconds
  if ($ended) {
    $rows = if ($state.fails -eq 0) { "no row failed before it" } else { "$($state.fails) row(s) had failed before it" }
    Write-Host "::error::$Name was ended by its time limit after $took s; $rows"
    Write-Host "-- ended by its time limit after $took s"
    return 124
  }
  Write-Host "-- exit: $($p.ExitCode) in $took s"
  return $p.ExitCode
}
