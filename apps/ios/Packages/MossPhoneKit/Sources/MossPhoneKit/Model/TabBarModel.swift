import Foundation
import Observation

// MOSS Code's tab bar: icons for at most four sessions the person moves between, on the system's own tab bar. Until he first
// edits it, it shows the four sessions with the latest activity; from his first edit on it is his own list, kept on this phone
// per computer, of which the first four are drawn (a longer list kept from before stays as it is; the rest are in the sidebar).

/// Where the person's own bar is kept: session ids in order, per paired computer; `nil` until he first edits it.
public protocol BarStore: AnyObject {
    func ids(computer: String) -> [String]?
    func save(_ ids: [String], computer: String)
    /// Whether the person was in a chat last, not in a session: a new one begins there.
    var chatLast: Bool { get set }
}
public final class MemoryBarStore: BarStore {
    public var lists: [String: [String]]
    public var chatLast: Bool
    public init(_ lists: [String: [String]] = [:], chatLast: Bool = false) { self.lists = lists; self.chatLast = chatLast }
    public func ids(computer: String) -> [String]? { lists[computer] }
    public func save(_ ids: [String], computer: String) { lists[computer] = ids }
}
public final class DefaultsBarStore: BarStore {
    static let prefix = "moss.code.bar."
    /// Where the session opened last is kept. No environment is named so.
    static func lastSessionKey(_ hostID: String) -> String { prefix + (hostID == "default" ? "" : "host.\(hostID).") + "#last" }
    /// Removes one host's saved tab bar lists.
    public static func clear(hostID: String, defaults: UserDefaults = .standard) {
        if hostID == "default" {
            for k in defaults.dictionaryRepresentation().keys where k.hasPrefix(prefix) && !k.hasPrefix(prefix + "host.") {
                defaults.removeObject(forKey: k)
            }
        } else {
            let scoped = prefix + "host.\(hostID)."
            for k in defaults.dictionaryRepresentation().keys where k.hasPrefix(scoped) {
                defaults.removeObject(forKey: k)
            }
        }
    }
    /// What an unpair of the last host leaves of this app's own settings: nothing (the bar named those computers' sessions).
    public static func clearAll(defaults: UserDefaults = .standard) {
        for k in defaults.dictionaryRepresentation().keys where k.hasPrefix(prefix) { defaults.removeObject(forKey: k) }
    }
    private let hostID: String
    private let defaults: UserDefaults
    public init(hostID: String = "default", defaults: UserDefaults = .standard) {
        self.hostID = hostID
        self.defaults = defaults
    }
    private func key(for computer: String) -> String {
        hostID == "default" ? Self.prefix + computer : Self.prefix + "host.\(hostID)." + computer
    }
    public func ids(computer: String) -> [String]? { defaults.stringArray(forKey: key(for: computer)) }
    public func save(_ ids: [String], computer: String) { defaults.set(ids, forKey: key(for: computer)) }
    /// No environment is named so.
    public var chatLast: Bool {
        get { defaults.bool(forKey: key(for: "#chat")) }
        set { defaults.set(newValue, forKey: key(for: "#chat")) }
    }
}

/// One item of the bar: a session, the icon it shows and whether it needs the person.
public struct BarItem: Identifiable, Hashable, Sendable {
    public var row: SessionRow
    public var icon: String
    public var id: String { row.id }
    public var needsYou: Bool { (row.needsYou?.total ?? 0) > 0 }
    /// What VoiceOver says: the session's title and where it runs.
    public var label: String { "\(row.title ?? row.untitled), \(row.computer)" }
}

/// A computer's sessions in the picker.
public struct BarPickerSection: Identifiable, Equatable, Sendable {
    public var computer: String
    public var rows: [SessionRow]
    public var id: String { computer }
}

@MainActor @Observable
public final class TabBarModel {
    /// The bar holds four sessions: the system tab bar does not scroll.
    public static let maxItems = 4
    public static let iconFailed = "The icon wasn't changed."
    public static let fullLine = "The bar holds 4 sessions. Remove one to add another."

