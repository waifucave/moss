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
    @ObservationIgnored private var listener: Task<Void, Never>?

    public init() {}

    /// Follows the backend's events: the first sight of a tab opens its sheet (once), a closed tab forgets.
    public func start() {
        guard listener == nil else { return }
        listener = Task { [weak self] in
            guard let backend = self?.backend else { return }
            for await e in await backend.events() {
                guard let self else { return }
                switch e {
                case .changed(let tab) where !self.seen.contains(tab.id):
                    self.seen.insert(tab.id)
                    if self.presented == nil { self.presented = PhoneBrowserModel(tab: tab, backend: backend) }
                case .closed(let id):
                    self.seen.remove(id)
                default: break
                }
            }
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
            .sheet(item: $host.presented) { m in
                if let web = host.backend.webView(for: m.tab.id) { NavigationStack { PhoneBrowserSheet(model: m, webView: web) } }
            }
    }
}

extension PhoneBrowserModel: Identifiable { public nonisolated var id: String { tab.id } }
