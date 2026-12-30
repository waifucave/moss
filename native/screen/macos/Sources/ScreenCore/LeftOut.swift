import AppKit
import CoreGraphics

/// MOSS's own windows that asked to be left out of pictures of the screen, such as a character that stands on it. ScreenCaptureKit
/// pictures them all the same, so MOSS's own pictures leave them out by their ids: whoever watches the screen sees what is under them.
/// Another program's window that asks so is no business of this.
public enum LeftOut {
    /// The ids among `windows` (the window list's own dictionaries) that say so, of the programs `ours` names.
    public static func ids(in windows: [[String: Any]], ours: (pid_t) -> Bool) -> Set<CGWindowID> {
        var out: Set<CGWindowID> = []
        for w in windows {
            guard let state = w[kCGWindowSharingState as String] as? NSNumber, state.uint32Value == CGWindowSharingType.none.rawValue,
                  let id = w[kCGWindowNumber as String] as? NSNumber, let pid = w[kCGWindowOwnerPID as String] as? NSNumber,
                  ours(pid.int32Value) else { continue }
            out.insert(CGWindowID(id.uint32Value))
        }
        return out
    }

    /// Those on the screen now. Places and owners only: no picture is read, and no permission is needed.
    public static func now() -> Set<CGWindowID> {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        return ids(in: list) { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier?.hasPrefix("com.waifucave.moss") == true }
    }
}