    /// The paired computer the bar is kept for.
    @ObservationIgnored public var computer: String { didSet { if computer != oldValue { reloadStored() } } }
    /// A short line under a change that didn't go (the icon).
    public private(set) var errorLine: String?
    /// The person made the bar his own (it no longer follows the running sessions).
    public private(set) var edited = false
    public private(set) var storedIDs: [String] = []
    /// The session on screen (its conversation is kept even when it is not on the bar).
    public private(set) var shownID: String?
    /// An icon chosen here and not yet confirmed by a `sessionChanged`: "" is none (the default pick).
    public private(set) var iconOverride: [String: String] = [:]

    public let sessions: SessionsListModel
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private let store: BarStore
    @ObservationIgnored private let hostID: String
    @ObservationIgnored private let draftStore: HostDraftStore?
    @ObservationIgnored private var models: [String: ConversationModel] = [:]
    @ObservationIgnored private var requested: String?
    @ObservationIgnored private var lastKept: [String] = []
    /// Icons the computer accepted whose `sessionChanged` has not come yet.
    @ObservationIgnored private var iconConfirmed: Set<String> = []
    @ObservationIgnored private var loop: Task<Void, Never>?

    public init(client: EngineClient, sessions: SessionsListModel, store: BarStore, computer: String, hostID: String = "default", draftStore: HostDraftStore? = nil) {
        self.client = client; self.sessions = sessions; self.store = store; self.computer = computer
        self.hostID = hostID; self.draftStore = draftStore
        reloadStored()
    }

    private func reloadStored() {
        if let ids = store.ids(computer: computer) { storedIDs = ids; edited = true } else { storedIDs = []; edited = false }
    }
    private func persist() { store.save(storedIDs, computer: computer) }

    // MARK: What is on the bar

    /// The sessions the bar may hold: not archived, not a bot's thread, not a child.
    private var eligible: [SessionRow] { sessions.rows.filter { $0.archived != true && $0.isListed } }

    /// With fixed destinations the initial tab list is empty. Follow extra
    /// conversations only after the person has chosen them.
    @ObservationIgnored var fixedDestinations = false
    private var barRows: [SessionRow] {
        if fixedDestinations && !edited { return [] }
        if edited {
            let byID = Dictionary(eligible.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            return Array(storedIDs.compactMap { byID[$0] }.prefix(Self.maxItems))
        }
        return Array(eligible.sorted { ($0.updatedAt, $1.id) > ($1.updatedAt, $0.id) }.prefix(Self.maxItems))
    }

    public func shownIcon(_ row: SessionRow) -> String {
        if let o = iconOverride[row.id] { return SessionIcons.shown(icon: o.isEmpty ? nil : o, session: row.id) }
        // The list's row is the current one (a row held by a screen may be older).
        let latest = sessions.sessions.first { $0.id == row.id } ?? row
        return SessionIcons.shown(icon: latest.icon, session: row.id)
    }

    public var items: [BarItem] { barRows.map { BarItem(row: $0, icon: shownIcon($0)) } }
    public func isOnBar(_ id: String) -> Bool { barRows.contains { $0.id == id } }
    public var isFull: Bool { barRows.count >= Self.maxItems }

    func adjacentTab(_ step: Int) -> SessionRow? {
        let rows = barRows
        guard !rows.isEmpty, step == 1 || step == -1 else { return nil }
        guard let index = rows.firstIndex(where: { $0.id == shownID }) else { return step == 1 ? rows.first : rows.last }
        return rows[(index + step + rows.count) % rows.count]
    }

    // MARK: Editing (the first edit makes the bar the person's own)

    private func materialize() {
        guard !edited else { return }
        storedIDs = barRows.map(\.id)
        edited = true
    }
    private func setStored(_ ids: [String]) { storedIDs = ids; persist(); reconcile() }
    /// The bar's ids as drawn now: the stored ones that are eligible. The others stay where they are in the stored list
    /// (an offline computer's session, one not read yet): edits move and remove only what is drawn.
    private var visibleIDs: [String] { barRows.map(\.id) }

    public func add(_ id: String) {
        guard !isOnBar(id), eligible.contains(where: { $0.id == id }) else { return }
        materialize()
        guard visibleIDs.count < Self.maxItems else { return }
        setStored(storedIDs.filter { $0 != id } + [id])
    }
    public func remove(_ id: String) {
        materialize()
        setStored(storedIDs.filter { $0 != id })
    }
    public func remove(atOffsets offsets: IndexSet) {
        materialize()
        let visible = visibleIDs
        let gone = Set(offsets.compactMap { visible.indices.contains($0) ? visible[$0] : nil })
        setStored(storedIDs.filter { !gone.contains($0) })
    }
    /// Puts the drawn ids, in this order, into the places the drawn ids hold in the stored list; the others keep theirs.
    private func place(_ order: [String]) {
        let drawn = Set(order)
        var next = storedIDs
        let slots = next.indices.filter { drawn.contains(next[$0]) }
        for (slot, id) in zip(slots, order) { next[slot] = id }
        setStored(next)
    }
    public func canMove(_ id: String, by step: Int) -> Bool {
        guard let i = barRows.firstIndex(where: { $0.id == id }) else { return false }
        return barRows.indices.contains(i + step)
    }
    public func move(_ id: String, by step: Int) {
        guard canMove(id, by: step) else { return }
        materialize()
        var ids = visibleIDs
        guard let i = ids.firstIndex(of: id) else { return }
        ids.swapAt(i, i + step)
        place(ids)
    }
    /// A drag in the editor's list.
    public func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        materialize()
        var ids = visibleIDs
        let moving = source.sorted().compactMap { ids.indices.contains($0) ? ids[$0] : nil }
        let before = source.filter { $0 < destination }.count
        for i in source.sorted(by: >) where ids.indices.contains(i) { ids.remove(at: i) }
        ids.insert(contentsOf: moving, at: max(0, min(ids.count, destination - before)))
        place(ids)
    }

