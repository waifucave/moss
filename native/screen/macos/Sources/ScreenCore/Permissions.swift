import Foundation
import CoreGraphics
import ApplicationServices
import ScreenCaptureKit

/// The two privacy grants the helper needs, Screen Recording (capture) and Accessibility (input). `current()` only reads
/// them and never raises a macOS prompt; `ask()` is the one call that may, and the helper runs it only for the engine's `ask`
/// op, which the person's own press sends.
public enum Permissions {
    public struct State: Equatable {
        public var screenRecording: Bool
        public var accessibility: Bool
        /// Screen Recording as macOS's own record has it now (nil: it can't be read here). A process that was running when the person
        /// switched it on goes on without it (`screenRecording` stays false): it has to be started again.
        public var recorded: Bool?
        /// The first missing grant macOS has already recorded as refused: its list has an entry for this program that is off, or that was made for a
        /// copy signed differently and doesn't count for this one. macOS asks nothing then.
        public var refused: String?
        public init(screenRecording: Bool, accessibility: Bool, recorded: Bool? = nil, refused: String? = nil) {
            self.screenRecording = screenRecording
            self.accessibility = accessibility
            self.recorded = recorded
            self.refused = refused
        }
    }

    /// What is granted now: `CGPreflightScreenCaptureAccess()` and `AXIsProcessTrusted()`. Never prompts.
    public static func current() -> State {
        let screen = CGPreflightScreenCaptureAccess(), input = AXIsProcessTrusted()
        let record = preflight("kTCCServiceScreenCapture")
        var refused: String?
        if !screen { refused = record == 1 ? "screenRecording" : nil } else if !input, preflight("kTCCServiceAccessibility") == 1 { refused = "accessibility" }
        return State(screenRecording: screen, accessibility: input, recorded: record.map { $0 == 0 }, refused: refused)
    }

    /// `TCCAccessPreflight`, found at run time: 0 allowed, 1 refused, 2 not decided. A read, never a prompt; nil when this system doesn't have it.
    private static func preflight(_ service: String) -> Int32? {
        guard let h = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY), let s = dlsym(h, "TCCAccessPreflight") else { return nil }
        return unsafeBitCast(s, to: (@convention(c) (CFString, CFDictionary?) -> Int32).self)(service as CFString, nil)
    }

    /// Asks macOS for both grants (its own prompt for Screen Recording, the Accessibility prompt), then reads them again.
    /// A grant given at the prompt shows in the answer only once macOS has recorded it, so the answer may still say false.
    /// macOS puts a program in its Screen Recording list when it asks. On some systems the request alone was seen to show and add nothing, so
    /// the list of what could be shared is asked for too, which is a request of its own; its answer is not used.
    public static func ask() -> State {
        if !CGRequestScreenCaptureAccess() {
            SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { _, _ in }
        }
        // The key's value is `kAXTrustedCheckOptionPrompt`; the literal avoids a global the compiler counts as shared state.
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        return current()
    }

    /// The `permissions` event of the wire.
    public static func event(_ s: State) -> [String: Any] {
        var e: [String: Any] = ["ev": "permissions", "screenRecording": s.screenRecording, "accessibility": s.accessibility]
        if let r = s.recorded { e["restart"] = r && !s.screenRecording }
        if let r = s.refused { e["refused"] = r }
        return e
    }

    /// Whether ScreenCaptureKit ended or refused a capture because the person's permission was declined or is still pending
    /// (`SCStreamError.userDeclined`), as opposed to any other failure.
    public static func isPermissionError(_ error: Error) -> Bool {
        let ns = error as NSError
        return ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userDeclined.rawValue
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
