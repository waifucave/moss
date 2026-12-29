import Foundation
import Observation

/// The phone's own copy of the person's order of one environment's bots. The environment keeps it (`bot.order`); an older one
/// doesn't, and then this is the order.
public protocol PinStore: AnyObject {
    var pinned: [String] { get set }
    var others: [String]? { get set }
    /// Whether the environment still has to be told of this copy; `nil`: it never had it (pins made before it kept any).
    var owed: Bool? { get set }
}
extension PinStore {
    var order: BotOrder {
        get { BotOrder(pinned: pinned, others: others) }
        set { pinned = newValue.pinned; others = newValue.others }
    }
}
public final class MemoryPinStore: PinStore {
    public var pinned: [String]
    public var others: [String]?
    public var owed: Bool?
    public init(_ pinned: [String] = []) { self.pinned = pinned }
}
public final class DefaultsPinStore: PinStore {
    public static let defaultKey = "moss.pinnedBots"
    public static func key(forHost hostID: String) -> String {
        hostID == "default" ? defaultKey : "\(defaultKey).\(hostID)"
    }
    public static func lastBotKey(_ host: String) -> String { "moss.lastBot." + host }
    /// Removes one host's pinned bots from this app's settings.
    public static func clear(hostID: String, defaults: UserDefaults = .standard) {
        for part in ["", orderSuffix, owedSuffix] { defaults.removeObject(forKey: key(forHost: hostID) + part) }
        defaults.removeObject(forKey: lastBotKey(hostID))
        DoorList.clear(host: hostID, defaults)
    }
    /// What an unpair of the last host leaves of this app's own settings: nothing (the pins named those hosts' bots).
    public static func clear(defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: defaultKey)
        DoorList.clear(defaults)
        let prefix = "\(defaultKey)."   // The other hosts' pins, and every order.
        for k in defaults.dictionaryRepresentation().keys where k.hasPrefix(prefix) || k.hasPrefix("moss.lastBot.") {
            defaults.removeObject(forKey: k)
        }
    }
    private let key: String
    private let defaults: UserDefaults
    public init(key: String = "moss.pinnedBots", defaults: UserDefaults = .standard) { self.key = key; self.defaults = defaults }
    public convenience init(hostID: String, defaults: UserDefaults = .standard) {
        self.init(key: Self.key(forHost: hostID), defaults: defaults)
    }
    public var pinned: [String] {
        get { defaults.stringArray(forKey: key) ?? [] }
        set { defaults.set(newValue, forKey: key) }
    }
    private static let orderSuffix = ".order", owedSuffix = ".owed"
    public var others: [String]? {
        get { defaults.stringArray(forKey: key + Self.orderSuffix) }
        set { if let newValue { defaults.set(newValue, forKey: key + Self.orderSuffix) } else { defaults.removeObject(forKey: key + Self.orderSuffix) } }
    }
    public var owed: Bool? {
        get { defaults.object(forKey: key + Self.owedSuffix) as? Bool }
        set { defaults.set(newValue, forKey: key + Self.owedSuffix) }
    }
}

/// One line of the bots list.
public struct BotRow: Identifiable, Hashable, Sendable {
    public var bot: Bot
    public var summary: BotSummary?
    public var statusLine: String?
    public var id: String { bot.id }
    public var unread: Bool { summary?.unread ?? false }
    public var lastAt: Int64 { summary?.last?.at ?? 0 }
}

@MainActor @Observable
public final class BotsListModel {
    public private(set) var rows: [BotRow] = []
    public private(set) var activity: [String: String] = [:]
    public private(set) var loaded = false
    public private(set) var errorText: String?
    public private(set) var connection: ConnectionState = .connected
    public var loadFailed: Bool { errorText != nil }
    public private(set) var order: BotOrder

    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private let store: PinStore
    @ObservationIgnored private var bots: [Bot] = []
    @ObservationIgnored private var summaries: [String: BotSummary] = [:]
    @ObservationIgnored private var lines: [String: String] = [:]   // by main session id
    @ObservationIgnored private var listener: Task<Void, Never>?

    public init(client: EngineClient, store: PinStore) {
        self.client = client; self.store = store; self.order = store.order
    }

