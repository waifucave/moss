# A proof, on a branch that never joins: both apps' Windows installers before and after the program is moved into place in place of being
# copied. Each installer is started as the install check starts it and watched; after each one, the program's folder is compared file by
# file with what the installer carries.
param([string]$Before, [string]$After, [ValidateSet("off", "on")][string]$Scan = "off", [string]$App, [switch]$Try)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.IO; using System.Linq; using System.Diagnostics; using System.Threading; using System.Collections.Generic; using System.Runtime.InteropServices; using Microsoft.Win32;
public class Sample { public double T, Cpu; public double ReadMB, WriteMB, FreeMB, ArchiveMB; public bool Tmp, Out, Exe, Res, Reg, Old; public string Others; }
public static class Tree {
  // Every file under a folder: its path, size and SHA-256, the installer's own two files left out.
  public static string[] Of(string dir) {
    return Directory.GetFiles(dir, "*", SearchOption.AllDirectories).AsParallel().Select(f => {
      using (var h = System.Security.Cryptography.SHA256.Create()) using (var s = File.Open(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        return f.Substring(dir.Length + 1) + "|" + s.Length + "|" + BitConverter.ToString(h.ComputeHash(s));
    }).Where(x => !x.StartsWith("Uninstall ") && !x.StartsWith("uninstallerIcon.ico")).OrderBy(x => x, StringComparer.Ordinal).ToArray();
  }
}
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
        if (Directory.Exists(folder + ".unpacking")) s.Out = true;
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
    @("unpacked", $out, $cop),
    @("put into the program's folder", $cop, $reg),
    @("registry, shortcuts, and the temporary folder deleted", $reg, $gone),
    @("the end", $gone, ($s.Count - 1)))
  foreach ($r in $rows) {
    $a = $s[$r[1]]; $b = $s[$r[2]]
    "{0,-58} {1,6:N1} s   processor {2,5:N1} s   read {3,6:N0} MB   written {4,6:N0} MB   disk {5,7:N0} MB" -f $r[0], ($b.T - $a.T), ($b.Cpu - $a.Cpu), ($b.ReadMB - $a.ReadMB), ($b.WriteMB - $a.WriteMB), -($b.FreeMB - $a.FreeMB)
  }
}
function State { $s = Get-MpComputerStatus; $p = Get-MpPreference; "real-time scan on: $($s.RealTimeProtectionEnabled); folders left out: $(@($p.ExclusionPath) -join ', ')" }

# Before the long build: whether the watching and the comparing work, over a program that only waits and a small folder.
if ($Try) {
  Steps "a program that waits three seconds" ([Watch]::Run("$env:SystemRoot\System32\cmd.exe", "/c ping -n 4 127.0.0.1", "$env:TEMP\none", "none.exe")) $false
  $files = [Tree]::Of("$PWD\packaging"); "$($files.Count) files read, the first $($files[0])"; State; exit 0
}
if ($Scan -eq "on") {
  foreach ($p in @((Get-MpPreference).ExclusionPath)) { if ($p) { Remove-MpPreference -ExclusionPath $p } }
  Set-MpPreference -DisableRealtimeMonitoring $false
  for ($i = 0; $i -lt 30 -and -not (Get-MpComputerStatus).RealTimeProtectionEnabled; $i++) { Start-Sleep 2 }
}
State
$programs = "$env:LOCALAPPDATA\Programs"; $w = "$env:TEMP\proof"; New-Item -ItemType Directory -Force $w, "$env:USERPROFILE\.moss" | Out-Null
$log = "$env:USERPROFILE\.moss\logs\installer-hooks.log"
$failed = @(); $times = @()
function Row($name, $ok, $why) { "ROW $(if ($ok) { 'PASS' } else { 'FAIL' })  $name$(if (-not $ok) { ": $why" })"; if (-not $ok) { $script:failed += $name } }
$apps = @(
  @{ name = "MOSS Code"; exe = "MOSS Code.exe"; dir = "$programs\@waifucavemoss-desktop"; setup = "MOSS-Code-Setup" },
  @{ name = "MOSS"; exe = "MOSS.exe"; dir = "$programs\@waifucavemoss-moss"; setup = "MOSS-Setup" })
