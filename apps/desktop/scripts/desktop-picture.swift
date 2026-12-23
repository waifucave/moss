// Sets the desktop picture of every screen (glass-probe.ts, on a GitHub Mac only) and says what the system draws with.
import AppKit

for s in NSScreen.screens { try NSWorkspace.shared.setDesktopImageURL(URL(fileURLWithPath: CommandLine.arguments[1]), for: s, options: [:]) }
let w = NSWorkspace.shared
print("reduce transparency \(w.accessibilityDisplayShouldReduceTransparency), contrast raised \(w.accessibilityDisplayShouldIncreaseContrast), screen \(NSScreen.main!.frame.size) x\(NSScreen.main!.backingScaleFactor)")