    /// The pinned bots, in the person's order: they stand on top.
    public var pinned: [BotRow] { order.arrange(rows).pinned }
    /// The rest: newest conversation first, until the person moves one.
    public var others: [BotRow] { order.arrange(rows).others }
    public var unreadCount: Int { rows.filter(\.unread).count }

    public func load() async {
        connection = await client.connectionState()
        do {
            bots = try await client.bots()
            activity = await client.botMoods()
            summaries = Dictionary(try await client.botSummaries().map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            errorText = nil
            await readOrder()
        } catch {
            errorText = "Can't reach your environment."
        }
        loaded = true
        rebuild()
    }

    public func start() {
        guard listener == nil else { return }
        listener = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            guard let self else { return }
            let stream = await client.events()
            await self.load()
            for await event in stream {
                self.apply(event)
                // A gap can also happen on a live link. Replaying the remaining bots alone misses removals and order changes.
                switch event {
                case .connection(.connected), .eventsMissed: await self.load()
                default: break
                }
            }
        }
    }
    public func stop() { listener?.cancel(); listener = nil }

    public func togglePin(_ id: String) { keep(order.pinning(id, !isPinned(id), among: rows)) }
    public func isPinned(_ id: String) -> Bool { order.pinned.contains(id) }
    public func place(_ id: String, at place: BotOrder.Place) { keep(order.placing(id, at: place, among: rows)) }
    /// One place up or down, for VoiceOver.
    public func step(_ id: String, by: Int) { if let place = order.step(id, by: by, among: rows) { self.place(id, at: place) } }
    public func canStep(_ id: String, by: Int) -> Bool { order.step(id, by: by, among: rows) != nil }

    @ObservationIgnored private var telling = 0
    /// The person's own act: shown and kept here at once, then told to the environment. Not reached, it is owed until it is.
    private func keep(_ next: BotOrder) {
        guard next != order else { return }
        order = next
        store.order = next; store.owed = true
        Task { await tell() }
    }
    private func tell() async {
        telling += 1
        defer { telling -= 1 }
        let said = order
        // No answer (not reached, or an older environment, where the phone's copy is the order): still owed.
        guard let kept = await asked({ try await self.client.setBotOrder(said) }) else { return }
        // Changed again meanwhile: the last word counts, and is on its way.
        guard order == said else { return }
        store.owed = false
        take(kept)
    }
    private func readOrder() async {
        if store.owed == true { return await tell() }
        guard let kept = await asked({ try await self.client.botOrder() }), telling == 0 else { return }
        // Pins from before the environment kept an order go to it once, where it has none of its own.
        if store.owed == nil, kept == BotOrder(), order != kept { return await tell() }
        store.owed = false
        take(kept)
    }
    private func asked(_ call: () async throws -> BotOrder?) async -> BotOrder? {
        do { return try await call() } catch { return nil }
    }
    private func take(_ kept: BotOrder) { order = kept; store.order = kept }

    public func apply(_ event: EngineEvent) {
        switch event {
        case .activity(let item) where item.subject.kind == "bots":
            activity[item.subject.id] = item.state
            return
        case .botChanged(let b):
            if let i = bots.firstIndex(where: { $0.id == b.id }) { bots[i] = b } else { bots.append(b) }
        case .botSummaryChanged(let s): summaries[s.id] = s
        case .botOrderChanged(let kept):
            if telling == 0, store.owed != true { store.owed = false; take(kept) }
            return
        case .botRemoved(let id):
            // Deleted (or archived) on the computer: off the list now, and off the phone's copy. Its place stays with the
            // environment, for when it comes back.
            take(BotOrder(pinned: order.pinned.filter { $0 != id }, others: order.others?.filter { $0 != id }))
            activity[id] = nil
            bots.removeAll { $0.id == id }; summaries[id] = nil
        case .statusLine(let subject, let line): lines[subject] = line
        case .message(let subject, let m):
            if let b = bots.first(where: { $0.mainSession == subject }), m.role != .note, !m.takenBack {
                summaries[b.id] = BotSummary(id: b.id, last: .init(text: m.text, from: m.role == .user ? .user : .bot, at: m.at), unread: m.role != .user)
            }
        case .connection(let c): connection = c
        default: break
        }
        rebuild()
    }

    private func rebuild() {
        rows = bots.map { BotRow(bot: $0, summary: summaries[$0.id], statusLine: lines[$0.mainSession]) }
    }
}
