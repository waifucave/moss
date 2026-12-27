// One press of the main button at a point of the screen, for page-probe.ts on a GitHub-hosted runner: what the app sees is then the system's own input.
import CoreGraphics
import Foundation

if ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true", CommandLine.arguments.dropFirst() == ["escape"] {
    for down in [true, false] {
        guard let key = CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down) else { exit(1) }
        key.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.1)
    }
    exit(0)
}

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true", CommandLine.arguments.count == 3,
      let x = Double(CommandLine.arguments[1]), let y = Double(CommandLine.arguments[2]) else { print("a runner, and x y"); exit(2) }
let at = CGPoint(x: x, y: y)
// (A card takes no press of a pointer that has only just come over it.)
for (type, wait) in [(CGEventType.mouseMoved, 1.6), (.leftMouseDown, 0.08), (.leftMouseUp, 0.1)] {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left) else { print("no event"); exit(1) }
    if type != .mouseMoved { event.setIntegerValueField(.mouseEventClickState, value: 1) }
    event.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: wait)
}
print("pressed at \(Int(x)),\(Int(y)); may post: \(CGPreflightPostEventAccess())")
