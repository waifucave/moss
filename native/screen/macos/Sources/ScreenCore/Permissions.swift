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
        public init(screenRecording: Bool, accessibility: Bool) {
            self.screenRecording = screenRecording
            self.accessibility = accessibility
        }
    }

    /// What is granted now: `CGPreflightScreenCaptureAccess()` and `AXIsProcessTrusted()`. Never prompts.
    public static func current() -> State {
        State(screenRecording: CGPreflightScreenCaptureAccess(), accessibility: AXIsProcessTrusted())
    }

    /// Asks macOS for both grants (its own prompt for Screen Recording, the Accessibility prompt), then reads them again.
    /// A grant given at the prompt shows in the answer only once macOS has recorded it, so the answer may still say false.
    public static func ask() -> State {
        _ = CGRequestScreenCaptureAccess()
        // The key's value is `kAXTrustedCheckOptionPrompt`; the literal avoids a global the compiler counts as shared state.
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        return current()
    }

    /// The `permissions` event of the wire.
    public static func event(_ s: State) -> [String: Any] {
        ["ev": "permissions", "screenRecording": s.screenRecording, "accessibility": s.accessibility]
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
