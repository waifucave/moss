// That something changed in the person's calendars, as macOS says it by itself (EventKit), for the trigger of a routine that runs before an appointment. A call waits
// here until there is a change and hears only that there was one; what it is, the ordinary calls read. This Mac's wake and a set clock count too: a timer that waited
// for an hour is wrong after either. Of the apps reached by scripting macOS says nothing of the kind.
import AppKit
import EventKit

final class Changes {
    static let shared = Changes()
    /// Of this run of the app: what was missed while it didn't run counts as a change.
    private let run = UUID().uuidString.prefix(8)
    private let news = NSCondition()
    private var count = 0
    private var at: String { "\(run):\(count)" }

    private init() {
        let more: (Notification) -> Void = { [weak self] _ in
            guard let self else { return }
            self.news.withLock { self.count += 1; self.news.broadcast() }
        }
        NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: nil, using: more)
        for n: Notification.Name in [.NSSystemClockDidChange, .NSSystemTimeZoneDidChange] { NotificationCenter.default.addObserver(forName: n, object: nil, queue: nil, using: more) }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil, using: more)
    }

    /// Where it stands now, at once where that isn't `since`, else when it changes or the time is over.
    func wait(since: String?, seconds: Int) -> [String: Any] {
        news.withLock {
            let until = Date(timeIntervalSinceNow: Double(seconds))
            while at == since, news.wait(until: until) {}
            return ["at": at, "changed": at != since]
        }
    }
}
