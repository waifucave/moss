# Screen probe for a Windows runner: session, screen size, one capture, cursor read-back,
# and the count of hardware H.264 encoder MFTs. Reads what the image allows; changes nothing.
$ErrorActionPreference = 'Continue'
$runner = $env:SCREEN_RUNNER
function Row($name, $value) { Write-Output "[screen] $runner $name=$value" }

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ScreenNative {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct TypeInfo { public Guid Major; public Guid Sub; }
  [DllImport("kernel32.dll")] public static extern bool ProcessIdToSessionId(uint pid, out uint sid);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("mfplat.dll")] static extern int MFStartup(uint version, uint flags);
  [DllImport("mfplat.dll")] static extern int MFTEnumEx(Guid cat, uint flags, IntPtr inType, ref TypeInfo outType, out IntPtr acts, out uint count);
  // Count of H.264 video encoder MFTs for the given MFT_ENUM_FLAG value; negative = HRESULT.
  public static long CountH264Encoders(uint flags) {
    int hr = MFStartup(0x00020070, 0);
    if (hr < 0) return hr;
    Guid cat = new Guid("f79eac7d-e545-4387-bdee-d647d7bde42a");
    TypeInfo o = new TypeInfo();
    o.Major = new Guid("73646976-0000-0010-8000-00AA00389B71");
    o.Sub = new Guid("34363248-0000-0010-8000-00AA00389B71");
    IntPtr acts; uint n;
    hr = MFTEnumEx(cat, flags, IntPtr.Zero, ref o, out acts, out n);
    if (hr < 0) return hr;
    if (acts != IntPtr.Zero) Marshal.FreeCoTaskMem(acts);
    return n;
  }
}
"@
Add-Type -AssemblyName System.Drawing

try {
  $sid = [uint32]0
  [void][ScreenNative]::ProcessIdToSessionId([uint32]$PID, [ref]$sid)
  Row 'session_id' $sid
  Row 'session_interactive' ($sid -ne 0)
  Row 'user_interactive' ([Environment]::UserInteractive)
} catch { Row 'session_id' "can't run: $($_.Exception.Message)" }

[void][ScreenNative]::SetProcessDPIAware()
$w = [ScreenNative]::GetSystemMetrics(0)
$h = [ScreenNative]::GetSystemMetrics(1)
Row 'screen' "${w}x${h}"

try {
  if ($w -le 0 -or $h -le 0) { throw "no screen size" }
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen(0, 0, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $g.Dispose()
  $nonblack = $false
  foreach ($yy in 0..31) { foreach ($xx in 0..31) {
    $c = $bmp.GetPixel([int]($xx * ($w - 1) / 31), [int]($yy * ($h - 1) / 31))
    if ($c.R -ne 0 -or $c.G -ne 0 -or $c.B -ne 0) { $nonblack = $true }
  } }
  $bmp.Dispose()
  Row 'capture' 'true'
  Row 'capture_nonblack' $nonblack
} catch { Row 'capture' "false (can't run: $($_.Exception.Message))" }

try {
  $set = [ScreenNative]::SetCursorPos(321, 234)
  Start-Sleep -Milliseconds 200
  $p = New-Object ScreenNative+POINT
  $got = [ScreenNative]::GetCursorPos([ref]$p)
  Row 'input_location' "$($p.X),$($p.Y)"
  Row 'input' ($set -and $got -and $p.X -eq 321 -and $p.Y -eq 234)
} catch { Row 'input' "false (can't run: $($_.Exception.Message))" }

try {
  $hw = [ScreenNative]::CountH264Encoders(0x4)   # MFT_ENUM_FLAG_HARDWARE
  $sw = [ScreenNative]::CountH264Encoders(0x1)   # MFT_ENUM_FLAG_SYNCMFT
  Row 'h264_hw_encoder_mfts' $hw
  Row 'h264_sw_encoder_mfts' $sw
} catch { Row 'h264_hw_encoder_mfts' "can't run: $($_.Exception.Message)" }
