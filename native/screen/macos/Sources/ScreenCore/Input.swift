import Foundation
import CoreGraphics

/// Mouse and key injection with CGEvent. Coordinates are global points, top-left origin.
public enum Input {
    private static let source = CGEventSource(stateID: .hidSystemState)

    @discardableResult
    public static func moveMouse(to p: CGPoint) -> Bool {
        guard let e = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) else { return false }
        e.post(tap: .cghidEventTap)
        return true
    }

    @discardableResult
    public static func click(at p: CGPoint) -> Bool {
        guard moveMouse(to: p),
              let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left),
              let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)
        else { return false }
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        return true
    }

    @discardableResult
    public static func key(_ code: CGKeyCode) -> Bool {
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else { return false }
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        return true
    }
}
