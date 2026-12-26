// The person's press on the Stop of the sign that names who uses the computer (OpenSky draws it), for stop-click-step.ts: found by its windows, pressed with
// the pointer. `look` says only where it is. Prints `x,y`, or `none`.
import AppKit

let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
// Its two windows lie right under the menu bar's level: the words with their shadow, and Stop, 28 points high.
let stop = all.first { one in
    let box = CGRect(dictionaryRepresentation: one[kCGWindowBounds as String] as! CFDictionary)!
    return one[kCGWindowLayer as String] as? Int == Int(CGWindowLevelForKey(.mainMenuWindow)) - 1 && box.height == 28 && box.width > 40 && box.width < 120
}
guard let stop else { print("none"); exit(0) }
let box = CGRect(dictionaryRepresentation: stop[kCGWindowBounds as String] as! CFDictionary)!
let at = CGPoint(x: box.midX, y: box.midY)
if CommandLine.arguments.dropFirst().first != "look" {
    for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: kind, mouseCursorPosition: at, mouseButton: .left)!.post(tap: .cghidEventTap)
        usleep(50_000)
    }
}
print("\(Int(at.x)),\(Int(at.y))")
