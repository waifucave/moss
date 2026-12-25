# A measurement, on a branch that never joins: what MOSS Code's Windows installer does while a person waits. It starts the real installer
# as the install check does, looks at the disk, the registry and the installer's own counters ten times a second, and prints how long each
# step took; then it times, over the same archive, each step on its own and what could stand in its place.
param([string]$Setup, [string]$Folder, [switch]$Try)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.IO; using System.Linq; using System.Diagnostics; using System.Threading; using System.Collections.Generic; using System.Runtime.InteropServices; using Microsoft.Win32;
public class Sample { public double T, Cpu; public double ReadMB, WriteMB, FreeMB, ArchiveMB; public bool Tmp, Out, Exe, Res, Reg, Old; public string Others; }
public static class Watch {
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong ro, wo, oo, rb, wb, ob; }
  [DllImport("kernel32.dll")] static extern bool GetProcessIoCounters(IntPtr h, out Io c);
  static bool Registered(string folder) {
    using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall")) {
      if (k == null) return false;
      foreach (var n in k.GetSubKeyNames()) using (var s = k.OpenSubKey(n)) { var u = s == null ? null : s.GetValue("UninstallString") as string; if (u != null && u.IndexOf(folder, StringComparison.OrdinalIgnoreCase) >= 0) return true; }
    }
    return false;
  }
  public static List<Sample> Run(string setup, string args, string folder, string exe) {
    string temp = Path.GetTempPath(); var before = new HashSet<string>(Directory.GetDirectories(temp, "ns*.tmp"));
    var drive = new DriveInfo(Path.GetPathRoot(folder)); double free = drive.AvailableFreeSpace; var list = new List<Sample>();
    var w = Stopwatch.StartNew(); var p = Process.Start(new ProcessStartInfo(setup, args) { UseShellExecute = false });
    string[] names = { "old-uninstaller", "powershell", "moss-core", "tasklist", "cmd" };
    while (true) {
      bool done = p.WaitForExit(0); var s = new Sample { T = w.Elapsed.TotalSeconds };
      try { s.Cpu = p.TotalProcessorTime.TotalSeconds; Io c; if (GetProcessIoCounters(p.Handle, out c)) { s.ReadMB = c.rb / 1e6; s.WriteMB = c.wb / 1e6; } } catch { }
      try {
        foreach (var d in Directory.GetDirectories(temp, "ns*.tmp").Where(x => !before.Contains(x))) {
          s.Tmp = true; var a = new FileInfo(Path.Combine(d, "app-64.7z")); if (a.Exists) s.ArchiveMB = a.Length / 1e6; if (Directory.Exists(Path.Combine(d, "7z-out"))) s.Out = true;
        }
      } catch (IOException) { } catch (UnauthorizedAccessException) { }
      s.FreeMB = (drive.AvailableFreeSpace - free) / 1e6; s.Exe = File.Exists(Path.Combine(folder, exe)); s.Res = Directory.Exists(Path.Combine(folder, "resources")); s.Reg = Registered(folder);
      s.Others = string.Join(",", names.Where(n => Process.GetProcessesByName(n).Length > 0)); s.Old = s.Others.Contains("old-uninstaller");
      list.Add(s); if (done) { if (p.ExitCode != 0) throw new Exception("the installer ended " + p.ExitCode); return list; }
      Thread.Sleep(100);
    }
  }
}
"@
function Steps($title, $s, [bool]$update) {
  "", "== $title : $([math]::Round($s[-1].T, 1)) s in all =="
  $at = [ordered]@{}
  $first = { param($from, $test) for ($i = $from; $i -lt $s.Count; $i++) { if (& $test $s[$i]) { return $i } }; return $s.Count - 1 }
  $tmp = & $first 0 { param($x) $x.Tmp }
  $arc = & $first $tmp { param($x) $x.ArchiveMB -gt 0 }
  $out = & $first $arc { param($x) $x.Out }
  $cop = & $first $out { param($x) $x.Exe -or $x.Res }
  $reg = & $first $cop { param($x) $x.Reg }
  $gone = & $first $reg { param($x) -not $x.Tmp }
  $rows = @(
    @("its own start, up to its temporary folder", 0, $tmp),
    @($(if ($update) { "the running-program check and the old version's removal" } else { "the running-program check" }), $tmp, $arc),
    @("the archive written to the temporary folder", $arc, $out),
    @("unpacked in the temporary folder", $out, $cop),
    @("copied from there to the program's folder", $cop, $reg),
    @("registry, shortcuts, and the temporary folder deleted", $reg, $gone),
    @("the end", $gone, ($s.Count - 1)))
  foreach ($r in $rows) {
    $a = $s[$r[1]]; $b = $s[$r[2]]
    "{0,-58} {1,6:N1} s   processor {2,5:N1} s   read {3,6:N0} MB   written {4,6:N0} MB   disk {5,7:N0} MB" -f $r[0], ($b.T - $a.T), ($b.Cpu - $a.Cpu), ($b.ReadMB - $a.ReadMB), ($b.WriteMB - $a.WriteMB), -($b.FreeMB - $a.FreeMB)
  }
  "every two seconds (time, processor, read, written, free disk, temp, unpacking, exe, resources, registered, others):"
  $next = 0.0
  foreach ($x in $s) { if ($x.T -ge $next) { "{0,6:N1} {1,6:N1} {2,7:N0} {3,7:N0} {4,7:N0} {5} {6} {7} {8} {9} {10}" -f $x.T, $x.Cpu, $x.ReadMB, $x.WriteMB, $x.FreeMB, [int]$x.Tmp, [int]$x.Out, [int]$x.Exe, [int]$x.Res, [int]$x.Reg, $x.Others; $next = $x.T + 2 } }
}
function State { $s = Get-MpComputerStatus; $p = Get-MpPreference; "real-time scan on: $($s.RealTimeProtectionEnabled); folders left out: $(@($p.ExclusionPath) -join ', ')" }
# Before the long build: whether the watching itself works, over a program that only waits.
if ($Try) { Steps "a program that waits three seconds" ([Watch]::Run("$env:SystemRoot\System32\cmd.exe", "/c ping -n 4 127.0.0.1", "$env:TEMP\none", "none.exe")) $false; State; exit 0 }
$dir = "$env:LOCALAPPDATA\Programs\$Folder"; $exe = "MOSS Code.exe"
"$Setup : $([math]::Round((Get-Item $Setup).Length / 1e6)) MB; processors: $env:NUMBER_OF_PROCESSORS; installs to $dir; $env:TEMP"
foreach ($scan in "as the runner has it", "on, as on a person's computer") {
  if ($scan -like "on*") {
    foreach ($p in @((Get-MpPreference).ExclusionPath)) { if ($p) { Remove-MpPreference -ExclusionPath $p } }
    Set-MpPreference -DisableRealtimeMonitoring $false
    for ($i = 0; $i -lt 30 -and -not (Get-MpComputerStatus).RealTimeProtectionEnabled; $i++) { Start-Sleep 2 }
  }
  "", "#### the virus scan $scan : $(State)"
  Steps "a first install" ([Watch]::Run($Setup, "/S", $dir, $exe)) $false
  $files = Get-ChildItem $dir -Recurse -File; "installed: $($files.Count) files, $([math]::Round(($files | Measure-Object Length -Sum).Sum / 1e6)) MB"
  Steps "the same version over it, as an update" ([Watch]::Run($Setup, "/S", $dir, $exe)) $true
  if ($scan -notlike "on*") {
    "", "#### each step on its own, over the installer's own archive (three times each, seconds)"
    $w = "$env:TEMP\steps"; New-Item -ItemType Directory $w | Out-Null
    7z x $Setup "-o$w\setup" -y | Out-Null
    $arc = Get-ChildItem "$w\setup" -Recurse -Filter "app-64.7z" | Select-Object -First 1
    7z l -slt $arc.FullName | Select-Object -First 24 | Where-Object { $_ -match "Size|Method|Solid|Blocks" }
    7z l -slt $arc.FullName | Where-Object { $_ -match "^Method" } | Group-Object | ForEach-Object { "$($_.Count) files: $($_.Name)" }
    $timed = { param($what, $body) $v = foreach ($n in 1..3) { [math]::Round((Measure-Command { & $body $n }).TotalSeconds, 1) }; "{0,-62} {1}" -f $what, ($v -join "  ") }
    & $timed "unpack, one processor core" { param($n) 7z x $arc.FullName "-o$w\one$n" -y -mmt=1 | Out-Null }
    & $timed "unpack, every processor core" { param($n) 7z x $arc.FullName "-o$w\all$n" -y | Out-Null }
    & $timed "copy the unpacked folder, one file at a time" { param($n) robocopy "$w\one1" "$w\copy$n" /E /NFL /NDL /NJH /NJS /NP | Out-Null }
    & $timed "move the unpacked folder" { param($n) Move-Item "$w\copy$n" "$w\moved$n" }
    & $timed "delete the unpacked folder" { param($n) cmd /c rd /s /q "$w\moved$n" }
    & $timed "write the archive once more" { param($n) Copy-Item $arc.FullName "$w\again$n.7z" }
    cmd /c rd /s /q $w
  }
  $un = Get-ChildItem $dir -Filter "Uninstall*.exe" | Select-Object -First 1
  Start-Process $un.FullName -ArgumentList "/S", "_?=$dir" -Wait; if (Test-Path $dir) { cmd /c rd /s /q "$dir" }
}
