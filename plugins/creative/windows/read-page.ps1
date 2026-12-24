# Windows's own text recognition (Windows.Media.Ocr), on this computer and offline, for the PDF panel's "Recognize text". Run by Windows PowerShell,
# which every Windows brings; one call, one process, asked through MOSS_READ:
#   languages        the languages whose text recognition is installed, and the person's own among them, as JSON
#   page [<code>]    a picture of a page on the input, its lines of words with their places on the output, as JSON
# A word is [text, left, top, right, bottom] in the picture's own pixels, upright also where the page lies slanted; Windows does not say how sure it is of one.
$ErrorActionPreference = 'Stop'
# The one module the script needs, by its place: looked for by name, PowerShell goes through every module on the computer first (17 s, each time).
$PSModuleAutoLoadingPreference = 'None'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1"
$ask = "$env:MOSS_READ".Split(' ')
$out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object System.Text.UTF8Encoding($false)))
function Answer($value) { $out.Write((ConvertTo-Json $value -Depth 6 -Compress)); $out.Flush() }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  [void][Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  function Await($operation, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $task.Wait(); $task.Result }

  $codes = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
  $own = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if ($ask[0] -eq 'languages') {
    $preferred = ''; if ($own) { $preferred = $own.RecognizerLanguage.LanguageTag } elseif ($codes.Count) { $preferred = $codes[0] }
    Answer @{ languages = $codes; preferred = $preferred }
    exit 0
  }
  $engine = $own
  if ($ask.Count -gt 1 -and $codes -contains $ask[1]) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language $ask[1])) }
  if (-not $engine -and $codes.Count) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language $codes[0])) }
  if (-not $engine) { Answer @{ error = 'Windows has no text recognition installed' }; exit 0 }

  $picture = New-Object System.IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($picture)
  $picture.Position = 0
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync([System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($picture))) ([Windows.Graphics.Imaging.BitmapDecoder])
  # A page larger than Windows reads at once is read smaller, and its places are given in the picture's own pixels again.
  $most = [double][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $scale = [Math]::Min(1.0, $most / [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight))
  $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
  $transform.ScaledWidth = [uint32][Math]::Floor($decoder.PixelWidth * $scale)
  $transform.ScaledHeight = [uint32][Math]::Floor($decoder.PixelHeight * $scale)
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied, $transform, [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $found = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  # Of a slanted page Windows gives the places as if it had been turned straight first: turned back around the picture's middle they lie on the words.
  $turn = 0.0; if ($null -ne $found.TextAngle) { $turn = [double]$found.TextAngle * [Math]::PI / 180 }
  $cos = [Math]::Cos($turn); $sin = [Math]::Sin($turn); $midX = $bitmap.PixelWidth / 2; $midY = $bitmap.PixelHeight / 2
  $lines = New-Object System.Collections.ArrayList
  foreach ($line in $found.Lines) {
    $words = New-Object System.Collections.ArrayList
    foreach ($word in $line.Words) {
      $r = $word.BoundingRect
      $x = $r.X + $r.Width / 2 - $midX; $y = $r.Y + $r.Height / 2 - $midY
      $atX = $midX + $x * $cos - $y * $sin; $atY = $midY + $x * $sin + $y * $cos
      $halfX = ($r.Width * [Math]::Abs($cos) + $r.Height * [Math]::Abs($sin)) / 2; $halfY = ($r.Width * [Math]::Abs($sin) + $r.Height * [Math]::Abs($cos)) / 2
      [void]$words.Add(@($word.Text, (($atX - $halfX) / $scale), (($atY - $halfY) / $scale), (($atX + $halfX) / $scale), (($atY + $halfY) / $scale)))
    }
    if ($words.Count) { [void]$lines.Add($words) }
  }
  Answer @{ language = $engine.RecognizerLanguage.LanguageTag; lines = $lines }
} catch {
  Answer @{ error = "Windows couldn't read the page: $($_.Exception.Message)" }
}
