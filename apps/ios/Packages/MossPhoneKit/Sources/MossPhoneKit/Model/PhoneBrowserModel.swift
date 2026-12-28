import Foundation
import Observation

/// The sheet over one of the phone's own tabs: the person watches it and taps it directly. A touch on the page holds the
/// tab (the bot's commands wait: `held` is reported to the computer), and Give back, or leaving the sheet, lets it go.
@MainActor @Observable
public final class PhoneBrowserModel {
    /// Said while the person holds the tab.
    public static let holdingWords = "You're using this tab. The agent waits until you give it back."

    public private(set) var tab: PhoneTab
    public private(set) var held = false
    /// The tab was closed (by the computer): the sheet says so.
    public private(set) var closed = false

    @ObservationIgnored private let backend: PhoneBrowserBackend
    @ObservationIgnored private var listener: Task<Void, Never>?

    public init(tab: PhoneTab, backend: PhoneBrowserBackend) { self.tab = tab; self.backend = backend }

    public var title: String { tab.title.isEmpty ? phoneText("Browser") : tab.title }
    public var host: String? { URL(string: tab.url)?.host }

    /// Follows the tab's changes and its hold (the computer may give it back too).
    public func start() {
        guard listener == nil else { return }
        let id = tab.id
        listener = Task(executorPreference: BrowserLane.shared) { @MainActor [weak self, backend] in
            let stream = await backend.events()
            if let self {
                if let current = await backend.listTabs().first(where: { $0.id == id }) { self.tab = current }
                self.held = await backend.isHeld(tab: id)
            }
            for await e in stream {
                guard let self else { return }
                switch e {
                case .changed(let t) where t.id == id: self.tab = t
                case .held(let i, let h) where i == id: self.held = h
                case .closed(let i) where i == id: self.closed = true
                default: break
                }
            }
        }
    }

    /// The person touched the page: the tab is theirs until they give it back.
    public func userTouched() {
        guard !held, !closed else { return }
        held = true
        Task { await backend.setHeld(true, tab: tab.id) }
    }

    public func giveBack() async {
        guard held else { return }
        held = false
        await backend.setHeld(false, tab: tab.id)
    }

    /// Leaving the sheet gives the tab back.
    public func leave() async {
        listener?.cancel(); listener = nil
        // Whether or not this model saw the hold (the computer's stream may have ended meanwhile), it is given back.
        held = false
        await backend.setHeld(false, tab: tab.id)
        // A tab the computer let go of while the person held it is theirs: it goes with the sheet.
        await backend.closeIfAdopted(tab: tab.id)
    }
}
