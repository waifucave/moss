// What stands on a GitHub runner's screen, front to back: whose window, its layer, where. No titles.
import CoreGraphics
import Foundation
let env = ProcessInfo.processInfo.environment
guard env["GITHUB_ACTIONS"] == "true", env["RUNNER_ENVIRONMENT"] == "github-hosted" else { print("a GitHub runner only"); exit(2) }
print("asleep \(CGDisplayIsAsleep(CGMainDisplayID()) != 0), locked \(((CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Int) ?? 0)")
for w in (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? [] {
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  print("\(w[kCGWindowOwnerName as String] ?? "?") layer \(w[kCGWindowLayer as String] ?? "?") alpha \(w[kCGWindowAlpha as String] ?? "?") at \(b["X"] ?? "?"),\(b["Y"] ?? "?") \(b["Width"] ?? "?")x\(b["Height"] ?? "?")")
}
