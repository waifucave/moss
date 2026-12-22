import Foundation
import CoreGraphics
import ApplicationServices
import ScreenCaptureKit

/// The two privacy grants the helper needs, Screen Recording (capture) and Accessibility (input). `current()` only reads them and never raises a
/// macOS prompt; the two requests may, and only the guide makes them, which the person's own press opens.
public enum Permissions {
    public struct State: Equatable {
        public var screenRecording: Bool
        public var accessibility: Bool
        /// macOS says control is on, and also that input can't be posted everywhere: from 27.3 it may be allowed for chosen apps only.
        public var limited: Bool
        public init(screenRecording: Bool, accessibility: Bool, limited: Bool = false) {
            self.screenRecording = screenRecording
            self.accessibility = accessibility
            self.limited = limited
        }
    }

    /// What is granted now. Never prompts. A process that was running when the person switched on Screen Recording goes on reading it as off: a
    /// newly started one reads it right.
    public static func current(on v: MacVersion = .here) -> State {
        let input = AXIsProcessTrusted()
        return State(screenRecording: CGPreflightScreenCaptureAccess(), accessibility: input, limited: input && v.overridePage && !CGPreflightPostEventAccess())
    }

    /// Asks macOS for Screen Recording. macOS puts a program in that list when it asks. On some systems the request alone was seen to show and add
    /// nothing, so the list of what could be shared is asked for too, which is a request of its own; its answer is not used.
    public static func askScreen(_ done: @escaping @Sendable () -> Void) {
        if CGRequestScreenCaptureAccess() { done(); return }
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { _, _ in done() }
    }

    /// Asks macOS for control. From 27.3 no question comes, and the request may still put the program in the page's list.
    public static func askControl() {
        // The key's value is `kAXTrustedCheckOptionPrompt`; the literal avoids a global the compiler counts as shared state.
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }

    /// The `permissions` event of the wire, and what `moss-screen --grants` prints.
    public static func event(_ s: State) -> [String: Any] {
        var e: [String: Any] = ["ev": "permissions", "screenRecording": s.screenRecording, "accessibility": s.accessibility]
        if s.limited { e["limited"] = true }
        return e
    }

    /// Whether macOS has just said that its entry for this program was made for a copy signed differently: that entry stands in the list, perhaps
    /// switched on, and gives nothing. Only macOS's log says it, one line at each read (seen on macOS 27); false when it doesn't or can't be read.
    /// `read` runs the tool; it takes a second or more.
    public static func olderEntry(id: String?, service: String, read: ([String]) -> String = Permissions.log) -> Bool {
        guard let id = id, id.range(of: "^[A-Za-z0-9.-]{1,128}$", options: .regularExpression) != nil else { return false }
        let line = "Failed to match existing code requirement for subject \(id) and service \(service)"
        return read(["show", "--last", "2m", "--style", "compact", "--predicate", "process == \"tccd\" AND eventMessage CONTAINS \"\(line)\""]).contains(line)
    }

    public static func log(_ args: [String]) -> String {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/log"); p.arguments = args; p.standardOutput = out; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return "" }
        DispatchQueue.global().asyncAfter(deadline: .now() + 25) { if p.isRunning { p.terminate() } }
        return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    }

    /// Apple's own command that takes one app's entry for one permission out of macOS's list, and gives nothing: `tccutil reset <permission> <app>`.
    /// nil unless the app is MOSS Screen, so no other app's entry is ever named; without an app the command would take out everyone's.
    public static func clearArgs(id: String?, _ p: GuidePermission) -> [String]? {
        guard let id = id, id.range(of: "^com\\.waifucave\\.moss\\.screen(\\.[a-z-]{1,32})?$", options: .regularExpression) != nil else { return nil }
        return ["reset", p.resetName, id]
    }

    /// Whether ScreenCaptureKit ended or refused a capture because the person's permission was declined or is still pending
    /// (`SCStreamError.userDeclined`), as opposed to any other failure.
    public static func isPermissionError(_ error: Error) -> Bool {
        let ns = error as NSError
        return ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userDeclined.rawValue
    }
}

/// Who started this program: the engine speaks to it through a pipe (or a socket pair) on its input; Launch Services gives it none.
public enum Opened {
    public static func byTheEngine(stdin fd: Int32) -> Bool {
        var s = stat()
        guard fstat(fd, &s) == 0 else { return false }
        return [S_IFIFO, S_IFSOCK].contains(s.st_mode & S_IFMT)
    }
}

/// Whether the process is its own TCC-responsible process (macOS judges its privacy grants by the app it is the executable of, not by
/// the program that started it). A helper started with its responsibility disclaimed (the engine's spawn trampoline) is; one that
/// inherited it from the engine is not.
public enum Responsibility {
    public typealias Lookup = (pid_t) -> pid_t?

    /// `responsibility_get_pid_responsible_for_pid`, found in libSystem at run time; nil when this system doesn't have it.
    public static let system: Lookup = { pid in
        // RTLD_DEFAULT is (void *)-2 on macOS.
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return nil }
        let function = unsafeBitCast(symbol, to: (@convention(c) (pid_t) -> pid_t).self)
        return function(pid)
    }

    /// True only when the lookup answers this process's own pid; false when the symbol is missing or the lookup fails.
    public static func isOwn(pid: pid_t = getpid(), lookup: Lookup = Responsibility.system) -> Bool {
        guard let responsible = lookup(pid), responsible > 0 else { return false }
        return responsible == pid
    }
}