    // MARK: The picker (hundreds of sessions across the person's computers)

    /// The sessions not on the bar, matching the words (title, folder, branch), in sections by computer: the computers
    /// with a running session first, then by name; inside a section running first, then newest first.
    public func pickerSections(query: String) -> [BarPickerSection] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let onBar = Set(barRows.map(\.id))
        let rows = eligible.filter { r in
            guard !onBar.contains(r.id) else { return false }
            guard !q.isEmpty else { return true }
            return (r.title ?? "").lowercased().contains(q) || (r.root ?? "").lowercased().contains(q) || (r.branch ?? "").lowercased().contains(q)
        }
        func running(_ r: SessionRow) -> Bool { r.motion == .running }
        let grouped = Dictionary(grouping: rows, by: \.computer)
        let sections = grouped.map { computer, rs in
            BarPickerSection(computer: computer, rows: rs.sorted { a, b in
                if running(a) != running(b) { return running(a) }
                if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
                return a.id < b.id
            })
        }
        return sections.sorted { a, b in
            let ra = a.rows.contains(where: running), rb = b.rows.contains(where: running)
            if ra != rb { return ra }
            return a.computer.localizedCaseInsensitiveCompare(b.computer) == .orderedAscending
        }
    }

    // MARK: Icons

    /// The person picked an icon (`nil`: none, the default pick returns). It shows at once; a change that didn't go is put
    /// back with a short line, and one that did is confirmed by the session's own `sessionChanged`.
    public func setIcon(_ id: String, to icon: String?) async {
        iconOverride[id] = icon ?? ""
        do {
            try await client.setSessionIcon(session: id, icon: icon)
            if iconOverride[id] != nil { iconConfirmed.insert(id) }
        } catch {
            iconOverride[id] = nil; iconConfirmed.remove(id)
            errorLine = (error as? IconsNotKept)?.errorDescription ?? Self.iconFailed
        }
    }
    public func dismissError(_ line: String) { if errorLine == line { errorLine = nil } }

    // MARK: Conversations, kept followed

    /// The conversation of a session: read once, kept current by the bar's own listener whether or not it is on screen.
    public func conversation(for row: SessionRow, autoSend: String? = nil) -> ConversationModel {
        requested = row.id
        if let m = models[row.id] { return m }
        return makeModel(row, autoSend: autoSend)
    }
    private func makeModel(_ row: SessionRow, autoSend: String? = nil) -> ConversationModel {
        let m = ConversationModel(source: .session(sessions.sessions.first { $0.id == row.id } ?? row), client: client, autoSend: autoSend, hostID: hostID, draftStore: draftStore)
        m.ownerDriven = true
        m.link = link
        models[row.id] = m
        Task { await m.prepare() }
        return m
    }
    public func hasConversation(_ id: String) -> Bool { models[id] != nil }
    /// A conversation already open (kept alive behind the one on screen, so its scroll place and draft stay), without making it the
    /// one asked for.
    public func keptConversation(_ id: String) -> ConversationModel? { models[id] }
    /// The app's link, handed to each conversation kept here (its quiet line while the link comes back).
    @ObservationIgnored public var link: LinkKeeper? { didSet { for m in models.values { m.link = link } } }

    /// The session on screen changed (`nil`: the list).
    public func show(_ id: String?) {
        shownID = id
        sessions.shown = id
        requested = id
        reconcile()
    }

    /// Every bar session has its conversation; one that is neither on the bar nor on screen is let go.
    private func reconcile() {
        pruneDeleted()
        let bar = barRows
        var keep = Set(bar.map(\.id))
        if let s = shownID { keep.insert(s) }
        if let r = requested { keep.insert(r) }
        let dropped = Array(models.keys).filter { !keep.contains($0) }
        for id in dropped { models[id] = nil }
        for row in bar where models[row.id] == nil { _ = makeModel(row) }
        // The client keeps the bar's sessions followed whatever else is opened, and lets go of what was dropped.
        let barIDs = bar.map(\.id)
        if barIDs != lastKept || !dropped.isEmpty {
            lastKept = barIDs
            let c = client
            Task { await c.keepFollowing(barIDs); for id in dropped { await c.stopFollowing(session: id) } }
        }
    }
    /// A session that is gone from the computer's list drops out of the person's own bar (never while the list is not read).
    private func pruneDeleted() {
        guard edited, sessions.loaded, !sessions.loadFailed else { return }
        let known = Set(sessions.sessions.map(\.id))
        let kept = storedIDs.filter { known.contains($0) }
        if kept != storedIDs { storedIDs = kept; persist() }
    }

    // MARK: Live

    /// Follows the engine's events: every one goes to every kept conversation, so a session that is not on screen is
    /// current when it is switched to. Subscribes before it returns.
    public func start() async {
        guard loop == nil else { return }
        let stream = await client.events()
        if !sessions.loaded { await sessions.load() }
        reconcile()
        loop = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            for await event in stream {
                guard let self else { return }
                self.apply(event)
            }
        }
    }
    public func stop() { loop?.cancel(); loop = nil }

    public func apply(_ event: EngineEvent) {
        let reconnecting = sessions.connection != .connected
        sessions.apply(event)
        switch event {
        case .sessionChanged(let row):
            // The person's icon stays until the session says it (or says anything once the computer accepted it).
            if let o = iconOverride[row.id], (row.icon ?? "") == o || iconConfirmed.contains(row.id) { iconOverride[row.id] = nil; iconConfirmed.remove(row.id) }
        case .sessionRemoved(let id):
            draftStore?.setDraft("", host: hostID, session: id)
            draftStore?.setWork(nil, host: hostID, session: id)
            if storedIDs.contains(id) { storedIDs.removeAll { $0 == id }; persist() }
            iconOverride[id] = nil; iconConfirmed.remove(id)
        // A deletion on another device while the link was down has no live event to replay.
        case .connection(.connected) where reconnecting || sessions.loadFailed:
            refreshAfterGap()
        case .eventsMissed: refreshAfterGap()
        default: break
        }
        for m in models.values { m.hears(event) }
        reconcile()
    }

    private func refreshAfterGap() {
        let before = Set(sessions.sessions.filter(\.canDeleteFromCode).map(\.id))
        Task {
            await sessions.load()
            guard !sessions.loadFailed, sessions.connection == .connected else { return }
            for id in before.subtracting(sessions.sessions.map(\.id)) { apply(.sessionRemoved(id: id)) }
            reconcile()
        }
    }

    /// The app came back to the front: dial the computer now. The core follows every session again from the last event
    /// it saw in each, in one pass, and the conversations above hear what was missed.
    public func returnedToFront() async {
        await client.networkChanged()
    }
}
