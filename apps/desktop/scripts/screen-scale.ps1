# A GitHub runner's Windows screen as a laptop's: its size and its scale, as Settings' own "Scale" sets them, and a window made as large as the screen.
param([int]$Width, [int]$Height, [int]$Scale, [string]$Largest)
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { Write-Error 'a GitHub-hosted runner only'; exit 2 }
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Screen1 {
  [DllImport("user32.dll", SetLastError = true)] public static extern bool SystemParametersInfo(int a, int b, IntPtr c, int d);
  [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int how);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
  struct Box { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Box b);
  delegate bool Each(IntPtr w, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr p);
  public static IntPtr Named(string part) {
    // The largest that has it: the app's small windows may share the name.
    IntPtr found = IntPtr.Zero;
    int most = 0;
    EnumWindows((w, p) => {
      var s = new StringBuilder(300);
      GetWindowText(w, s, 300);
      if (!IsWindowVisible(w) || !s.ToString().Contains(part)) return true;
      Box b;
      GetWindowRect(w, out b);
      if ((b.R - b.L) * (b.B - b.T) > most) { most = (b.R - b.L) * (b.B - b.T); found = w; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[Screen1]::SetProcessDPIAware() | Out-Null
if ($Width) {
  Set-DisplayResolution -Width $Width -Height $Height -Force | Out-Null
  Start-Sleep -Seconds 2
}
if ($Scale) {
  # The steps Windows offers, counted from the one it recommends (100 % here).
  $step = [array]::IndexOf(@(100, 125, 150, 175, 200), $Scale)
  if ($step -lt 0) { Write-Error "no scale $Scale"; exit 1 }
  [Screen1]::SystemParametersInfo(0x9F, $step, [IntPtr]::Zero, 1) | Out-Null
  Start-Sleep -Seconds 2
  # Asked of a new program: this one keeps the scale it started with.
  $now = powershell -NoProfile -Command "Add-Type -Namespace W -Name D -MemberDefinition '[DllImport(\`"user32.dll\`")] public static extern bool SetProcessDPIAware(); [DllImport(\`"user32.dll\`")] public static extern uint GetDpiForSystem();'; [W.D]::SetProcessDPIAware() | Out-Null; [W.D]::GetDpiForSystem()"
  Write-Output "scale $([int]$now * 100 / 96)"
}
if ($Largest) {
  $w = [Screen1]::Named($Largest)
  if ($w -eq [IntPtr]::Zero) { Write-Error "no window with $Largest in its title"; exit 1 }
  [Screen1]::ShowWindow($w, 3) | Out-Null
  [Screen1]::SetForegroundWindow($w) | Out-Null
}
