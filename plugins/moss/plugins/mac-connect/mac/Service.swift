// What macOS allows this app, for each of the person's apps: read without ever asking, and asked for only at the person's press.
import AppKit
import Contacts
import EventKit

enum Allowed: String { case yes, no, unasked }

enum Service: String {
    case calendar, reminders, contacts, notes, mail, messages, music, history

    /// The app macOS's Automation list names, for the four that are reached by scripting.
    var app: (name: String, bundle: String)? {
        switch self {
        case .notes: ("Notes", "com.apple.Notes")
        case .mail: ("Mail", "com.apple.mail")
        case .messages: ("Messages", "com.apple.MobileSMS")
        case .music: ("Music", "com.apple.Music")
        default: nil
        }
    }
    /// Its page in System Settings › Privacy & Security, by the name of the list and its address.
    var page: (name: String, anchor: String) {
        switch self {
        case .calendar: ("Calendars", "Privacy_Calendars")
        case .reminders: ("Reminders", "Privacy_Reminders")
        case .contacts: ("Contacts", "Privacy_Contacts")
        case .notes, .mail, .messages, .music: ("Automation", "Privacy_Automation")
        case .history: ("Full Disk Access", "Privacy_AllFiles")
        }
    }

    func state() -> Allowed {
        switch self {
        case .calendar, .reminders:
            switch EKEventStore.authorizationStatus(for: self == .calendar ? .event : .reminder) {
            case .fullAccess: return .yes
            case .notDetermined: return .unasked
            default: return .no
            }
        case .contacts:
            switch CNContactStore.authorizationStatus(for: .contacts) {
            case .authorized: return .yes
            case .notDetermined: return .unasked
            default: return .no
            }
        case .notes, .mail, .messages, .music: return automation(ask: false)
        case .history: return historyAllowed() ? .yes : .no
        }
    }

    func mustBeAllowed() throws {
        guard state() != .yes else { return }
        throw Refused("macOS doesn't let MOSS Connect do this yet. The person allows it by connecting this app in MOSS, or in System Settings › Privacy & Security › \(page.name).", why: "not-allowed")
    }

    /// macOS's own question, once. Where it was answered no before, macOS asks no second time, and full disk access it never asks for: then its
    /// settings page opens, and the person turns the switch themselves.
    func ask() -> Allowed {
        var now = state()
        if now == .unasked {
            let done = DispatchSemaphore(value: 0)
            switch self {
            case .calendar: store.requestFullAccessToEvents { _, _ in done.signal() }; done.wait()
            case .reminders: store.requestFullAccessToReminders { _, _ in done.signal() }; done.wait()
            case .contacts: people.requestAccess(for: .contacts) { _, _ in done.signal() }; done.wait()
            case .notes, .mail, .messages, .music: _ = automation(ask: true)
            case .history: break
            }
            now = state()
            if now == .yes && (self == .calendar || self == .reminders) { store.reset() }
            return now
        }
        if now == .no, let url = URL(string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?\(page.anchor)") {
            DispatchQueue.main.sync { _ = NSWorkspace.shared.open(url) }
        }
        return now
    }

    /// Whether this app may script the other. macOS answers that only while the other runs, so it is started first, behind everything else.
    private func automation(ask: Bool) -> Allowed {
        guard let app, start(app.bundle) else { return .no }
        let target = NSAppleEventDescriptor(bundleIdentifier: app.bundle)
        switch AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, ask) {
        case noErr: return .yes
        case OSStatus(errAEEventWouldRequireUserConsent): return .unasked
        default: return .no
        }
    }
    private func start(_ bundle: String) -> Bool {
        let runs = { !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).filter(\.isFinishedLaunching).isEmpty }
        if runs() { return true }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { return false }
        let how = NSWorkspace.OpenConfiguration()
        how.activates = false; how.hides = true; how.addsToRecentItems = false
        NSWorkspace.shared.openApplication(at: url, configuration: how, completionHandler: nil)
        for _ in 0..<100 { if runs() { return true }; usleep(200_000) }
        return false
    }
}
