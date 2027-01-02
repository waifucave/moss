import AppKit
import CoreGraphics

/// MOSS's own windows that asked to be left out of pictures of the screen, such as a character that stands on it. ScreenCaptureKit
/// pictures them all the same, so MOSS's own pictures leave them out by their ids: whoever watches the screen sees what is under them.
/// Another program's window that asks so is no business of this.
public enum LeftOut {
    /// What MOSS's apps say to this Mac when such a window of theirs comes, goes or changes its mind (`apps/desktop/src/main/left-out.ts`). It carries
    /// nothing: whoever hears it looks for itself.
    public static let word = Notification.Name("com.waifucave.moss.windows")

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

    /// Those there are now, on the screen or not yet: one that is made and shown later is left out before it is seen. Places and owners only: no picture is
    /// read, and no permission is needed.
    public static func now() -> Set<CGWindowID> {
        let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
        return ids(in: list) { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier?.hasPrefix("com.waifucave.moss") == true }
    }
}

/// When a running capture looks for them: at once on a word, a few times more right after it (the word may be quicker than the window list), and once a second
/// whatever is said.
struct LookTimes {
    static let every = 1.0
    static let afterWord = [0.03, 0.1, 0.3]
    private var due: [Double] = []

    /// Seconds until the next look, if no word comes before.
    var wait: Double { due.first ?? LookTimes.every }

    /// The next look is the one of every second.
    var atRest: Bool { due.isEmpty }

    mutating func looked(onWord: Bool) {
        if onWord { due = LookTimes.afterWord } else if !due.isEmpty { due.removeFirst() }
    }

    mutating func onceMore() { due = [LookTimes.afterWord.last!] }
}

/// What the capture's filter leaves out, and whether it must be made again.
struct FilterInForce {
    private(set) var ids: Set<CGWindowID>
    /// It was made right at a change, and is made once more when that is a moment past: macOS 26 leaves such windows out by itself as well, and a filter made in
    /// the very moment a window may be in the pictures again has been seen to keep it out (once in 24 times on a runner).
    private(set) var young = false
    private var short: (wanted: Set<CGWindowID>, times: Int)?
    /// A window ScreenCaptureKit doesn't know yet is asked for again at the next looks, and then let be.
    static let tries = 5

    init(wanted: Set<CGWindowID>, found: Set<CGWindowID>) { ids = []; made(wanted: wanted, found: found); young = false }

    /// The same windows, wherever they stand now, need no new one.
    func stands(for wanted: Set<CGWindowID>) -> Bool { wanted == ids }

    mutating func made(wanted: Set<CGWindowID>, found: Set<CGWindowID>) {
        young = !stands(for: wanted)
        if wanted.isSubset(of: found) { ids = wanted; short = nil; return }
        let times = (short?.wanted == wanted ? short!.times : 0) + 1
        short = (wanted, times)
        ids = times >= FilterInForce.tries ? wanted : wanted.intersection(found)
    }
}
