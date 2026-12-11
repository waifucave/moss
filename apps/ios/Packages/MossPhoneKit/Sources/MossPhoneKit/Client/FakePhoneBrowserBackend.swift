import Foundation

#if DEBUG
/// The phone's tabs in memory, for the model's tests: commands are recorded, and a held tab refuses them as the real one does.
public actor FakePhoneBrowserBackend: PhoneBrowserBackend {
    private var tabs: [String: PhoneTab] = [:]
    private var heldTabs: Set<String> = []
    private var subscribers: [UUID: AsyncStream<PhoneTabEvent>.Continuation] = [:]
    private var counter = 0
    /// Every command that ran, in order.
    public private(set) var ran: [(tab: String, command: PhoneTabCommand)] = []
    /// The hold changes the computer was told of, in order.
    public private(set) var holdReports: [Bool] = []

    public init(tabs: [PhoneTab] = []) { for t in tabs { self.tabs[t.id] = t } }

    public func openTab(id: String?, url: String?) async throws -> PhoneTab {
        if let url, !PhoneBrowserRules.allowed(url: url) { throw PhoneBrowserError("bad_url", "Only http and https pages can be opened.") }
        counter += 1
        if let id, tabs[id] != nil { throw PhoneBrowserError("bad_args", "A tab \(id) is already open.") }
        let t = PhoneTab(id: id ?? "pt_\(counter)", url: url ?? "")
        tabs[t.id] = t
        emit(.changed(t))
        return t
    }
    public func listTabs() async -> [PhoneTab] { tabs.values.sorted { $0.id < $1.id } }
    public func closeTab(id: String) async throws {
        guard tabs[id] != nil else { throw PhoneBrowserError.noTab(id) }
        if heldTabs.contains(id) { throw PhoneBrowserError.held }
        adopted.remove(id)
        tabs[id] = nil
        emit(.closed(id: id))
    }
    public func run(_ command: PhoneTabCommand, in id: String) async throws -> PhoneTabResult {
        guard tabs[id] != nil else { throw PhoneBrowserError.noTab(id) }
        if heldTabs.contains(id) { throw PhoneBrowserError.held }
        ran.append((id, command))
        return .ok
    }
    public func setHeld(_ held: Bool, tab id: String) async {
        guard (heldTabs.contains(id)) != held else { return }
        if held { heldTabs.insert(id) } else { heldTabs.remove(id) }
        holdReports.append(held)
        emit(.held(id: id, held))
    }
    public func isHeld(tab id: String) async -> Bool { heldTabs.contains(id) }
    private var adopted: Set<String> = []
    public func abandon(tabs ids: [String]) async {
        for id in ids where tabs[id] != nil {
            if heldTabs.contains(id) { adopted.insert(id); continue }
            adopted.remove(id)
            tabs[id] = nil
            emit(.closed(id: id))
        }
    }
    public func closeIfAdopted(tab id: String) async {
        guard adopted.contains(id), tabs[id] != nil, !heldTabs.contains(id) else { return }
        adopted.remove(id)
        tabs[id] = nil
        emit(.closed(id: id))
    }
    public func events() async -> AsyncStream<PhoneTabEvent> {
        let id = UUID()
        let (s, c) = AsyncStream<PhoneTabEvent>.makeStream()
        subscribers[id] = c
        c.onTermination = { [weak self] _ in Task { await self?.drop(id) } }
        return s
    }
    private func drop(_ id: UUID) { subscribers[id] = nil }
    private func emit(_ e: PhoneTabEvent) { for c in subscribers.values { c.yield(e) } }
}
#endif
