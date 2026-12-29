# The two things glass-probe.ts needs of Windows (a GitHub runner only): set the desktop picture, or photograph the screen to a PNG.
param([string]$Set, [string]$Shot)
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { Write-Error 'a GitHub-hosted runner only'; exit 2 }
if ($Set) {
  Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SystemParametersInfo(int a, int b, string c, int d);'
  if (-not [W.U]::SystemParametersInfo(20, 0, $Set, 3)) { Write-Error 'the desktop picture was refused'; exit 1 }
  $p = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction SilentlyContinue
  Write-Output "windows $([Environment]::OSVersion.Version), transparency $($p.EnableTransparency)"
}
if ($Shot) {
  # In the screen's own pixels, whatever its scale (screen-scale.ps1).
  Add-Type -Namespace W -Name D -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [W.D]::SetProcessDPIAware() | Out-Null
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $i.Save($Shot, [System.Drawing.Imaging.ImageFormat]::Png)
}
