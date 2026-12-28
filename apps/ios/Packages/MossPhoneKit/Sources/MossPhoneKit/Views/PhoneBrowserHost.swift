import Observation
import SwiftUI
import WebKit

/// The phone's own tabs for the app: the backend the computer drives, and the sheet that opens by itself when the bot opens
/// a tab here, so the person can watch it and tap it (a touch holds the tab and the bot waits; leaving gives it back).
@MainActor @Observable
public final class PhoneBrowserHost {
    public let backend = WebKitBrowserBackend()
    /// The sheet now showing, if any.
    public var presented: PhoneBrowserModel?
    @ObservationIgnored private var seen: Set<String> = []
    /// Tabs opened while a sheet was up: shown one after another as each sheet is dismissed.
    @ObservationIgnored private(set) var pending: [PhoneTab] = []
    @ObservationIgnored private var listener: Task<Void, Never>?

    public init() {}

    /// Follows the backend's events: the first sight of a tab opens its sheet (or queues it behind the one showing), a closed
    /// tab is forgotten.
    public func start() {
        guard listener == nil else { return }
        listener = Task(executorPreference: BrowserLane.shared) { @MainActor [weak self] in
            guard let backend = self?.backend else { return }
            for await e in await backend.events() {
                guard let self else { return }
                self.noticed(e)
            }
        }
    }

    func noticed(_ e: PhoneTabEvent) {
        switch e {
        case .changed(let tab) where !seen.contains(tab.id):
            seen.insert(tab.id)
            if presented == nil { presented = PhoneBrowserModel(tab: tab, backend: backend) } else { pending.append(tab) }
        case .closed(let id):
            seen.remove(id)
            pending.removeAll { $0.id == id }
        default: break
        }
    }

    /// The sheet was dismissed: the next tab that opened meanwhile is shown, on the next turn of the main queue, once the
    /// dismissal has settled (a sheet presented in the turn that dismisses another can be dropped).
    func sheetDismissed() {
        guard presented == nil, !pending.isEmpty else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.presented == nil, !self.pending.isEmpty else { return }
            let next = self.pending.removeFirst()
            self.presented = PhoneBrowserModel(tab: next, backend: self.backend)
        }
    }
}

public extension View {
    /// Opens the phone's own tab sheet over the app when the computer's bot opens a tab on this phone.
    func phoneBrowserSheet(_ host: PhoneBrowserHost) -> some View {
        modifier(PhoneBrowserSheetModifier(host: host))
    }
}

private struct PhoneBrowserSheetModifier: ViewModifier {
    @Bindable var host: PhoneBrowserHost
    func body(content: Content) -> some View {
        content
            .task { host.start() }
            .onChange(of: host.presented == nil) { _, none in if none { host.sheetDismissed() } }
            .sheet(item: $host.presented) { m in
                if let web = host.backend.webView(for: m.tab.id) { NavigationStack { PhoneBrowserSheet(model: m, webView: web) } }
            }
    }
}

extension PhoneBrowserModel: Identifiable { public var id: String { tab.id } }
