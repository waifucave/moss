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
$w = "$env:TEMP\steps"; New-Item -ItemType Directory $w | Out-Null
function Free { "free on the disk: $([math]::Round((Get-PSDrive C).Free / 1e9, 1)) GB" }
function Timed($what, $body, $after) { $v = foreach ($n in 1..3) { [math]::Round((Measure-Command { & $body }).TotalSeconds, 2); if ($after) { & $after | Out-Null } }; "{0,-62} {1}" -f $what, ($v -join "  ") }
$wipe = { param($d) cmd /c rd /s /q $d }
function Parts {
  "", "#### each step on its own (three times each, seconds) : $(State)"
  $ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  Timed "check 1: is Get-CimInstance there" { & $ps -NoProfile -NonInteractive -C "if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" }
  Timed "check 2: the execution policy" { & $ps -NoProfile -NonInteractive -C "if ((Get-ExecutionPolicy -Scope Process) -eq 'Restricted') { exit 1 } else { exit 0 }" }
  Timed "check 3: does a program run from the folder" { & $ps -NoProfile -NonInteractive -C "if ((Get-CimInstance -ClassName Win32_Process | ? {`$_.Path -and `$_.Path.StartsWith('$dir', 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }" }
  Timed "the three in one start" { & $ps -NoProfile -NonInteractive -C "if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { exit 2 }; if ((Get-CimInstance -ClassName Win32_Process | ? {`$_.Path -and `$_.Path.StartsWith('$dir', 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }" }
  Timed "unpack, one processor core" { 7z x $arc.FullName "-o$w\one" -y -mmt=1 | Out-Null } { & $wipe "$w\one" }
  7z x $arc.FullName "-o$w\out" -y | Out-Null
  Timed "copy the unpacked folder to the programs folder" { robocopy "$w\out" "$programs\copied" /E /R:0 /NFL /NDL /NJH /NJS /NP | Out-Null } { & $wipe "$programs\copied" }
  Timed "move it there and back, both together" { New-Item -ItemType Directory "$programs\moved" | Out-Null; Get-ChildItem "$w\out" | Move-Item -Destination "$programs\moved"; Get-ChildItem "$programs\moved" | Move-Item -Destination "$w\out"; Remove-Item "$programs\moved" }
  # Whether a moved file has the rights a copied one gets.
  robocopy "$w\out" "$programs\copied" /E /R:0 /NFL /NDL /NJH /NJS /NP | Out-Null
  $rel = @("MOSS Code.exe", "resources", "resources\daemon\moss-core.exe")
  $copied = $rel | ForEach-Object { (Get-Acl "$programs\copied\$_").Sddl }
  & $wipe "$programs\copied"
  New-Item -ItemType Directory "$programs\moved" | Out-Null; Get-ChildItem "$w\out" | Move-Item -Destination "$programs\moved"
  $moved = $rel | ForEach-Object { (Get-Acl "$programs\moved\$_").Sddl }
  for ($i = 0; $i -lt $rel.Count; $i++) { "rights of $($rel[$i]), copied and moved the same: $($copied[$i] -eq $moved[$i])"; if ($copied[$i] -ne $moved[$i]) { "  copied $($copied[$i])"; "  moved  $($moved[$i])" } }
  Timed "delete the unpacked folder" { & $wipe "$programs\moved" } { New-Item -ItemType Directory "$programs\moved"; 7z x $arc.FullName "-o$programs\moved" -y }
  & $wipe "$programs\moved"; Free
}
$programs = "$env:LOCALAPPDATA\Programs"; New-Item -ItemType Directory -Force $programs | Out-Null; Free
7z e $Setup "-o$w\setup" "app-64.7z" -r -y | Out-Null
$arc = Get-ChildItem "$w\setup" -Recurse -Filter "app-64.7z" | Select-Object -First 1
Parts
foreach ($p in @((Get-MpPreference).ExclusionPath)) { if ($p) { Remove-MpPreference -ExclusionPath $p } }
Set-MpPreference -DisableRealtimeMonitoring $false
for ($i = 0; $i -lt 30 -and -not (Get-MpComputerStatus).RealTimeProtectionEnabled; $i++) { Start-Sleep 2 }
"", "#### the virus scan on, as on a person's computer : $(State)"
Steps "a first install" ([Watch]::Run($Setup, "/S", $dir, $exe)) $false
Free
Steps "the same version over it, as an update" ([Watch]::Run($Setup, "/S", $dir, $exe)) $true
$un = Get-ChildItem $dir -Filter "Uninstall*.exe" | Select-Object -First 1
Start-Process $un.FullName -ArgumentList "/S", "_?=$dir" -Wait; if (Test-Path $dir) { & $wipe $dir }
Parts
