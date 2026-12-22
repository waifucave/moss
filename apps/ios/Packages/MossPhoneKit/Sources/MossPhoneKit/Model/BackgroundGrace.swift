import UIKit

/// The short time iOS grants an app that was put away (`beginBackgroundTask`; Apple states no number, about 30 seconds), so
/// the link to the computer keeps working a moment and the tab bar's sessions are current when the app comes back. A
/// suspended app cannot use its socket, and this app asks for no background mode: when the time is up, or the app is
/// back in front, the task is ended.
@MainActor
public final class BackgroundGrace {
    private var task = UIBackgroundTaskIdentifier.invalid
    /// Whether the task is held now.
    public var isHeld: Bool { task != .invalid }

    public init() {}

    public func begin() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "moss-link-grace") { [weak self] in
            // iOS calls this on the main thread when the time is up; the task must be ended before it returns.
            MainActor.assumeIsolated { self?.end() }
        }
    }

    public func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}
