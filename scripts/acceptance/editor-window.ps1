# PrintWindow includes the native caption, even beyond the hosted runner's small display.
param([Int64]$Handle, [string]$Path)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Hosted runner only' }
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class EditorCapture {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int l, t, r, b; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
}
'@
[void][EditorCapture]::SetProcessDPIAware()
$rect = New-Object EditorCapture+Rect
if (-not [EditorCapture]::GetWindowRect([IntPtr]$Handle, [ref]$rect)) { throw 'No editor window' }
$image = [Drawing.Bitmap]::new(($rect.r - $rect.l), ($rect.b - $rect.t), [Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [Drawing.Graphics]::FromImage($image)
$dc = $g.GetHdc()
try {
  if (-not [EditorCapture]::PrintWindow([IntPtr]$Handle, $dc, 2)) { throw 'PrintWindow failed' }
} finally { $g.ReleaseHdc($dc); $g.Dispose() }
$image.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
$image.Dispose()