foreach ($one in $apps | Where-Object { $_.name -eq $App }) {
  $dir = $one.dir; $n = $one.name
  $old = (Get-ChildItem $Before -Recurse -Filter "$($one.setup)-*.exe" | Select-Object -First 1).FullName
  $new = (Get-ChildItem $After -Recurse -Filter "$($one.setup)-*.exe" | Select-Object -First 1).FullName
  "", "######## $n : before $(Split-Path $old -Leaf), after $(Split-Path $new -Leaf)"
  7z e $new "-o$w\arc" "app-64.7z" -r -y | Out-Null; 7z x "$w\arc\app-64.7z" "-o$w\ref" -y | Out-Null
  $carries = [Tree]::Of("$w\ref"); cmd /c rd /s /q "$w\ref"; cmd /c rd /s /q "$w\arc"
  "it carries $($carries.Count) files"
  function Install($setup, $what, [bool]$update) {
    if (Test-Path $log) { Remove-Item $log }
    $s = [Watch]::Run($setup, "/S", $dir, $one.exe); Steps "$n, $what" $s $update
    $script:times += [pscustomobject]@{ scan = $Scan; app = $n; what = $what; seconds = [math]::Round($s[-1].T, 1) }
  }
  function Said { if (Test-Path $log) { Get-Content $log -Raw } else { "" } }
  function Whole($what, $extra) {
    $have = [Tree]::Of($dir); $d = @(Compare-Object $carries $have | Where-Object { $_.InputObject.Split("|")[0] -notin $extra })
    Row "$n, $what : every file is there with its bytes" ($d.Count -eq 0) "$($d.Count) differ, first $($d | Select-Object -First 3 | ForEach-Object { $_.SideIndicator + $_.InputObject.Split('|')[0] })"
    Row "$n, $what : nothing is left beside the program's folder" (-not (Test-Path "$dir.unpacking")) "$dir.unpacking is there"
  }
  function Remove-App($what) {
    $t = (Measure-Command { Start-Process (Join-Path $dir "Uninstall $n.exe") -ArgumentList "/S", "_?=$dir" -Wait }).TotalSeconds
    $script:times += [pscustomobject]@{ scan = $Scan; app = $n; what = $what; seconds = [math]::Round($t, 1) }
    Row "$n, $what : the program is gone" (-not (Test-Path "$dir\resources") -and -not (Test-Path "$dir\$($one.exe)")) "files are left"
    if (Test-Path $dir) { cmd /c rd /s /q $dir }
  }
  function Version { ((& "$dir\resources\daemon\moss-core.exe" --version) -join " ").Trim() }

  Install $old "first install, before" $false
  Remove-App "removal, before"
  Install $new "first install, after" $false
  Whole "a first install" @()
  $said = Said; Row "$n, a first install : the files were moved" ($said -match "moved into place") $said
  # Every file has the rights its folder gives it, and none of its own.
  $own = @("$dir\$($one.exe)", "$dir\resources", "$dir\resources\daemon\moss-core.exe" | Where-Object { @((Get-Acl $_).Access | Where-Object { -not $_.IsInherited }).Count -gt 0 })
  $probe = "$programs\probe"; New-Item -ItemType Directory $probe | Out-Null; $want = (Get-Acl $probe).Access | ForEach-Object { "$($_.IdentityReference) $($_.FileSystemRights)" } | Sort-Object -Unique
  $have = (Get-Acl "$dir\resources").Access | ForEach-Object { "$($_.IdentityReference) $($_.FileSystemRights)" } | Sort-Object -Unique; Remove-Item $probe
  Row "$n, a first install : the rights are the ones a new folder there gets" ($own.Count -eq 0 -and ($want -join ";") -eq ($have -join ";")) "own: $own; want $($want -join ';'); have $($have -join ';')"
  Remove-App "removal, after"

  Install $old "first install, before, again" $false
  Install $old "update by the installer before" $true
  Install $new "update over the older version, after" $true
  Whole "an update over an older version" @()
  $v = Version; Row "$n, an update : the engine is the new version" ($v -match "0\.124\.1") $v

  # An update while the app runs, as a person who starts the installer by hand would do it.
  Start-Process "$dir\$($one.exe)" | Out-Null
  $mine = { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase) }) }
  for ($i = 0; $i -lt 45 -and (& $mine).Count -lt 3; $i++) { Start-Sleep 1 }; Start-Sleep 10
  $before = & $mine; "running: $($before.Count) processes: $(($before | ForEach-Object Name | Sort-Object -Unique) -join ', ')"
  Row "$n runs before the update" ($before.Count -gt 0) "it didn't start"
  Install $new "update while it runs, after" $true
  $still = @(& $mine | Where-Object { $_.ProcessId -in $before.ProcessId })
  Row "$n, an update while it runs : what ran from its folder was ended" ($still.Count -eq 0) "$($still | ForEach-Object Name)"
  Whole "an update while it runs" @()
  Start-Process "$dir\$($one.exe)" | Out-Null; for ($i = 0; $i -lt 45 -and (& $mine).Count -lt 3; $i++) { Start-Sleep 1 }
  Row "$n starts again after it" ((& $mine).Count -gt 0) "it didn't start"
  Remove-App "removal while it runs, after"

  # Something of that name is there already: copied, and whole.
  New-Item -ItemType Directory "$dir\resources" | Out-Null; Set-Content "$dir\resources\left.txt" "left"
  Install $new "first install over a folder that was left, after" $false
  $said = Said; Row "$n, a folder that was left : the rest was copied" ($said -match "couldn't be moved into place") $said
  Whole "a folder that was left" @("resources\left.txt")
  Remove-App "removal, after the folder that was left"

  # Another program holds one of the new files, as a virus scan does: copied, and whole.
  $holder = Start-Job -ArgumentList "$dir.unpacking\resources\app.asar" { param($f) for ($i = 0; $i -lt 3000; $i++) { try { $h = [IO.File]::Open($f, "Open", "Read", "ReadWrite"); Start-Sleep 90; $h.Close(); break } catch { Start-Sleep -Milliseconds 50 } } }
  Install $new "first install with a file held, after" $false
  $said = Said; Row "$n, a file held by another program : the rest was copied" ($said -match "couldn't be moved into place") $said
  Stop-Job $holder; Remove-Job $holder
  $have = [Tree]::Of($dir); $d = @(Compare-Object $carries $have); Row "$n, a file held by another program : every file is there with its bytes" ($d.Count -eq 0) "$($d.Count) differ"
  if (Test-Path "$dir.unpacking") { "left beside it: $((Get-ChildItem "$dir.unpacking" -Recurse -File).Count) file(s), while it was held" }
  Install $new "update after that, after" $true
  Whole "the next update after that" @()
  Remove-App "the last removal"
}
"", "#### times"; $times | Format-Table -AutoSize | Out-String -Width 160
if ($failed.Count -gt 0) { "FAILED: $($failed -join '; ')"; exit 1 }
"every row passed"; exit 0
