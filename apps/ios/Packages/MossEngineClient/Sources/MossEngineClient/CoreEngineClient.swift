import Foundation
import MossPhoneKit
import Network
import os

/// A card answer the client refused before signing anything: the card isn't one the core issued on this connection
/// for exactly what the screen drew, or it was resolved since.
public struct CardNotShown: Error, Equatable, Sendable { public init() {} }

/// The real `EngineClient`: the screens' calls over the phone core's link to the paired computer. One instance per app;
/// each app holds its own keys and shares only enrollment grants. It keeps no key and no secret: the
/// core keeps them in the host's store, and signs card answers and the person's messages itself.
public actor CoreEngineClient: EngineClient {
    /// Not Swift's shared threads, which the system can hold: what is sent and heard goes on.
    public nonisolated var unownedExecutor: UnownedSerialExecutor { OwnQueue.link.asUnownedSerialExecutor() }
    /// (An older MOSS gives its messages no id: then nothing of it is offered for them.)
    public nonisolated var keepsReplies: Bool { true }
    private let factory: CoreFactory
    private let app: MossPhoneKit.PhoneApp
    private let clientName: String
    private let now: @Sendable () -> Int64

    private struct HostIndex: Codable, Equatable, Sendable {
        struct Slot: Codable, Equatable, Sendable {
            var id: String
            var prefix: String
            var name: String
            var deviceName: String
            var environmentID: String? = nil
            /// Its engine is a development copy's (`profile.dev` in its features), as it last said.
            var dev: Bool? = nil
        }
        var slots: [Slot]
        var activeId: String?
    }

    private struct PendingPairing {
        let slotId: String
        let prefix: String
        let core: CoreLink
        let link: PairingLink
        /// Paired by the key an entry of this phone has: its store is that entry's, and stays whole when nothing comes of the pairing.
        var kept = false
    }

    private var push: (any PhonePushBridge)?
    private var front = false
    public func enablePush(_ bridge: any PhonePushBridge) {
        push = bridge
        Task { await refreshPush() }
    }

    public func pushPresence(_ active: Bool) async {
        front = active
        if let push, let conn, let id = hostIndex?.activeId { await own { await push.presence(conn, host: id, front: active, off: false) } }
    }

    private func registerCurrent() async {
        guard let push, let conn, let id = hostIndex?.activeId else { return }
        await own { await push.presence(conn, host: id, front: front, off: false) }
        await own { await push.register(conn, host: id) }
    }

    // A changed system token belongs to every pairing. Open inactive slots
    // briefly, without selecting them or replacing the foreground connection.
    public func refreshPush() async {
        guard let push, let index = try? await ensureIndex() else { return }
        await registerCurrent()
        for slot in index.slots where slot.id != hostIndex?.activeId {
            guard hostIndex?.slots.contains(slot) == true, let (other, close) = try? borrowed(slot.prefix) else { continue }
            if let peer = try? record(of: slot, in: other),
               let link = try? await other.connect(computerId: peer.id, clientName: clientName, areas: []) {
                for _ in 0..<50 where link.state() != .up {
                    if Task.isCancelled || hostIndex?.activeId == slot.id { break }
                    await OwnQueue.link.pause(for: .milliseconds(200))
                }
                if link.state() == .up && hostIndex?.slots.contains(slot) == true { await own { await push.register(link, host: slot.id) } }
                link.disconnect()
            }
            await close()
        }
    }

    private var hostIndex: HostIndex?
    private var activePrefix = ""
    private var core: CoreLink?
    private var conn: ConnectionLink?
    private var generation = 0
    /// The connection being opened, and on which core: a second caller waits for it instead of opening another (two links
    /// of one phone take turns replacing each other at the environment).
    private var opening: (core: CoreLink, task: Task<Void, Never>)?
    /// The app is in front of the person (`inFront`).
    private var inView = true
    private var network: NWPathMonitor?
    private let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.waifucave.moss.phone", category: "link")
    private var promptRevision = 0
    private var issuedPrompts: Set<PrivatePrompt> = []
    private func invalidatePrompts() {
        promptRevision += 1
        issuedPrompts.removeAll()
    }
    private var computer: LinkComputer?
    /// The store couldn't be read (the Keychain before the first unlock): not "unpaired", only "not now".
    private var storeLocked = false
    private var shelf: CardShelf
    private var subscribers: [UUID: AsyncStream<EngineEvent>.Continuation] = [:]
    // Terminal bytes belong only to the open terminal, never to the chat's event stream.
    private var terminalReaders: [String: [UUID: AsyncStream<TerminalText>.Continuation]] = [:]
    private var voiceID: String?
    private var up = false
    private var lastUp: Int64?
    private var pairings: [String: PendingPairing] = [:]
    /// The pairings whose environment is being asked, and those of them the person stopped.
    private var asking: [String: PendingPairing] = [:]
    private var stopped: Set<String> = []
    /// Sessions followed live (`session.attach`) and the last event seen in each, re-attached after a reconnect.
    private var attached: [String: UInt64] = [:]
    private var attachOrder: [String] = []
    /// Twice the tab bar's 16: the bar's sessions (pinned, never dropped for another) and the conversations opened beside them.
    private static let attachMax = 32
    private var pinned: Set<String> = []
    /// The oldest event of each session's pages read so far: where "earlier" starts (the screens page by time).
    private var oldestSeq: [String: Int64] = [:]
    /// What the status line and the message roles need: which sessions are bots' and their bots' names.
    private var botOfSession: [String: Bot] = [:]
    private var activity: [String: PhoneActivity] = [:]
    private var activityKind: String { app == .moss ? "bots" : "sessions" }
    private var lastFinished: [String: UInt64] = [:]

    private func receive(_ item: PhoneActivity, live: Bool) {
        guard item.subject.kind == activityKind else { return }
        let id = item.subject.id
        let old = activity[id]
        if let old, old.since > item.since || old == item { return }
        activity[id] = item
        if old?.state != item.state { emit(.activity(item)) }
        // An initial list, a replayed state and streamed fragments are silent.
        if live, item.state == "done", let old, ["thinking", "working", "asking", "listening"].contains(old.state) {
            emit(.answerFinished)
        }
    }
    /// Creates whose answer never came (a timeout after the call went out): matched against the lists before another goes.
    private var unsureBots: [(name: String, model: String?, instructions: String?, before: Set<String>)] = []
    private var unsureStarts: [(request: StartRequest, before: Set<String>, at: Int64)] = []
    /// What each conversation's composer offers, as the engine last said (`session.composerOffers`): a picture or a file
    /// goes only where it is offered, within the limits it names.
    private var offers: [String: ComposerOffers] = [:]

    /// The phone's own browser tabs, when this app serves them to the computer (`browser.phone`).
    private let phoneBrowser: PhoneBrowserBackend?
    private var browserServer: PhoneBrowserServer?
    private let phoneName: String

    public init(factory: CoreFactory, app: MossPhoneKit.PhoneApp, clientName: String? = nil,
                phoneBrowser: PhoneBrowserBackend? = nil, phoneName: String = "iPhone",
                now: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) {
        self.phoneBrowser = phoneBrowser
        self.phoneName = phoneName
        self.factory = factory
        self.app = app
        self.clientName = clientName ?? (app == .moss ? "MOSS on iPhone" : "MOSS Code on iPhone")
        self.now = now
        self.shelf = CardShelf()
    }

    private var linkApp: LinkApp { app == .moss ? .moss : .code }

    // MARK: Core and connection

    private func openCore(prefix: String) throws -> CoreLink {
        do {
            let c = try factory.makeForPrefix(prefix)
            storeLocked = false
            return c
        } catch LinkError.storageNotAvailable(let r) {
            storeLocked = true
            throw LinkError.storageNotAvailable(r)
        }
    }

    /// The core of a store, for a short use beside the link on the screen: the open one where it is the same store (one key is on the network
    /// once), else one opened for this and ended by the second value.
    private func borrowed(_ prefix: String) throws -> (CoreLink, () async -> Void) {
        if let core, activePrefix == prefix { return (core, {}) }
        let opened = try openCore(prefix: prefix)
        return (opened, { await opened.shutdown() })
    }

    /// An entry's own record in its store, which may hold several environments' (`learnEnvironments`).
    private func record(of slot: HostIndex.Slot, in core: CoreLink) throws -> LinkComputer? {
        try core.pairedComputers().last { $0.app == linkApp && (slot.environmentID == nil || $0.id == slot.environmentID) }
    }
    private func isShared(_ prefix: String, in index: HostIndex) -> Bool { index.slots.filter { $0.prefix == prefix }.count > 1 }

    private func saveHostIndex(_ index: HostIndex) throws {
        let data = try JSONEncoder().encode(index)
        try factory.saveIndex(data)
    }

    /// Reads the host index from the Keychain service; upgrades an existing single pairing seamlessly into the first entry.
    private func ensureIndex() async throws -> HostIndex {
        if let cached = hostIndex { return cached }
        let raw: Data?
        do {
            raw = try factory.loadIndex()
            storeLocked = false
        } catch LinkError.storageNotAvailable(let r) {
            storeLocked = true
            throw LinkError.storageNotAvailable(r)
        }
        if let raw, var decoded = try? JSONDecoder().decode(HostIndex.self, from: raw) {
            if decoded.activeId == nil || !decoded.slots.contains(where: { $0.id == decoded.activeId }) {
                decoded.activeId = decoded.slots.first?.id
            }
            decoded = tidied(decoded)
            hostIndex = decoded
            return decoded
        }
        // Upgrade path: a phone paired with one host before multi-host support keeps its legacy unprefixed items.
        let legacyCore = try openCore(prefix: "")
        if let c = try legacyCore.pairedComputers().last(where: { $0.app == linkApp }) {
            let slot = HostIndex.Slot(id: "default", prefix: "", name: factory.visibleName(c.name), deviceName: legacyCore.deviceName, environmentID: c.id)
            let idx = HostIndex(slots: [slot], activeId: slot.id)
            core = legacyCore
            activePrefix = ""
            computer = c
            hostIndex = idx
            try? saveHostIndex(idx)
            return idx
        }
        await legacyCore.shutdown()
        let empty = HostIndex(slots: [], activeId: nil)
        hostIndex = empty
        return empty
    }

    /// Entries from before environments were named by id get theirs, and an environment that was paired twice becomes one
    /// entry: the newest pairing, since it was made because the earlier one no longer served. Nothing is dropped unless every
    /// one of them could be read, and no keys go before the list without them is saved.
    private func tidied(_ index: HostIndex) -> HostIndex {
        let ids = index.slots.compactMap(\.environmentID)
        guard ids.count < index.slots.count || Set(ids).count < ids.count else { return index }
        var idx = index
        var pairedAt: [String: Int64] = [:]
        for i in idx.slots.indices {
            guard let core = try? openCore(prefix: idx.slots[i].prefix) else { continue }
            if let c = try? record(of: idx.slots[i], in: core) {
                idx.slots[i].environmentID = c.id
                pairedAt[idx.slots[i].id] = c.pairedAt
            }
            Task(executorPreference: OwnQueue.link) { await core.shutdown() }
        }
        var dropped: [HostIndex.Slot] = []
        for same in Dictionary(grouping: idx.slots.filter { $0.environmentID != nil }, by: { $0.environmentID! }).values where same.count > 1 {
            guard same.allSatisfy({ pairedAt[$0.id] != nil }), let kept = same.max(by: { pairedAt[$0.id]! < pairedAt[$1.id]! }) else { continue }
            let gone = same.filter { $0.id != kept.id }
            if gone.contains(where: { $0.id == idx.activeId }) { idx.activeId = kept.id }
            dropped += gone
        }
        idx.slots.removeAll { s in dropped.contains { $0.id == s.id } }
        do {
            try saveHostIndex(idx)
            for s in dropped where !idx.slots.contains(where: { $0.prefix == s.prefix }) { try? factory.wipePrefix(s.prefix) }
            return idx
        } catch { return index }
    }

    /// The environment in use is being changed for another. That takes seconds when the one left doesn't answer (its network has to close first), and
    /// the screens go on asking how the link does: whoever would open one then waits here, or it would be to the environment that is left, and the one
    /// that was chosen would never be dialled.
    private var changes = 0
    private var waiting: [CheckedContinuation<Void, Never>] = []
    /// Waits for the change that is being made, and begins another. What calls this actor from a screen gives way at every `await`, also at the return from a
    /// call: so what was looked at before one is looked at again after it, and the wait and the beginning are one step.
    private func takeChange() async {
        while changes > 0 { await withCheckedContinuation { waiting.append($0) } }
        changes += 1
    }
    private func endChange() {
        changes -= 1
        guard changes == 0 else { return }
        let all = waiting
        waiting = []
        for w in all { w.resume() }
    }
    private func changed() async {
        while changes > 0 { await withCheckedContinuation { waiting.append($0) } }
    }

    /// The core of the one in use. The caller looks whether it still is (`core`) before it goes on with it.
    private func ensureActiveCore() async throws -> (HostIndex.Slot, CoreLink)? {
        _ = try await ensureIndex()
        while changes > 0 { await changed() }
        guard let idx = hostIndex, let activeId = idx.activeId, let slot = idx.slots.first(where: { $0.id == activeId }) else { return nil }
        if let core, activePrefix == slot.prefix { return (slot, core) }
        changes += 1
        defer { endChange() }
        if core != nil { await disconnectActiveCore() }
        let opened = try openCore(prefix: slot.prefix)
        core = opened
        activePrefix = slot.prefix
        return (slot, opened)
    }

    /// `keeping`: a core that goes on after this, with no link open.
    private func disconnectActiveCore(keeping: CoreLink? = nil) async {
        voiceID = nil
        finishTerminals()
        invalidatePrompts()
        conn?.disconnect()
        conn = nil
        browserServer = nil
        generation += 1
        up = false
        lastUp = nil
        // Let go of before it closes: a link still being opened on it finds that it isn't the one in use.
        let existing = core
        core = nil
        computer = nil
        if let existing, existing !== keeping { await existing.shutdown() }
    }

    private func clearActiveState() {
        shelf.clear()
        attached = [:]
        attachOrder = []
        pinned = []
        oldestSeq = [:]
        botOfSession = [:]
        activity = [:]; lastFinished = [:]
        unsureBots = []
        unsureStarts = []
        offers = [:]
        thinkingSaid = [:]
        thinkingOrder = []
        trackers = [:]
        given = [:]
        questionStates = [:]
        questionOrder = []
        questionTexts = [:]
        questionTextOrder = []
        lookedFor = []
    }

    /// Connects to the active paired host, if there is one and no link is kept yet. Safe to call often.
    public func start() async {
        await changed()
        guard conn == nil else { return }
        do {
            guard let (slot, activeCore) = try await ensureActiveCore() else { return }
            // Another one was chosen meanwhile.
            guard core === activeCore else { return await start() }
            guard let c = try record(of: slot, in: activeCore) else { return cantOpen(.gone, "nothing of its pairing is here") }
            computer = c
            await connect(activeCore, c)
        } catch { cantOpen(error) }
    }

    /// Why the entry in use can't be opened, and the line the log has of it (said once, never with a key or an address).
    private var trouble: EntryTrouble?
    private var troubleSaid: String?
    private func cantOpen(_ why: EntryTrouble, _ line: String) {
        trouble = why
        guard line != troubleSaid else { return }
        troubleSaid = line
        log.notice("link: the entry in use can't be opened: \(line, privacy: .public)")
    }
    private func cantOpen(_ error: Error) {
        switch Self.trouble(of: error) {
        case .locked: cantOpen(.locked, "the phone hasn't been unlocked since it was started")
        case .gone: cantOpen(.gone, "its keys can't be read")
        case .network: cantOpen(.network, "the phone gave the app no network to dial on")
        // Nothing is known of the entry by that: it only doesn't answer.
        case nil:
            trouble = nil
            log.notice("link: the entry in use didn't open")
        }
    }
    /// What an error says of an entry. `.gone` alone is an entry that is no use any more, which may be paired anew; a locked phone, no network or anything
    /// else says nothing against it.
    private static func trouble(of error: Error) -> EntryTrouble? {
        switch error {
        case LinkError.storageNotAvailable: return .locked
        case LinkError.storage, LinkError.invalid: return .gone
        case LinkError.offline: return .network
        default: return nil
        }
    }

    private func connect(_ core: CoreLink, _ c: LinkComputer) async {
        guard conn == nil, self.core === core else { return }
        if let opening, opening.core === core { await own { await opening.task.value }; return }
        // The task sets the connection itself, so whoever waited for it finds it there.
        let task = Task { await open(core, c) }
        opening = (core, task)
        await own { await task.value }
        if let now = opening, now.core === core { opening = nil }
    }

    private func open(_ core: CoreLink, _ c: LinkComputer) async {
        do {
            let link = try await core.connect(computerId: c.id, clientName: clientName, areas: ["approvals", "bots", "sessions", "agents", "devices", "computers", "screen"])
            // Another environment was chosen while this one's was opened.
            guard self.core === core, conn == nil else { link.disconnect(); return }
            link.inFront(inView)
            trouble = nil; troubleSaid = nil
            followNetwork()
            generation += 1
            conn = link
            let gen = generation
            Task(executorPreference: OwnQueue.link) { [weak self] in
                while let e = await link.nextEvent() {
                    guard let self else { return }
                    await self.handle(e, gen: gen)
                }
            }
            // The computer's tabs on this phone: its requests served by the web views, each tab's one after another.
            if let backend = phoneBrowser {
                let server = PhoneBrowserServer(backend: backend, computer: phoneName) { try link.sendPhoneMessage($0) }
                browserServer = server
                await server.inFront(inView)
                Task(executorPreference: OwnQueue.browser) {
                    await server.start()
                    while let item = await link.nextPhoneItem() {
                        switch item {
                        case .request(let r): await server.take(r)
                        // The computer's stream is over (or a newer one replaced it): the tabs its bot opened go.
                        case .streamEnded: await server.streamEnded()
                        }
                    }
                    await server.streamEnded()
                    await server.stop()
                }
            }
        } catch { if self.core === core { cantOpen(error) } }
    }

    /// The phone moved to another network, or got one back: dialled now instead of at the next try.
    private func followNetwork() {
        guard network == nil else { return }
        let monitor = NWPathMonitor()
        network = monitor
        let changes = AsyncStream<String> { stream in
            monitor.pathUpdateHandler = { path in
                stream.yield(path.status == .satisfied ? path.availableInterfaces.map(\.name).joined(separator: " ") : "")
            }
            stream.onTermination = { _ in monitor.cancel() }
        }
        monitor.start(queue: DispatchQueue(label: "moss.phone.link.network"))
        Task(executorPreference: OwnQueue.link) { [weak self] in
            var last: String?
            for await now in changes {
                // The first is the network as it is; losing it is nothing to dial on.
                if let was = last, was != now, !now.isEmpty { await self?.networkChanged() }
                last = now
                if self == nil { return }
            }
        }
    }

    /// The link's plain lines into the phone's own log, where they are found the next time it doesn't connect.
    private func keepLog() {
        for line in conn?.takeLog() ?? [] { log.notice("\(line, privacy: .public)") }
    }

    private func link() async throws -> ConnectionLink {
        if conn == nil { await start() }
        guard let conn else { throw LinkError.offline("not paired with an environment") }
        return conn
    }

    /// The OS reported a network change or a wake: dial again now.
    public func networkChanged() async {
        if let conn { conn.networkChanged() } else { await start() }
    }

    public func linkReach() async -> LinkReach {
        // Another environment is being opened: nothing is known of it yet.
        if changes > 0 { return .trying }
        if conn == nil { await start() }
        if conn == nil, changes > 0 { return .trying }
        keepLog()
        // Not even opened (the Keychain is locked, or its pairing is gone): nothing is being tried.
        let reach = conn?.reach() ?? trouble.map { .cantOpen($0) } ?? .cantReach
        return await mending(reach)
    }

    // MARK: An entry taken over again from the phone's other app

    private var takingOver: String?
    /// When a pairing was last asked for anew, by environment.
    private var takenAt: [String: ContinuousClock.Instant] = [:]
    /// When one was last taken over, by environment.
    private var tookAt: [String: ContinuousClock.Instant] = [:]

    /// An entry that is no use, where the other app on this phone left an introduction: the pairing is taken over again by itself. Until that is done an entry
    /// that can't be used anyway is "being tried"; one that only doesn't answer is what it is.
    private func mending(_ reach: LinkReach) async -> LinkReach {
        guard let slot = hostIndex?.slots.first(where: { $0.id == hostIndex?.activeId }), let id = slot.environmentID else { return reach }
        let useless: Bool
        switch reach {
        case .cantOpen(.gone), .notPaired: useless = true
        // MOSS's own entry is never made again for silence: the person's way in hangs on it.
        case .cantReach where app == .code: useless = false
        default: return reach
        }
        if takingOver == id { return useless ? .trying : reach }
        guard inView, mayTakeOver(id) else { return reach }
        Task(executorPreference: OwnQueue.link) { _ = await self.takeOver(slot) }
        return useless ? .trying : reach
    }

    private func mayTakeOver(_ id: String, atOnce: Bool = false) -> Bool {
        guard takingOver == nil, !importing, pairings.isEmpty, asking.isEmpty else { return false }
        if !atOnce, let at = takenAt[id], ContinuousClock.now - at < factory.againAfter { return false }
        return (try? factory.invitations())?.contains(id) == true || unlisted(id) != nil
    }

    /// The stores a pairing taken over is made in: the one that isn't an entry's.
    private func storesFor(_ id: String) -> [String] { ["host:shared-\(id):", "host:again-\(id):"] }
    /// A pairing that was made, whose app ended before its list said so.
    private func unlisted(_ id: String) -> String? {
        storesFor(id).first { prefix in hostIndex?.slots.contains { $0.prefix == prefix } != true && factory.holdsPairing(prefix) }
    }

    /// The environment says this key is out. Where that is because the pairing was just taken over again, the entry has its new one.
    private func wasReplaced(_ slot: HostIndex.Slot) async -> Bool {
        while let id = slot.environmentID, takingOver == id { await OwnQueue.link.pause(for: .milliseconds(100)) }
        if let now = hostIndex?.slots.first(where: { $0.id == slot.id }), now.prefix != slot.prefix { return true }
        // Out again so soon after it came in anew: something else is at it, and the two would go on in turns.
        if let id = slot.environmentID, let at = tookAt[id], ContinuousClock.now - at < factory.againAfter { return false }
        return await takeOver(slot, atOnce: true)
    }

    /// Pairs anew by the other app's introduction, in a store of its own, and puts that in the entry's place. Until the list says so the entry is as it was:
    /// whatever fails before leaves it. Whether it was done.
    private func takeOver(_ slot: HostIndex.Slot, atOnce: Bool = false) async -> Bool {
        guard let id = slot.environmentID, mayTakeOver(id, atOnce: atOnce) else { return false }
        takingOver = id
        takenAt[id] = .now
        defer { takingOver = nil }
        let made = unlisted(id)
        guard let prefix = made ?? storesFor(id).first(where: { p in hostIndex?.slots.contains { $0.prefix == p } != true }) else { return false }
        // What a try that came to nothing left: a key the environment may know already.
        if made == nil { try? factory.wipePrefix(prefix) }
        guard let opened = try? openCore(prefix: prefix) else { return false }
        do {
            let c: LinkComputer
            if let held = try opened.pairedComputers().first(where: { $0.id == id && $0.app == linkApp }) { c = held }
            else { c = try await opened.joinPhonePairing(id, app: linkApp) }
            guard c.id == id, c.app == linkApp else { throw PairingError.unreachable }
            await takeChange()
            defer { endChange() }
            guard var idx = hostIndex, let now = idx.slots.first(where: { $0.id == slot.id }), now.prefix == slot.prefix else { throw PairingError.unreachable }
            // The environments that stood in the same store came by the key that is out now: they come by this one.
            for i in idx.slots.indices where idx.slots[i].prefix == slot.prefix { idx.slots[i].prefix = prefix; idx.slots[i].deviceName = opened.deviceName }
            try saveHostIndex(idx)
            hostIndex = idx
            tookAt[id] = .now
            log.notice("link: the pairing was taken over again from the other app")
            if idx.slots.first(where: { $0.id == idx.activeId })?.prefix == prefix {
                await disconnectActiveCore()
                let active = idx.slots.first { $0.id == idx.activeId }
                core = opened
                activePrefix = prefix
                if let active, let mine = try? record(of: active, in: opened) { computer = mine; await connect(opened, mine) }
            } else { await opened.shutdown() }
            try? factory.wipePrefix(slot.prefix)
            emit(.hostsChanged)
            return true
        } catch {
            let nothing = (try? opened.pairedComputers().isEmpty) == true
            await opened.shutdown()
            if nothing { try? factory.wipePrefix(prefix) }
            log.notice("link: the pairing couldn't be taken over again from the other app")
            return false
        }
    }

    // MARK: Another environment that answers

    private var looking = false
    private var lookedAt: ContinuousClock.Instant?

    /// The environment in use doesn't answer, or can't be used, and another one of the phone's does: the app goes to that one. Nothing happens while the one
    /// in use is still being tried, as after a choice by hand.
    public func goToOneThatAnswers() async -> PairedComputer? {
        guard !looking, changes == 0, pairings.isEmpty, asking.isEmpty, let idx = hostIndex, idx.slots.count > 1, let from = idx.activeId else { return nil }
        if let lookedAt, ContinuousClock.now - lookedAt < factory.lookAfter { return nil }
        guard await inUseIsSilent() else { return nil }
        looking = true
        defer { looking = false; lookedAt = .now }
        for slot in idx.slots where slot.id != from {
            guard await answers(slot) else { continue }
            // Another one was chosen meanwhile, or this one is being tried again.
            guard hostIndex?.activeId == from, changes == 0, await inUseIsSilent() else { return nil }
            return try? await selectHost(id: slot.id)
        }
        return nil
    }

    private func inUseIsSilent() async -> Bool {
        switch await linkReach() {
        case .up, .trying: return false
        case .cantReach, .notPaired, .cantOpen: return true
        }
    }

    /// A link of its own to an entry that isn't in use; nil: nothing of its pairing is here.
    private func linked(_ slot: HostIndex.Slot) async throws -> (any ConnectionLink, () async -> Void)? {
        let (other, close) = try borrowed(slot.prefix)
        do {
            guard let c = try record(of: slot, in: other) else { await close(); return nil }
            return (try await other.connect(computerId: c.id, clientName: clientName, areas: []), close)
        } catch { await close(); throw error }
    }

    /// Whether an environment that isn't in use answers now.
    private func answers(_ slot: HostIndex.Slot) async -> Bool {
        let held: (link: any ConnectionLink, close: () async -> Void)?
        do { held = try await linked(slot) } catch {
            // (A locked phone, or one with no network to dial on: it doesn't answer, and its entry stays.)
            return Self.trouble(of: error) == .gone ? await takeOver(slot) : false
        }
        guard let (link, close) = held else { return await takeOver(slot) }
        let up = await comesUp(link, within: factory.answerWait)
        link.disconnect()
        await close()
        return up == true
    }

    public func tryAgain() async {
        if let conn { conn.tryAgain() } else { await start() }
    }

    private var lastZoneCheck: Date?
    public func userInput() async {
        guard inView, let link = conn, link.state() == .up, link.features().contains("settings.list") else { return }
        let at = Date()
        if let lastZoneCheck, (0..<5).contains(at.timeIntervalSince(lastZoneCheck)) { return }
        lastZoneCheck = at
        let zone = TimeZone.autoupdatingCurrent.identifier
        guard let own = try? await ownList(link), inView, conn === link,
              let entry = own.entries.first(where: { $0.id == "ui.deviceTimeZone" }),
              entry.value != .text(zone) else { return }
        _ = try? await link.settingsSet(computer: own.computer, id: entry.id, value: .text(zone), confirmed: false)
    }

    public func inFront(_ front: Bool) async {
        inView = front
        conn?.inFront(front)
        await browserServer?.inFront(front)
        keepLog()
    }

    // MARK: Events

    private func emit(_ e: EngineEvent) { for c in subscribers.values { c.yield(e) } }

    private func handle(_ e: LinkEvent, gen: Int) async {
        guard gen == generation else { return }
        switch e {
        case .up, .down, .unpaired, .revoked: keepLog()
        default: break
        }
        switch e {
        case .up:
            up = true
            lastUp = now()
            noteWhichMoss()
            emit(.connection(.connected))
            Task { await registerCurrent(); await learnEnvironments() }
            await afterReconnect()
        case .connecting, .down, .unpaired:
            voiceID = nil
            finishTerminals()
            invalidatePrompts()
            if up { up = false; emit(.connection(.unreachable(since: lastUp))) }
        case .revoked:
            voiceID = nil
            finishTerminals()
            invalidatePrompts()
            // The computer revoked this phone: nothing is dialled again. What that host's pairing kept goes; switch to another host or pair again.
            up = false
            emit(.connection(.unreachable(since: lastUp)))
            // It asked to leave: it is out of them all. Else it is out here, and goes on with another of the person's environments.
            if let active = hostIndex?.slots.first(where: { $0.id == hostIndex?.activeId }) {
                if leaves { await leaveAll(in: active.prefix) }
                // Out as the key that another one replaced, where this app ended before its list said so; a phone that was removed is refused.
                else if !(await wasReplaced(active)) { _ = await removeHost(id: active.id) }
            } else {
                await forgetEverything()
                emit(.hostChanged(nil))
            }
        case .pendingCards(let list):
            let (cards, gone) = shelf.replacePending(list)
            for id in gone { emit(.cardResolved(id: id)) }
            for c in cards { emit(.cardRequested(c)) }
        case .cardRequested(let s):
            emit(.cardRequested(shelf.issue(s)))
        case .cardResolved(let id, _):
            shelf.resolve(id)
            emit(.cardResolved(id: id))
        case .activity(let item): receive(item, live: true)
        case .botChanged(let b):
            botOfSession[b.mainSession] = b
            emit(.botChanged(b))
        case .botOrderChanged(let o): emit(.botOrderChanged(o))
        case .botScreenChanged(let bot): emit(.botScreenChanged(bot: bot))
        case .screenWorkChanged(let worker, let computer, let now): emit(.screenWorkChanged(worker, computer: computer, now))
        case .botSummaryChanged(let s):
            emit(.botSummaryChanged(s))
        case .sessionChanged(let r):
            emit(.sessionChanged(r))
        case .sessionItem(let session, let seq, let item):
            sessionItem(item, seq: seq, session: session)
        case .botRemoved(let id):
            if app == .moss { activity[id] = nil }
            // Its sessions are no longer followed: a reconnect doesn't attach them again.
            for (s, b) in botOfSession where b.id == id { botOfSession[s] = nil; unfollow(s) }
            emit(.botRemoved(id: id))
        case .sessionRemoved(let id):
            if app == .code { activity[id] = nil }
            lastFinished[id] = nil
            botOfSession[id] = nil
            unfollow(id)
            retrying.remove(id); signs[id] = nil
            emit(.sessionRemoved(id: id))
        case .noticeChanged(let notices, let gone):
            emit(.noticesChanged(notices, gone: gone))
        case .secretPromptsChanged:
            invalidatePrompts()
            if app == .moss { emit(.secretPromptsChanged) }
        case .settingsChanged(let computer, let ids):
            emit(.settingsChanged(computer: computer, ids: ids))
        case .lagged:
            // Events went past before they were read (the core's queue overflowed): what was missed is read again. An open
            // conversation reads its page again (a gap between the last record it heard and the next is filled), the lists
            // and the followed conversations as after a connect, and the cards from the engine's list.
            emit(.eventsMissed)
            await afterReconnect()
            await cardsAgain()
        case .notification(let method, let json):
            if app == .code, method == "core.event", !terminalReaders.isEmpty, receiveTerminal(json) { return }
            // The core forwards untyped session events as ConnEvent::Notification.
            if app == .code, method == "core.event", let pair = SessionConnection.live(json) {
                emit(.sessionLink(pair))
            }
            // The devices changed: one paired anywhere is an environment here too, and one removed anywhere isn't any more.
            if Self.tellsOfDevices(method, json) { Task { await learnEnvironments() } }
            if app == .moss, method == "core.event", let bot = Self.recordTold(json) { emit(.botRecordChanged(bot: bot)) }
        case .tamperedCard, .messageDropped, .closed:
            break
        }
    }

    private static func recordTold(_ json: String) -> String? {
        struct Told: Decodable { struct Bot: Decodable { let id: String }; let type: String?; let bot: Bot? }
        guard json.contains("bot_record_changed"), let told = try? JSONDecoder().decode(Told.self, from: Data(json.utf8)), told.type == "bot_record_changed" else { return nil }
        return told.bot?.id
    }

    private static func tellsOfDevices(_ method: String, _ json: String) -> Bool {
        struct Event: Decodable { let type: String? }
        let names: Set<String> = ["device_changed", "device_removed"]
        return names.contains(method) || method == "core.event" && names.contains((try? JSONDecoder().decode(Event.self, from: Data(json.utf8)))?.type ?? "")
    }

    private func sessionItem(_ item: LinkItem, seq: UInt64, session: String) {
        // A record the computer shows as set aside (`EarlierShown`) has no place in the log: a follow goes on from the log's own.
        if attached[session] != nil, !EarlierShown.isShown(seq) { attached[session] = max(attached[session] ?? 0, seq) }
        let bot = botOfSession[session]
        if bot == nil { retried(item, session) }
        switch item {
        case .toolActivity(let callId, let icon, let row):
            if bot == nil, icon != nil, app != .code || row == nil, !EarlierShown.isShown(seq), let sign = signs[session, default: QuietSigns()].worked(id: "\(session)#\(seq)") { emit(.message(subject: session, sign)) }
            emit(.toolActivity(subject: session, callId: callId, icon: icon))
            if app == .code, bot == nil, let row { emit(.message(subject: session, row)) }
        case .drew(let m):
            emit(.toolActivity(subject: session, callId: m.page?.call ?? "", icon: nil))
            if bot == nil { emit(.message(subject: session, m)) }
        case .message(let m) where bot != nil && m.quiet != nil: break
        case .message(let m) where m.role == .thinking:
            // A bot's conversation has no reasoning rows; a coding session's live ones are told only when they change.
            guard bot == nil, let t = m.thinking, thinkingChanged(m.id, t) else { return }
            emit(.message(subject: session, m))
        case .message(let m):
            if m.proposal != nil && (bot != nil || app != .code) { return }
            var out = role(m, botSession: bot != nil)
            if let q = out.question { noteQuestionTexts(q) }
            out = answered(out)
            out = withMark(out, seq: seq, session: session)
            if bot == nil { signs[session]?.drawn(m) }
            emit(.message(subject: session, out))
            if m.role == .question { emit(.questionChanged(subject: session)) }
        case .turnStarted(let seqs, let began, let tellsSent):
            if bot == nil { signs[session, default: QuietSigns()].began(); emit(.message(subject: session, .quiet(.began, id: "\(session)#\(seq)", at: began ?? 0))) }
            emit(.statusLine(subject: session, line: bot.map { "\($0.name) is thinking" } ?? "Working"))
            if app == .code, bot == nil, let began, began > 0 { emit(.turnClock(subject: session, at: began)) }
            emitDelivered(session) { $0.turnStarted(seqs, at: seq, tellsSent: tellsSent) }
        case .turnStep(let text, let told):
            emit(.turnStep(subject: session, text: text, told: told))
        case .replyBubble(let text, let first, let answers):
            emit(.replyBubble(subject: session, text: text, first: first, answers: answers))
        case .turnEnded, .turnFailed:
            emit(.statusLine(subject: session, line: nil))
            if case .turnFailed(let note) = item, bot == nil, app == .code {
                emit(.message(subject: session, note))
            }
            // Older hosts have no activity feed. Only use the numbered end event
            // for those conversations, never an empty status line on reconnect.
            if (bot != nil) == (app == .moss), activity[bot?.id ?? session] == nil,
               !EarlierShown.isShown(seq), seq > (lastFinished[session] ?? 0) {
                lastFinished[session] = seq
                emit(.answerFinished)
            }
        case .turnAborted(let note):
            emit(.statusLine(subject: session, line: nil))
            emit(.message(subject: session, note))
        case .delivery(let seqs, let change, let why):
            emitDelivered(session) { $0.delivery(seqs, change, why: why, at: seq) }
        case .corrected(let of, let text):
            emit(.corrected(subject: session, id: "\(session)#\(of)", text: text))
        case .reacted(let of, let mine, let piece, let emoji):
            emit(.reacted(subject: session, id: "\(session)#\(of)", mine: mine, piece: piece, emoji: emoji))
        case .questionResolved(let callId, let state, let answers):
            noteQuestion(callId, state)
            if let answers { given[callId] = answers }
            emit(.questionResolved(subject: session, callId: callId, state: state, given: bot == nil ? answers ?? [] : nil))
            emit(.questionChanged(subject: session))
        case .retrying(let retry):
            guard bot == nil else { return }
            retrying.insert(session)
            emit(.retrying(subject: session, retry))
        case .answering, .other: break
        }
    }

    /// The coding sessions whose provider was last heard to be asked again, until anything of an answer comes.
    private var retrying: Set<String> = []
    private func retried(_ item: LinkItem, _ session: String) {
        guard retrying.contains(session) else { return }
        switch item {
        case .answering, .drew, .turnStarted, .turnEnded, .turnFailed, .turnAborted: break
        case .toolActivity(_, let icon, _): if icon == nil { return }
        case .message(let m):
            var made = false
            if case .compacted = m.quiet { made = true }
            guard made || m.role == .agent || m.role == .thinking else { return }
        default: return
        }
        retrying.remove(session)
        emit(.retrying(subject: session, nil))
    }
    /// What each followed coding session's quiet lines go by and the phone draws nothing of.
    private var signs: [String: QuietSigns] = [:]

    /// What each open reasoning row last said (its title and whether it is hidden), by its id: a live block streams many
    /// events with the same title, and only a change is told. Forgotten when the block closes; bounded.
    private var thinkingSaid: [String: String] = [:]
    private var thinkingOrder: [String] = []
    private func thinkingChanged(_ id: String, _ t: ThinkingBlock) -> Bool {
        guard t.live else {
            thinkingSaid[id] = nil
            thinkingOrder.removeAll { $0 == id }
            return true
        }
        let said = "\(t.hidden)\u{0}\(t.title ?? "")"
        if thinkingSaid[id] == said { return false }
        if thinkingSaid.updateValue(said, forKey: id) == nil { thinkingOrder.append(id) }
        if thinkingOrder.count > 64 { thinkingSaid[thinkingOrder.removeFirst()] = nil }
        return true
    }

    /// The marks of each followed conversation's own messages (`DeliveryTracker`).
    private var trackers: [String: DeliveryTracker] = [:]

    /// A person's own message with its mark now: noted as it arrived (queued or not), and read back from the tracker (a
    /// change read before it may already have settled it).
    private func withMark(_ m: ChatMessage, seq: UInt64, session: String) -> ChatMessage {
        // A bot's own message is noted too: it can take it back.
        if m.role == .bot { _ = trackers[session, default: DeliveryTracker()].message(seq: seq, queued: false) }
        guard m.role == .user else { return m }
        var out = m
        out.delivery = trackers[session, default: DeliveryTracker()].message(seq: seq, queued: m.delivery == .queued)
        return out
    }

    /// Applies a delivery event to the session's marks and tells the screens each message whose mark changed.
    private func emitDelivered(_ session: String, _ apply: (inout DeliveryTracker) -> [MarkChange]) {
        var t = trackers[session] ?? DeliveryTracker()
        let changes = apply(&t)
        trackers[session] = t
        for c in changes { emit(.delivered(subject: session, id: "\(session)#\(c.seq)", mark: c.mark)) }
    }

    /// A page's messages, each question with how it ended (from this page, or a newer one or a live event read before).
    private func messages(of p: LinkPage, botSession: Bool) -> [ChatMessage] {
        for i in p.items { noteQuestions(i.item) }
        // The page's delivery events first, oldest first, so each message shows its mark as of the page's end (a change a
        // newer page already read waits in the tracker for its message).
        var marks = trackers[p.session] ?? DeliveryTracker()
        for i in p.items {
            switch i.item {
            case .message(let m) where m.role == .user || botSession && m.role == .agent: marks.message(seq: i.seq, queued: m.delivery == .queued)
            case .turnStarted(let seqs, _, let tellsSent): _ = marks.turnStarted(seqs, at: i.seq, tellsSent: tellsSent)
            case .delivery(let seqs, let change, let why): _ = marks.delivery(seqs, change, why: why, at: i.seq)
            default: break
            }
        }
        trackers[p.session] = marks
        var signs = QuietSigns()
        return p.items.compactMap { item -> ChatMessage? in
            let note: ChatMessage
            let place = "\(p.session)#\(item.seq)"
            switch item.item {
            case .turnStarted(_, let began, _):
                signs.began()
                return botSession ? nil : .quiet(.began, id: place, at: began ?? 0)
            case .toolActivity(_, _, let row?) where !botSession && app == .code: note = row
            case .toolActivity(_, let icon, _): return botSession || icon == nil ? nil : signs.worked(id: place)
            case .turnFailed(let m) where !botSession && app == .code: note = m
            case .message(let m) where botSession && m.quiet != nil: return nil
            case .message(let m), .turnAborted(let m): note = m
            case .drew(let m) where !botSession: note = m
            default: return nil
            }
            // A bot's conversation has no reasoning rows.
            if note.role == .thinking && botSession || (note.proposal != nil && (botSession || app != .code)) { return nil }
            signs.drawn(note)
            var out = role(note, botSession: botSession)
            // Taken back: its place alone (what the page says of it, or a change read before).
            if out.takenBack { return botSession ? out : nil }
            if out.role == .user { out.delivery = marks.mark(item.seq) }
            if out.delivery == .takenBack { return nil }
            if let q = out.question, let state = questionStates[q.callId] {
                out.question?.state = state
                // A coding session's answer is told nowhere else: it stands with its question.
                if !botSession { out.question?.given = given[q.callId] ?? [] }
            }
            return out
        }
    }
    /// How each question read so far ended, by call id (the newest pages are read first, so an earlier page's question
    /// still shows how it ended). Bounded: the oldest are forgotten first.
    private var questionStates: [String: AskedQuestion.State] = [:]
    private var questionOrder: [String] = []
    /// What the person gave for each question, by call id: kept with `questionStates`.
    private var given: [String: [QuestionAnswer]] = [:]
    private func noteQuestion(_ id: String, _ state: AskedQuestion.State) {
        if questionStates.updateValue(state, forKey: id) == nil { questionOrder.append(id) }
        if questionOrder.count > 2000 { let old = questionOrder.removeFirst(); questionStates[old] = nil; given[old] = nil }
    }

    /// The core types an assistant's words as the agent's: in a bot's conversation they are the bot's.
    private func role(_ m: ChatMessage, botSession: Bool) -> ChatMessage {
        guard botSession, m.role == .agent else { return m }
        var b = m; b.role = .bot; return b
    }

    /// After every connect nothing is carried across the gap (some events may have been missed, and the typed bot and
    /// session events carry no order): the bots, their summaries and the sessions are listed again, and each followed
    /// conversation is followed again from the last event seen (the core replays what was missed).
    /// The core lists the cards again itself (`PendingCards`).
    private func afterReconnect() async {
        guard let c = conn else { return }
        // A page read again may not hold a row still streaming: its next event is told whatever it says.
        thinkingSaid = [:]; thinkingOrder = []
        if let bots = try? await c.bots() { for b in bots { botOfSession[b.mainSession] = b; emit(.botChanged(b)) } }
        if let sums = try? await c.botSummaries() { for s in sums { emit(.botSummaryChanged(s)) } }
        let snapshot = try? await c.activities(kind: activityKind)
        guard conn === c else { return }
        for item in snapshot ?? [] { receive(item, live: false) }
        let rows = (try? await c.sessions()) ?? []
        for r in rows { emit(.sessionChanged(r)) }
        for s in attachOrder {
            // Followed again from the last event seen: the core replays what was missed as live events, in order, each with
            // its own id (nothing is read again as a page, so nothing shows twice and nothing past the newest page is lost).
            let since = attached[s]
            guard let last = try? await c.attach(session: s, since: since) else { continue }
            attached[s] = max(EarlierShown.isShown(last) ? 0 : last, since ?? 0)
            let bot = botOfSession[s]
            if since == nil {
                // Never read before: the newest page.
                guard let p = try? await (bot != nil ? c.conversation(bot: bot!.id, beforeSeq: nil, limit: 60) : c.history(session: s, beforeSeq: nil, limit: 60)) else { continue }
                for m in messages(of: p, botSession: bot != nil) { emit(.message(subject: s, m)) }
            }
            let running = rows.first { $0.id == s }.map { $0.motion == .running } ?? false
            emit(.statusLine(subject: s, line: running ? (bot.map { "\($0.name) is thinking" } ?? "Working") : nil))
        }
    }

    /// A typed call whose door the linked engine may not offer: its refusal reads as `NotAvailableYet`.
    private func notOfferedMapped<T>(_ method: String, _ body: () async throws -> T) async throws -> T {
        do { return try await body() } catch let e as LinkError where e.isNotOffered { throw NotAvailableYet(method) }
    }

    /// Forgets a session it followed (deleted): nothing re-attaches it after a reconnect.
    private func unfollow(_ session: String) {
        attached[session] = nil
        attachOrder.removeAll { $0 == session }
        oldestSeq[session] = nil
    }

    private func follow(_ c: ConnectionLink, _ session: String) async {
        if attached[session] != nil {
            // Used again: to the back of the line, so the most recently used stay followed.
            attachOrder.removeAll { $0 == session }
            attachOrder.append(session)
            return
        }
        guard let last = try? await c.attach(session: session, since: nil) else { return }
        attached[session] = EarlierShown.isShown(last) ? 0 : last
        attachOrder.append(session)
        // Room is made from the oldest that is not pinned by the bar (never the one just followed).
        while attachOrder.count > Self.attachMax, let old = attachOrder.first(where: { !pinned.contains($0) && $0 != session }) {
            attachOrder.removeAll { $0 == old }
            attached[old] = nil
            try? await c.detach(session: old)
        }
    }

    /// The tab bar's sessions: followed whatever else is opened.
    public func keepFollowing(_ sessions: [String]) async { pinned = Set(sessions) }
    /// A conversation the bar let go of: no longer followed (never one the bar keeps).
    public func stopFollowing(session: String) async {
        guard attached[session] != nil, !pinned.contains(session), let c = conn else { return }
        unfollow(session)
        try? await c.detach(session: session)
    }

    public func events() async -> AsyncStream<EngineEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<EngineEvent>.makeStream()
        continuation.onTermination = { [weak self] _ in Task(executorPreference: OwnQueue.link) { await self?.drop(id) } }
        subscribers[id] = continuation
        if conn != nil, !up { continuation.yield(.connection(.unreachable(since: lastUp))) }
        if storeLocked { continuation.yield(.connection(.unreachable(since: nil))) }
        return stream
    }
    private func drop(_ id: UUID) { subscribers[id] = nil }

    private func receiveTerminal(_ json: String) -> Bool {
        struct Header: Decodable { let type, terminalId: String }
        let data = Data(json.utf8)
        guard let header = try? JSONDecoder().decode(Header.self, from: data), header.type == "terminal_output" else { return false }
        if let readers = terminalReaders[header.terminalId], let text = try? JSONDecoder().decode(TerminalText.self, from: data) {
            for reader in readers.values {
                if case .dropped = reader.yield(text) { reader.finish() }
            }
        }
        return true
    }

    private func finishTerminals() {
        for readers in terminalReaders.values { for reader in readers.values { reader.finish() } }
        terminalReaders.removeAll()
    }

    private func stopReading(_ id: String, tab: String, key: UUID) async {
        guard terminalReaders[tab]?.removeValue(forKey: key) != nil, terminalReaders[tab]?.isEmpty == true else { return }
        terminalReaders[tab] = nil
        if let conn { _ = try? await boxCall("terminal.join", ["session": id, "terminalId": tab, "watch": false], conn) }
    }

    public func watchTerminal(_ id: String, tab: String) async throws -> (TerminalText, AsyncStream<TerminalText>) {
        let c = try await link(), key = UUID()
        let (stream, reader) = AsyncStream<TerminalText>.makeStream(bufferingPolicy: .bufferingOldest(64))
        reader.onTermination = { [weak self] _ in Task(executorPreference: OwnQueue.link) { await self?.stopReading(id, tab: tab, key: key) } }
        terminalReaders[tab, default: [:]][key] = reader
        do {
            let kept = try await boxCall("terminal.join", ["session": id, "terminalId": tab], c)
            try Task.checkCancellation()
            return (try JSONDecoder().decode(TerminalText.self, from: kept), stream)
        } catch { reader.finish(); throw error }
    }

    private struct OpenTab: Decodable { let terminalId: String }
    public func openTerminal(_ id: String, on environment: String, cols: Int, rows: Int) async throws -> String {
        let c = try await link()
        let data = try await saidWhy("terminal.open", ["session": id, "computer": environment, "cols": cols, "rows": rows], c)
        let tab = try JSONDecoder().decode(OpenTab.self, from: data).terminalId
        // Keep the new shell quiet until its view is on screen, even if the sheet closed during the request.
        _ = try await boxCall("terminal.join", ["session": id, "terminalId": tab, "watch": false], c)
        return tab
    }
    public func runCommand(_ id: String, command: ReplyCommand) async throws -> String {
        let c = try await link()
        let data = try await saidWhy("terminal.runLine", ["session": id, "seq": command.seq, "at": command.at, "line": command.line], c)
        return try JSONDecoder().decode(OpenTab.self, from: data).terminalId
    }
    public func terminalAction(_ id: String, tab: String, _ action: TerminalAction) async throws {
        let c = try await link()
        var p: [String: Any] = ["session": id, "terminalId": tab]
        switch action {
        case .write(let data, let paste):
            p["data"] = data; p["paste"] = paste
            _ = try await saidWhy("terminal.write", p, c)
        case .resize(let cols, let rows):
            p["cols"] = cols; p["rows"] = rows
            _ = try await boxCall("terminal.resize", p, c)
        case .close:
            _ = try await saidWhy("terminal.close", p, c)
            if let readers = terminalReaders.removeValue(forKey: tab) { for reader in readers.values { reader.finish() } }
        }
    }

    // MARK: Pairing and Hosts

    public var pairedComputer: PairedComputer? {
        get async {
            await changed()
            do {
                guard let (slot, activeCore) = try await ensureActiveCore() else { return nil }
                // Another one was chosen meanwhile.
                guard core === activeCore else { return await pairedComputer }
                guard let c = try record(of: slot, in: activeCore) else {
                    cantOpen(.gone, "nothing of its pairing is here")
                    return entry(slot)
                }
                computer = c
                if conn == nil { await connect(activeCore, c) }
                return PairedComputer(id: slot.id, name: slot.name, deviceName: activeCore.deviceName, lastSeen: lastUp, shown: shownName(slot))
            } catch LinkError.storageNotAvailable {
                // The store can't be read yet: still paired as far as anyone knows; the screens show "can't reach".
                return PairedComputer(id: hostIndex?.activeId ?? "default", name: computer?.name ?? "your environment", deviceName: "", lastSeen: lastUp)
            } catch {
                guard let slot = hostIndex?.slots.first(where: { $0.id == hostIndex?.activeId }) else { return nil }
                cantOpen(error)
                return entry(slot)
            }
        }
    }
    /// An entry that can't be opened is still this phone's: the screen says what is wrong with it, and it is put right from there.
    private func entry(_ slot: HostIndex.Slot) -> PairedComputer { PairedComputer(id: slot.id, name: slot.name, deviceName: slot.deviceName, lastSeen: lastUp, shown: shownName(slot)) }

    // Only the active slot owns a link. A disconnected inactive slot says nothing
    // about whether that computer is reachable.
    private var activeReachability: Bool? {
        guard let conn, !storeLocked else { return nil }
        switch conn.state() {
        case .connecting: return nil
        case .up: return true
        case .down, .closed, .revoked, .unpaired: return false
        }
    }

    /// An environment's name as this phone shows it. Two may have one name (two engines on one computer): a development copy's says so, and of
    /// those that are still alike the later ones are numbered, so the person can tell which is which.
    private func shownName(_ slot: HostIndex.Slot) -> String {
        let named = (hostIndex?.slots ?? []).filter { $0.name == slot.name }
        let same = named.filter { ($0.dev == true) == (slot.dev == true) }
        let name = named.count > 1 && slot.dev == true ? "\(slot.name) (MOSS Dev)" : slot.name
        guard let n = same.firstIndex(where: { $0.id == slot.id }), n > 0 else { return name }
        return "\(name) \(n + 1)"
    }

    /// The link is up: whether its engine is a development copy's is kept, for the lists that name it while it is off.
    private func noteWhichMoss() {
        guard let conn, var idx = hostIndex, let i = idx.slots.firstIndex(where: { $0.id == idx.activeId }) else { return }
        let dev = conn.features().contains("profile.dev")
        guard (idx.slots[i].dev ?? false) != dev else { return }
        idx.slots[i].dev = dev
        hostIndex = idx
        try? saveHostIndex(idx)
        emit(.hostsChanged)
    }

    public func hosts() async -> [PairedHost] {
        do {
            let idx = try await ensureIndex()
            return idx.slots.map { slot in
                PairedHost(id: slot.id, name: slot.name, deviceName: slot.deviceName, lastSeen: slot.id == idx.activeId ? lastUp : nil, isActive: slot.id == idx.activeId, reachable: slot.id == idx.activeId ? activeReachability : nil, joined: isShared(slot.prefix, in: idx), shown: shownName(slot))
            }
        } catch LinkError.storageNotAvailable {
            if let idx = hostIndex, !idx.slots.isEmpty {
                return idx.slots.map { slot in
                    PairedHost(id: slot.id, name: slot.name, deviceName: slot.deviceName, lastSeen: slot.id == idx.activeId ? lastUp : nil, isActive: slot.id == idx.activeId, reachable: slot.id == idx.activeId ? activeReachability : nil, joined: isShared(slot.prefix, in: idx), shown: shownName(slot))
                }
            }
            if let c = computer {
                return [PairedHost(id: "default", name: factory.visibleName(c.name), deviceName: "", lastSeen: lastUp, isActive: true)]
            }
            return []
        } catch {
            return []
        }
    }

    public func selectHost(id: String) async throws -> PairedComputer {
        await changed()
        var idx = try await ensureIndex()
        guard let slot = idx.slots.first(where: { $0.id == id }) else { throw PairingError.unreachable }
        if idx.activeId == id, let activeCore = core, activePrefix == slot.prefix, let c = computer {
            if conn == nil { await connect(activeCore, c) }
            return PairedComputer(id: slot.id, name: slot.name, deviceName: activeCore.deviceName, lastSeen: lastUp, shown: shownName(slot))
        }
        // One that can't be opened is taken over again, or said; the one in use stays meanwhile.
        var why: EntryTrouble?
        do {
            let (at, close) = try borrowed(slot.prefix)
            do { if try record(of: slot, in: at) == nil { why = .gone } } catch { await close(); throw error }
            await close()
        } catch {
            why = Self.trouble(of: error)
            if why == nil { throw error }
        }
        if let why {
            if why == .gone, await takeOver(slot, atOnce: true) { return try await selectHost(id: id) }
            log.notice("link: the entry that was chosen can't be opened")
            throw EntryNotOpened(trouble: why)
        }
        await takeChange()
        defer { endChange() }
        await disconnectActiveCore()
        clearActiveState()
        // (Environments may have come in while the link closed.)
        idx = hostIndex ?? idx
        idx.activeId = slot.id
        hostIndex = idx
        try? saveHostIndex(idx)
        let opened = try openCore(prefix: slot.prefix)
        guard let c = try record(of: slot, in: opened) else {
            await opened.shutdown()
            throw PairingError.unreachable
        }
        core = opened
        activePrefix = slot.prefix
        computer = c
        await connect(opened, c)
        let next = PairedComputer(id: slot.id, name: slot.name, deviceName: opened.deviceName, lastSeen: lastUp, shown: shownName(slot))
        emit(.hostChanged(next))
        emit(.connection(conn?.state() == .up ? .connected : .unreachable(since: lastUp)))
        return next
    }

    public func removeHost(id: String) async -> PairedComputer? {
        await changed()
        var idx = (try? await ensureIndex()) ?? HostIndex(slots: [], activeId: nil)
        guard let pos = idx.slots.firstIndex(where: { $0.id == id }) else { return await pairedComputer }
        let removed = idx.slots.remove(at: pos)
        if let id = removed.environmentID { try? factory.withdrawInvitation(id) }
        let wasActive = idx.activeId == removed.id
        if let push {
            await own { await push.remove(host: id, last: idx.slots.isEmpty) }
            if wasActive, let conn { await own { await push.presence(conn, host: id, front: false, off: true) } }
        }
        DefaultsPinStore.clear(hostID: removed.id)
        DefaultsBarStore.clear(hostID: removed.id)
        FetchedFiles.clear(); FigureFiles.clear()

        // Another entry stands in the same store: only this environment's record goes.
        let shared = idx.slots.contains { $0.prefix == removed.prefix }
        if !wasActive {
            if !shared { try? factory.wipePrefix(removed.prefix) }
            else if let (other, close) = try? borrowed(removed.prefix) { forget(removed, in: other); await close() }
            hostIndex = idx
            try? saveHostIndex(idx)
            return await pairedComputer
        }

        await takeChange()
        defer { endChange() }
        // (Another was chosen meanwhile: that one stays.)
        if let now = hostIndex { idx = now; idx.slots.removeAll { $0.id == removed.id } }
        if let activeCore = core, activePrefix == removed.prefix {
            if shared { forget(removed, in: activeCore) }
            else { for c in (try? activeCore.pairedComputers()) ?? [] { try? activeCore.forgetComputer(c.id) } }
        }
        await disconnectActiveCore()
        clearActiveState()

        if idx.slots.isEmpty {
            hostIndex = HostIndex(slots: [], activeId: nil)
            try? factory.wipeStore()
            DefaultsPinStore.clear()
            DefaultsBarStore.clearAll()
            emit(.hostChanged(nil))
            return nil
        }

        if !shared { try? factory.wipePrefix(removed.prefix) }
        let nextSlot = idx.slots.first { $0.id == idx.activeId } ?? idx.slots.first { $0.prefix == removed.prefix } ?? idx.slots[0]
        idx.activeId = nextSlot.id
        hostIndex = idx
        try? saveHostIndex(idx)

        if let opened = try? openCore(prefix: nextSlot.prefix),
           let c = try? record(of: nextSlot, in: opened) {
            core = opened
            activePrefix = nextSlot.prefix
            computer = c
            await connect(opened, c)
            let next = PairedComputer(id: nextSlot.id, name: nextSlot.name, deviceName: opened.deviceName, lastSeen: lastUp, shown: shownName(nextSlot))
            emit(.hostChanged(next))
            emit(.connection(conn?.state() == .up ? .connected : .unreachable(since: lastUp)))
            return next
        }
        emit(.hostChanged(nil))
        return nil
    }

    /// The core forgets it by itself when the signed statements say it is out.
    private func forget(_ slot: HostIndex.Slot, in core: CoreLink) {
        if let c = try? record(of: slot, in: core) { try? core.forgetComputer(c.id) }
    }

    // MARK: The person's environments, one group

    /// When the person last asked that this phone leave its devices; the environment asks with a card, and ends the link once that is settled.
    private var leftAt: Date?
    private var leaves: Bool { leftAt.map { Date().timeIntervalSince($0) < 15 * 60 } ?? false }
    private var learning = false
    private var learnsAgain = false
    /// What was said of this phone's keys: a store and the environment it was said to.
    private var saidSame: Set<String> = []

    /// Paired with one environment, the phone has them all: each that belongs is an entry beside the one asked, in the same store, and one that is
    /// out goes. An older MOSS has no such list, and everything stays as it is.
    private func learnEnvironments() async {
        guard let conn, up else { return }
        if learning { learnsAgain = true; return }
        learning = true
        defer { learning = false }
        repeat {
            learnsAgain = false
            let prefix = activePrefix
            try? await conn.sayReplaced()
            guard let now = try? await conn.readEnvironments() else { return }
            await take(now, in: prefix)
            // Should the other app's entry break, it is paired again with this, in place of the key it has there.
            if let other = now.otherApp, let core, activePrefix == prefix, let asked = computer?.id { try? core.sharePhonePairingAgain(asked, replaces: other) }
            await saySamePhone(now, over: conn, in: prefix)
        } while learnsAgain && self.conn === conn
    }

    private func take(_ now: LinkGroup, in prefix: String) async {
        if now.selfOut {
            if !leaves, let active = hostIndex?.slots.first(where: { $0.id == hostIndex?.activeId }), active.prefix == prefix, await wasReplaced(active) { return }
            return await leaveAll(in: prefix)
        }
        guard var idx = hostIndex, idx.slots.contains(where: { $0.prefix == prefix }) else { return }
        let mine = now.environments.filter { $0.app == linkApp }
        var changed = false
        for c in mine where !idx.slots.contains(where: { $0.environmentID == c.id }) {
            idx.slots.append(.init(id: UUID().uuidString.lowercased(), prefix: prefix, name: factory.visibleName(c.name), deviceName: core?.deviceName ?? "", environmentID: c.id))
            changed = true
        }
        for i in idx.slots.indices where idx.slots[i].prefix == prefix {
            guard let c = mine.first(where: { $0.id == idx.slots[i].environmentID }), idx.slots[i].name != factory.visibleName(c.name) else { continue }
            idx.slots[i].name = factory.visibleName(c.name)
            changed = true
        }
        if changed {
            hostIndex = idx
            try? saveHostIndex(idx)
        }
        for gone in idx.slots where gone.prefix == prefix && gone.environmentID != nil && !mine.contains(where: { $0.id == gone.environmentID }) {
            _ = await removeHost(id: gone.id)
            changed = true
        }
        if changed { emit(.hostsChanged) }
    }

    /// This phone is out, or leaves: every environment of that one pairing goes, the one on the screen last.
    private func leaveAll(in prefix: String) async {
        let slots = (hostIndex?.slots ?? []).filter { $0.prefix == prefix }
        for slot in slots.sorted(by: { a, b in a.id != hostIndex?.activeId && b.id == hostIndex?.activeId }) { _ = await removeHost(id: slot.id) }
        if !slots.isEmpty { emit(.hostsChanged) }
    }

    /// Environments paired one by one before they were one group each know this phone by another key: it says itself that they are one phone.
    private func saySamePhone(_ now: LinkGroup, over link: ConnectionLink, in prefix: String) async {
        guard let core, activePrefix == prefix, let asked = computer?.id, let slots = hostIndex?.slots else { return }
        let others = Set(slots.filter { s in s.prefix != prefix && now.environments.contains { $0.id == s.environmentID } }.map(\.prefix))
        for other in others.sorted() where !saidSame.contains(other + "\n" + asked) {
            guard let (second, close) = try? borrowed(other) else { continue }
            let said = try? second.samePhone(computerId: asked, first: core.deviceID)
            await close()
            if let said, (try? await link.saySamePhone(said)) == true { saidSame.insert(other + "\n" + asked) }
        }
    }

    /// Reissue only for the active environment. The engine allows at most one sibling.
    public func shareActivePairing() throws {
        guard let computer, let core else { throw PairingError.unreachable }
        try core.sharePhonePairing(computer.id)
    }

    private var importing = false

    /// A sibling invitation names an environment, not this app's local slot. Never replace a
    /// working slot, even if it predates the index's environmentID field.
    public func joinSharedEnvironments() async {
        guard !importing, pairings.isEmpty, let ids = try? factory.invitations(), !ids.isEmpty else { return }
        importing = true
        defer { importing = false }
        guard let original = try? await ensureIndex() else { return }
        var known = Set(original.slots.compactMap(\.environmentID))
        for slot in original.slots where slot.environmentID == nil {
            guard let existing = try? openCore(prefix: slot.prefix) else { return }
            let records = try? existing.pairedComputers()
            await existing.shutdown()
            guard let records else { return }
            known.formUnion(records.map(\.id))
        }
        for id in ids.sorted() where !known.contains(id) {
            guard pairings.isEmpty, takingOver != id else { return }
            let prefix = unlisted(id) ?? storesFor(id)[0]
            guard let opened = try? openCore(prefix: prefix) else { continue }
            do {
                let c: LinkComputer
                if let saved = try opened.pairedComputers().first(where: { $0.id == id && $0.app == linkApp }) {
                    c = saved
                } else {
                    c = try await opened.joinPhonePairing(id, app: linkApp)
                }
                guard c.id == id, c.app == linkApp, var index = hostIndex else { throw PairingError.unreachable }
                let slot = HostIndex.Slot(id: UUID().uuidString.lowercased(), prefix: prefix, name: factory.visibleName(c.name),
                                          deviceName: opened.deviceName, environmentID: id)
                index.slots.append(slot)
                if index.activeId == nil { index.activeId = slot.id }
                try saveHostIndex(index)
                hostIndex = index
                known.insert(id)
            } catch {
                if (try? opened.pairedComputers().isEmpty) == true { try? factory.wipePrefix(prefix) }
            }
            await opened.shutdown()
        }
    }

    public func beginPairing(code: String) async throws -> PairingProposal {
        let qr = code.trimmingCharacters(in: .whitespacesAndNewlines)
        // Only something shaped like a pairing QR (`<scheme>:<version>:<payload>`) reaches the core, which reads it and
        // decides; the scheme's name is the engine's to choose (as on Android). The code itself is never logged or echoed.
        guard qr.range(of: #"^[a-z][a-z-]{0,31}:[0-9]{1,3}:[A-Za-z0-9_-]{16,8192}={0,2}$"#, options: .regularExpression) != nil else {
            throw PairingError.unreadableCode
        }
        switch await known(qr) {
        case .reached(let host): throw AlreadyPaired(host: host)
        case .silent(let slot): if let p = try await pairAgain(qr, slot) { return p }
        case .no: break
        }
        let idx = (try? await ensureIndex()) ?? HostIndex(slots: [], activeId: nil)
        let slotId = idx.slots.isEmpty ? "default" : UUID().uuidString.lowercased()
        let prefix = idx.slots.isEmpty ? "" : "host:\(slotId):"
        let pairingCore: CoreLink
        do {
            pairingCore = try openCore(prefix: prefix)
        } catch {
            throw PairingError.unreachable
        }
        do {
            let p = try await pairingCore.beginPairing(qr: qr, app: linkApp)
            let id = UUID().uuidString
            pairings[id] = PendingPairing(slotId: slotId, prefix: prefix, core: pairingCore, link: p)
            return PairingProposal(pairingId: id, computer: factory.visibleName(p.computerName), words: p.words)
        } catch let e as LinkError {
            await pairingCore.shutdown()
            if !prefix.isEmpty { try? factory.wipePrefix(prefix) }
            switch e {
            case .invalid(let r): throw r.localizedCaseInsensitiveContains("expire") ? PairingError.expired : PairingError.unreadableCode
            // It answered, and isn't showing this code (any more): "can't reach" would send the person looking elsewhere.
            case .refused: throw PairingError.expired
            default: throw PairingError.unreachable
            }
        } catch {
            await pairingCore.shutdown()
            if !prefix.isEmpty { try? factory.wipePrefix(prefix) }
            throw PairingError.unreachable
        }
    }

    /// An environment whose link didn't come up is paired by the key this phone has there, so that it stays the device it is. Nil when the
    /// environment doesn't take that key (it is out, or its MOSS is older): a new one is made then.
    private func pairAgain(_ qr: String, _ slot: HostIndex.Slot) async throws -> PairingProposal? {
        guard let (own, close) = try? borrowed(slot.prefix) else { return nil }
        do {
            let p = try await own.pairAgain(qr: qr, app: linkApp)
            let id = UUID().uuidString
            pairings[id] = PendingPairing(slotId: slot.id, prefix: slot.prefix, core: own, link: p, kept: true)
            return PairingProposal(pairingId: id, computer: factory.visibleName(p.computerName), words: p.words)
        } catch LinkError.refused {
            await close()
            return nil
        } catch {
            await close()
            throw PairingError.unreachable
        }
    }

    /// Nothing came of a pairing: what it made goes, and what the phone had stays.
    private func drop(_ p: PendingPairing) async {
        if !p.kept || core !== p.core { await p.core.shutdown() }
        if !p.kept, !p.prefix.isEmpty { try? factory.wipePrefix(p.prefix) }
    }

    /// What a code's environment is to this phone: one it reached with the pairing it has, at the place the code says; one it has and got no answer
    /// from; or none it can use (never paired here, or that pairing no longer works there).
    private enum Known { case reached(PairedComputer), silent(HostIndex.Slot), no }
    private func known(_ qr: String) async -> Known {
        guard let id = factory.environmentOfCode(qr), let idx = try? await ensureIndex(),
              let slot = idx.slots.last(where: { $0.environmentID == id }) else { return .no }
        if idx.activeId == slot.id {
            if conn?.state() != .up {
                // The place the code says, then the link opened again from there.
                await takeChange()
                await disconnectActiveCore()
                let placed = await takePlace(qr, slot)
                endChange()
                guard placed else { await start(); return .no }
                await start()
                guard let conn else { return .no }
                guard let up = await comesUp(conn) else { return .silent(slot) }
                guard up else { return .no }
            }
        } else {
            guard await takePlace(qr, slot), let (other, close) = try? borrowed(slot.prefix) else { return .no }
            var up: Bool? = false
            if let c = try? record(of: slot, in: other),
               let link = try? await other.connect(computerId: c.id, clientName: clientName, areas: []) {
                up = await comesUp(link)
                link.disconnect()
            }
            await close()
            guard let up else { return .silent(slot) }
            guard up else { return .no }
        }
        return (try? await selectHost(id: slot.id)).map { .reached($0) } ?? .no
    }

    private func takePlace(_ qr: String, _ slot: HostIndex.Slot) async -> Bool {
        guard let (core, close) = try? borrowed(slot.prefix) else { return false }
        let held = (try? core.pairedByCode(qr)) != nil
        await close()
        return held
    }

    /// Whether a link comes up; it stops waiting when the environment answers that it doesn't know it. Nil: no answer.
    private func comesUp(_ link: ConnectionLink, within wait: Duration? = nil) async -> Bool? {
        let end = ContinuousClock.now + (wait ?? factory.linkWait)
        while ContinuousClock.now < end {
            switch link.state() {
            case .up: return true
            case .unpaired, .revoked, .closed: return false
            default: await OwnQueue.link.pause(for: .milliseconds(200))
            }
        }
        return nil
    }

    public func confirmPairing(_ proposal: PairingProposal) async throws -> PairedComputer {
        guard let pending = pairings.removeValue(forKey: proposal.pairingId) else { throw PairingError.expired }
        let c: LinkComputer
        asking[proposal.pairingId] = pending
        defer { asking[proposal.pairingId] = nil; stopped.remove(proposal.pairingId) }
        do {
            c = try await pending.link.confirm()
        } catch where stopped.contains(proposal.pairingId) {
            await cleanUp(pending)
            throw PairingError.computerDeclined
        } catch let e as LinkError {
            await drop(pending)
            switch e {
            case .offline, .timeout: throw PairingError.connectionLost
            case .refused(let reason) where reason.contains("expired"): throw PairingError.expired
            case .refused("the environment declined pairing"): throw PairingError.computerDeclined
            case .refused("the environment cancelled pairing"): throw PairingError.cancelledThere
            case .refused("the words don't match"): throw PairingError.wordsDoNotMatch
            default: throw PairingError.unreachable
            }
        } catch {
            await drop(pending)
            throw PairingError.unreachable
        }
        // Switch cleanly to the newly added host without touching any earlier host's keys in the Keychain.
        await takeChange()
        defer { endChange() }
        await disconnectActiveCore(keeping: pending.core)
        clearActiveState()
        var idx = (try? await ensureIndex()) ?? HostIndex(slots: [], activeId: nil)
        idx.slots.removeAll { $0.id == pending.slotId }
        // Paired again: this pairing takes the earlier one's place, with what the person set for that environment (its pinned
        // bots, its tabs), and the earlier one's keys go. One environment is one entry.
        let earlier = idx.slots.filter { $0.environmentID == c.id }
        idx.slots.removeAll { $0.environmentID == c.id }
        let slot = HostIndex.Slot(id: earlier.last?.id ?? pending.slotId, prefix: pending.prefix, name: factory.visibleName(c.name), deviceName: pending.core.deviceName, environmentID: c.id)
        idx.slots.append(slot)
        idx.activeId = slot.id
        hostIndex = idx
        do {
            try saveHostIndex(idx)
            // Only once the list names the new pairing: a save that failed leaves the earlier one whole.
            for old in earlier where !idx.slots.contains(where: { $0.prefix == old.prefix }) {
                // Before it goes, the earlier key says that the new one takes its place there, so that the person sees one phone.
                if let (had, close) = try? borrowed(old.prefix) {
                    if let said = try? had.replacedBy(computerId: c.id, new: pending.core.deviceID) { try? pending.core.keepReplaced(computerId: c.id, said) }
                    await close()
                }
                try? factory.wipePrefix(old.prefix)
            }
        } catch {}
        core = pending.core
        activePrefix = pending.prefix
        computer = c
        try? shareActivePairing()
        await connect(pending.core, c)
        let paired = PairedComputer(id: slot.id, name: slot.name, deviceName: slot.deviceName, shown: shownName(slot))
        emit(.hostChanged(paired))
        return paired
    }

    public func cancelPairing(_ proposal: PairingProposal) async {
        guard let pending = pairings.removeValue(forKey: proposal.pairingId) else {
            // Its environment is being asked: it is told, and `confirmPairing` ends (paired, when the yes there came first).
            guard let pending = asking[proposal.pairingId] else { return }
            stopped.insert(proposal.pairingId)
            return await pending.link.reject()
        }
        await pending.link.reject()
        await cleanUp(pending)
    }

    /// The person stopped it: nothing of it stays.
    private func cleanUp(_ pending: PendingPairing) async {
        if pending.kept { return await drop(pending) }
        await pending.core.shutdown()
        if !pending.prefix.isEmpty {
            try? factory.wipePrefix(pending.prefix)
        } else if (hostIndex?.slots.isEmpty ?? true) {
            try? factory.wipeStore()
        }
    }

    public func unpair() async {
        if let idx = try? await ensureIndex(), let active = idx.slots.first(where: { $0.id == idx.activeId }) {
            await leaveAll(in: active.prefix)
        } else {
            await forgetEverything()
        }
    }

    /// Unpairing leaves nothing of the pairing in the store, the device's own keys included: pairing again makes a new
    /// device. (The computer keeps its record of this phone until it revokes it there.)
    private func forgetEverything() async {
        if let push { await own { await push.remove(host: "", last: true) } }
        if let activeCore = core {
            for c in (try? activeCore.pairedComputers()) ?? [] { try? activeCore.forgetComputer(c.id) }
        }
        await takeChange()
        defer { endChange() }
        await disconnectActiveCore()
        hostIndex = HostIndex(slots: [], activeId: nil)
        activePrefix = ""
        try? factory.wipeStore()
        // Nothing of that computer stays in this app's own settings either (the pinned bots were its bots).
        DefaultsPinStore.clear()
        DefaultsBarStore.clearAll()   // the tab bar named that computer's sessions
        FetchedFiles.clear(); FigureFiles.clear()
        clearActiveState()
        pairings = [:]
    }

    public func connectionState() async -> ConnectionState {
        if let conn, conn.state() == .up { return .connected }
        return .unreachable(since: lastUp)
    }

    // MARK: Bots and sessions

    public func sessionActivity() async -> [PhoneActivity] {
        app == .code ? Array(activity.values) : []
    }

    public func botMoods() async -> [String: String] {
        app == .moss ? activity.mapValues(\.state) : [:]
    }

    public func routines(bot: String) async throws -> RoutineListing {
        let c = try await link()
        var list = try await c.routines(bot: bot)
        guard conn === c else { throw RoutineListUnavailable() }
        list.routines.removeAll { $0.bot != bot }
        return list
    }


    public func bots() async throws -> [Bot] {
        let bots = try await link().bots()
        for b in bots { botOfSession[b.mainSession] = b }
        return bots
    }
    public func botSummaries() async throws -> [BotSummary] { try await link().botSummaries() }

    public func conversation(bot: String, before: Int64?, limit: Int) async throws -> MessagePage {
        try await conversation(bot: bot, before: before, limit: limit, from: nil, back: nil)
    }
    public func conversation(bot: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage {
        let c = try await link()
        if botOfSession.values.first(where: { $0.id == bot }) == nil { _ = try? await bots() }
        let main = botOfSession.values.first { $0.id == bot }?.mainSession
        return try await page(c, bot: bot, session: main ?? bot, before: before, limit: limit, from: from, back: back, botSession: true)
    }

    public func searchPage(bot: String, cursor: Int64?) async throws -> (messages: [ChatMessage], next: Int64?) {
        let c = try await link()
        let page = try await c.conversation(bot: bot, beforeSeq: cursor, limit: 60)
        let next = page.items.map(\.seq).filter { !EarlierShown.isShown($0) }.min().flatMap { Int64(exactly: $0) }
        for i in page.items { noteQuestions(i.item) }
        let messages = page.items.compactMap { item -> ChatMessage? in
            guard case .message(let message) = item.item, message.role != .thinking, message.role != .note, !message.takenBack else { return nil }
            return answered(role(message, botSession: true))
        }
        return (messages, page.hasMore ? next : nil)
    }

    public func memberActivity(session: String) async throws -> String? {
        // Read a small page without attaching a follow or moving this session's paging cursor.
        let page = try await link().history(session: session, beforeSeq: nil, limit: 16)
        for event in page.items.reversed() {
            if case .message(let message) = event.item, let line = message.memberActivityLine { return line }
        }
        return nil
    }

    public func history(session: String, before: Int64?, limit: Int) async throws -> MessagePage {
        try await history(session: session, before: before, limit: limit, from: nil, back: nil)
    }
    public func history(session: String, before: Int64?, limit: Int, from: Int64?, back: Int64?) async throws -> MessagePage {
        try await page(try await link(), bot: nil, session: session, before: before, limit: limit, from: from, back: back, botSession: botOfSession[session] != nil)
    }

    /// The screens page by time (`before` is the oldest message's time); the engine pages by place: `from`, or the oldest event read so far
    /// in that session. An engine's page is so many events, whatever they are: it is read on back until it holds a message, or reaches `back`.
    private func page(_ c: ConnectionLink, bot: String?, session: String, before: Int64?, limit: Int, from: Int64?, back: Int64?, botSession: Bool) async throws -> MessagePage {
        // Followed first, then read: nothing falls between the page and the live events (a repeat has the same id).
        if before == nil { await follow(c, session) }
        let beforeSeq = before == nil ? nil : from ?? oldestSeq[session]
        if before != nil, beforeSeq == nil { return MessagePage(session: session, messages: [], hasMore: false) }
        let n = UInt32(max(1, min(limit, 500)))
        var sid = session
        func read() async throws -> PageReach.Read<LinkItem> {
            try await PageReach.read(from: beforeSeq, back: back, said: { Self.isSaid($0, botSession: botSession) }, drawn: { Self.isDrawn($0, botSession: botSession) }) { at in
                let p = try await (bot != nil ? c.conversation(bot: bot!, beforeSeq: at, limit: n) : c.history(session: session, beforeSeq: at, limit: n))
                sid = p.session
                return .init(items: p.items, hasMore: p.hasMore)
            }
        }
        var got = try await read()
        if bot != nil, sid != session {
            await follow(c, sid)
            // Its session was known only now: read once more behind the follow, so nothing falls between here either.
            if before == nil { got = try await read() }
        }
        let p = LinkPage(session: sid, items: got.items, hasMore: got.hasMore)
        // The page goes on before the oldest place in the log (a record shown as set aside has none).
        let placed = p.items.map(\.seq).filter { !EarlierShown.isShown($0) }
        if let low = placed.min() {
            oldestSeq[sid] = before == nil ? Int64(low) : min(oldestSeq[sid] ?? Int64(low), Int64(low))
        }
        var messages = messages(of: p, botSession: botSession)
        // An answer whose question is in a page not read yet: the log is read back a little (at most two pages, once per
        // call) for the question's words, so the answer's caption can name it.
        let missing = Set(messages.compactMap { m in m.answersQuestion.flatMap { questionTexts[$0] == nil || given[$0] == nil ? $0 : nil } })
        if !missing.isEmpty, let low = placed.min(), p.hasMore {
            await findQuestions(missing, c, bot: bot, session: session, before: Int64(low))
        }
        for i in messages.indices { messages[i] = answered(messages[i]) }
        return MessagePage(session: sid, messages: messages, hasMore: p.hasMore, low: got.low, high: got.high)
    }
    /// A coding session shows its reasoning and notes as well; a bot's conversation has nothing to look at without a message.
    private static func isDrawn(_ item: LinkItem, botSession: Bool) -> Bool {
        if botSession { return isSaid(item, botSession: true) }
        switch item {
        case .message(let m): return !m.takenBack
        case .turnAborted, .turnFailed, .drew: return true
        default: return false
        }
    }
    /// The person's words and files, or their bot's or agent's: what a page is read back to.
    private static func isSaid(_ item: LinkItem, botSession: Bool) -> Bool {
        guard case .message(let m) = item, [.user, .bot, .agent].contains(m.role), !m.takenBack, !(botSession && m.forBot) else { return false }
        return !m.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !m.files.isEmpty
    }

    /// Each question's words read so far, by call id (bounded; the oldest forgotten first).
    private var questionTexts: [String: [String]] = [:]
    private var questionTextOrder: [String] = []
    /// The calls already looked for in older pages: each is looked for once.
    private var lookedFor: Set<String> = []
    /// What an item says of a question: its words, or how it ended and what the person gave.
    private func noteQuestions(_ item: LinkItem) {
        if case .questionResolved(let id, let state, let answers) = item { noteQuestion(id, state); if let answers { given[id] = answers } }
        if case .message(let m) = item, let q = m.question { noteQuestionTexts(q) }
    }
    private func noteQuestionTexts(_ q: AskedQuestion) {
        let id = q.callId
        if questionTexts.updateValue(q.parts.map(\.text), forKey: id) == nil { questionTextOrder.append(id) }
        if questionTextOrder.count > 2000 { questionTexts[questionTextOrder.removeFirst()] = nil }
    }
    /// The person's answer to (or skip of) a bot's question as they gave it: from that question's own record, never the words written
    /// for the bot. Without the record the message stays as it came.
    private func answered(_ m: ChatMessage) -> ChatMessage {
        guard let id = m.answersQuestion else { return m }
        var out = m
        out.answersQuestionText = questionTexts[id]?.first
        if let answers = given[id] {
            let shown = QuestionAnswer.shown(asked: questionTexts[id] ?? [], given: answers, skipped: questionStates[id] == .skipped)
            if !shown.isEmpty { out.answers = shown; out.text = QuestionAnswer.words(shown) }
        }
        return out
    }
    private func findQuestions(_ ids: Set<String>, _ c: ConnectionLink, bot: String?, session: String, before: Int64) async {
        var want = ids.subtracting(lookedFor)
        lookedFor.formUnion(want)
        var beforeSeq = before
        for _ in 0..<2 where !want.isEmpty {
            guard let p = try? await (bot != nil ? c.conversation(bot: bot!, beforeSeq: beforeSeq, limit: 200) : c.history(session: session, beforeSeq: beforeSeq, limit: 200)) else { return }
            for i in p.items {
                noteQuestions(i.item)
                if case .message(let m) = i.item, let q = m.question { want.remove(q.callId) }
            }
            guard p.hasMore, let low = p.items.map(\.seq).min() else { return }
            beforeSeq = Int64(low)
        }
    }

    public func botOrder() async throws -> BotOrder? { try await link().botOrder() }
    public func setBotOrder(_ order: BotOrder) async throws -> BotOrder? { try await link().setBotOrder(order) }
    public func markRead(bot: String) async throws { try await link().markRead(bot: bot, at: now()) }
    public func markSeen(session: String, upTo: Int64) async throws { try await link().markSeen(session: session, upTo: upTo) }

    public func notices() async throws -> [EngineNotice] { try await link().notices() }
    public func noticesSeen(id: String?) async throws { try await link().noticesSeen(id: id) }
    public func noticesDismiss(id: String?) async throws { try await editing { try await link().noticesDismiss(id: id) } }

    public func secretPending() async throws -> [PrivatePrompt] {
        guard app == .moss else { return [] }
        // (Nobody to ask isn't the same as nothing waiting.)
        guard let c = conn, c.state() == .up else { throw PrivateEntryUnavailable() }
        promptRevision += 1
        let ticket = promptRevision
        let rows = try await c.secretPending()
        guard ticket == promptRevision, conn === c, !Task.isCancelled else { throw PrivateEntryUnavailable() }
        issuedPrompts = Set(rows)
        return rows
    }

    public func secretRefuse(_ prompt: PrivatePrompt) async throws -> Bool {
        guard app == .moss, let c = conn, c.state() == .up, issuedPrompts.remove(prompt) != nil else { throw PrivateEntryUnavailable() }
        promptRevision += 1
        do { return try await c.secretRefuse(request: prompt.id) }
        catch { throw PrivateEntryUnavailable() }
    }

    public func secretSubmit(_ prompt: PrivatePrompt, value: String) async throws -> Bool {
        // Never dial, replay, or re-resolve the active environment for a save.
        guard app == .moss, let c = conn, c.state() == .up, !value.isEmpty, value.utf16.count <= 8192,
              issuedPrompts.remove(prompt) != nil else { throw PrivateEntryUnavailable() }
        do { return try await c.secretSubmit(request: prompt.id, value: value) }
        catch { throw PrivateEntryUnavailable() }
    }

    public func unlockAbout(card: String) async throws -> UnlockAbout? { try await link().unlockAbout(card: card) }
    public func unlockEnter(card: String, about: UnlockAbout, password: String) async throws -> String? {
        // Never dial, replay or hold it for a link that comes back.
        guard let c = conn, c.state() == .up, !password.isEmpty, password.utf16.count <= 1024 else { throw PrivateEntryUnavailable() }
        do { return try await c.unlockEnter(card: card, about: about, password: password) }
        catch { throw PrivateEntryUnavailable() }
    }

    public func ownSettings() async throws -> SettingsComputerList? {
        let c = try await link()
        if c.state() == .up && !c.features().contains("settings.list") { throw SettingsNotOffered() }
        return try await settingsMapped { try await self.ownList(c) }
    }
    /// What the environment of a link calls itself, once its list said so.
    private var ownName: (link: ObjectIdentifier, name: String)?
    /// Its list alone: asked for by its name, and by none where that isn't known or isn't its name any more.
    private func ownList(_ link: any ConnectionLink) async throws -> SettingsComputerList? {
        if let known = ownName, known.link == ObjectIdentifier(link) {
            do { if let own = try await link.settingsList(computer: known.name).first(where: { $0.isSelf }) { return own } }
            catch LinkError.rpc { /* It was given another name. */ }
        }
        let own = try await link.settingsList(computer: nil).first { $0.isSelf }
        ownName = own.map { (ObjectIdentifier(link), $0.computer) }
        return own
    }

    public func settingsList(computer: String?) async throws -> [SettingsComputerList] {
        let c = try await link()
        if c.state() == .up && !c.features().contains("settings.list") { throw SettingsNotOffered() }
        return try await settingsMapped { try await c.settingsList(computer: computer) }
    }
    public func settingsLook() async throws -> [SettingsComputerList] {
        let c = try await link()
        if c.state() == .up && !c.features().contains("settings.list") { throw SettingsNotOffered() }
        return try await settingsMapped { try await c.settingsLook() }
    }
    public func settingsChoices(computer: String, list: String) async throws -> SettingChoices {
        let c = try await link()
        if c.state() == .up && !c.features().contains("settings.list") { throw SettingsNotOffered() }
        return try await settingsMapped { try await c.settingsChoices(computer: computer, list: list) }
    }
    public func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry {
        let c = try await link()
        if c.state() == .up && !c.features().contains("settings.list") { throw SettingsNotOffered() }
        return try await settingsMapped { try await c.settingsSet(computer: computer, id: id, value: value, confirmed: confirmed) }
    }
    public func host<A: Sendable>(_ request: HostRequest<A>) async throws -> A {
        let c = try await link()
        if request.method == "device.leave" { leftAt = Date() }
        let json: String
        do { json = try await settingsMapped { try await c.hostCall(method: request.method, params: request.params) } }
        catch is SettingsNotOffered { throw HostSettingsNotOffered() }
        guard conn === c else { throw CancellationError() }
        return try request.answer(json, visible: factory.visible)
    }
    public func saveSecret(name: String, purpose: String, value: String) async throws {
        // Never dial or replay for a typed value: the link that is up now, or nothing.
        guard app == .moss, let c = conn, c.state() == .up else { throw NotSaved() }
        do { try await c.secretSave(name: name, purpose: purpose, value: value) } catch { throw NotSaved() }
    }
    public func saveProviderKey(plugin: String, index: Int, key: String) async throws -> Bool {
        guard let c = conn, c.state() == .up else { throw NotSaved() }
        do { return try await c.providerKey(plugin: plugin, index: index, key: key) } catch { throw NotSaved() }
    }
    public func providerBrowser(plugin: String, index: Int) async throws -> URL? {
        guard let c = conn, c.state() == .up else { throw NotSaved() }
        guard let address = try await c.providerBrowser(plugin: plugin, index: index), c === conn,
              let url = URL(string: address), url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil else { return nil }
        return url
    }
    public func saveSettingKey(computer: String, id: String, value: String?) async throws -> SettingsEntry {
        guard let c = conn, c.state() == .up else { throw NotSaved() }
        guard c.features().contains("settings.secret") else { throw KeyNeedsUpdate() }
        do { return try await c.settingsSecret(computer: computer, id: id, value: value) } catch { throw NotSaved() }
    }
    private func settingsMapped<T>(_ body: () async throws -> T) async throws -> T {
        do { return try await body() }
        catch let e as LinkError where e.isNotOffered { throw SettingsNotOffered() }
        catch LinkError.rpc(let code, let words, _) where code != -32603 && code != -32700 { throw SettingsRefused(words: words) }
    }

    public func sessionConnections() async throws -> [SessionConnection] {
        let c = try await link()
        let connections = try await c.sessionConnections()
        guard conn === c else { throw CancellationError() }
        return connections
    }
    public func environmentStates() async throws -> [CodeEnvironment] {
        let c = try await link()
        let states = try await c.environmentStates()
        guard conn === c else { throw CancellationError() }
        return states
    }
    public func changes(session: String) async throws -> SessionChanges { try await link().changes(session: session) }
    private func comparison(_ id: String, _ base: String?, _ target: String?) -> [String: Any] {
        var p: [String: Any] = ["id": id]
        if let base { p["base"] = base }
        if let target { p["target"] = target }
        return p
    }
    public func compare(_ id: String, base: String?, target: String?) async throws -> SessionChanges {
        let c = try await link()
        return try JSONDecoder().decode(SessionChanges.self, from: try await boxCall("session.diff", comparison(id, base, target), c))
    }
    public func unchanged(_ id: String, path: String, base: String?, target: String?, from: Int, to: Int) async throws -> [String] {
        struct Lines: Decodable { let lines: [String] }
        let c = try await link()
        var p = comparison(id, base, target)
        p["path"] = path; p["from"] = from; p["to"] = to
        return try JSONDecoder().decode(Lines.self, from: try await boxCall("session.diffLines", p, c)).lines
    }
    public func repositoryChanges(_ id: String) async throws -> RepositoryChanges? {
        try JSONDecoder().decode(RepositoryChanges?.self, from: try await boxCall("session.changes", ["id": id], link()))
    }
    public func branches(_ id: String) async throws -> BranchList {
        try JSONDecoder().decode(BranchList.self, from: try await boxCall("session.branches", ["id": id], link()))
    }
    public func filePoints(_ id: String) async throws -> FilePoints {
        try JSONDecoder().decode(FilePoints.self, from: try await boxCall("session.points", ["id": id], link()))
    }
    public func restorePreview(_ id: String, point: String) async throws -> RestorePreview {
        try JSONDecoder().decode(RestorePreview.self, from: try await saidWhy("session.pointLook", ["id": id, "point": point], link()))
    }
    public func repositoryAction(_ id: String, _ action: RepositoryAction) async throws {
        let c = try await link()
        switch action {
        case .seen(let path, let mark, let seen):
            _ = try await saidWhy("session.markSeen", ["id": id, "path": path, "mark": mark, "seen": seen], c)
        case .branch(let name, let create):
            _ = try await saidWhy("session.switchBranch", ["id": id, "branch": name, "create": create], c)
        case .createPR(let title, let body, let base, let draft):
            var params: [String: Any] = ["id": id, "draft": draft]
            if let title { params["title"] = title }
            if let base { params["base"] = base }
            if !body.isEmpty { params["body"] = body }
            _ = try await saidWhy("session.createPr", params, c)
        case .unlinkPR(let url):
            _ = try await saidWhy("session.unlinkPr", ["id": id, "url": url], c)
        case .restore(let point, let now):
            _ = try await saidWhy("session.goBack", ["id": id, "point": point, "now": now], c)
        }
    }
    public func findFiles(session: String, query: String, mode: String, cursor: String?) async throws -> FolderMatches {
        try await link().findFiles(session: session, query: query, mode: mode, cursor: cursor)
    }
    public func createFile(name: String, format: String) async throws -> CreatedFile {
        try await editing { try await link().createFile(name: name, format: format) }
    }
    public func files(session: String, path: String, offset: Int) async throws -> SessionFilePage {
        try await link().files(session: session, path: path, offset: offset)
    }
    public func saveFile(session: String, path: String, data: Data, was: FileStamp?) async throws -> FileSaved {
        struct Said: Decodable { let saved: Bool; let why: String?; let size: Int?; let modified: Int64? }
        var p: [String: Any] = ["id": session, "path": path, "data": data.base64EncodedString()]
        if let was { p["was"] = ["size": was.size, "modified": was.modified] }
        // Why it is refused (the folder's own environment may allow no change at its level) is the environment's own sentence.
        let data: Data
        do { data = try await boxCall("session.saveFile", p, link()) }
        catch LinkError.timeout { return .unanswered }
        catch LinkError.rpc(let code, let words, _) where code != -32603 && !words.isEmpty { throw EnvironmentRefused(words: words) }
        let said = try JSONDecoder().decode(Said.self, from: data)
        if said.saved, let size = said.size, let modified = said.modified { return .saved(FileStamp(size: size, modified: modified)) }
        switch said.why {
        case "changed": return .changed
        case "gone": return .gone
        default: throw SessionPanelUnavailable()
        }
    }
    private func editing<T: Sendable>(_ work: () async throws -> T) async throws -> T {
        do { return try await work() }
        catch LinkError.rpc(let code, let words, _) where code != -32603 && code != -32700 && !words.isEmpty {
            throw EnvironmentRefused(words: words)
        }
    }

    public func organize(session: String, edit: SessionEdit) async throws {
        try await editing { try await link().organize(session: session, edit: edit) }
    }
    public func deleteCodingSession(_ id: String, confirmed: Bool) async throws -> [String] {
        guard app == .code, confirmed else { throw SessionEditUnavailable() }
        do { return try await link().deleteCodingSession(id, confirmed: confirmed) }
        catch LinkError.rpc(let code, let words, _) where code != -32603 && !words.isEmpty {
            throw EnvironmentRefused(words: words)
        }
    }
    public func options(session: String) async throws -> SessionOptions { try await link().options(session: session) }
    public func setOption(session: String, _ change: SessionOption) async throws {
        try await editing { try await link().setOption(session: session, change) }
    }

    public func sessions() async throws -> [SessionRow] { try await link().sessions() }

    // MARK: Sending

    public func send(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws {
        try await send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files, wait: false)
    }
    public func send(session: String, text: String, clientMessageId: String, images: [String], files: [String], replyTo: String?, on: HeldBubble?) async throws {
        try await send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files, wait: false, replyTo: replyTo, on: on)
    }
    public func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws {
        let c = try await link()
        do { try await c.react(session: session, message: message, piece: piece, emoji: emoji, words: words) } catch let e as LinkError where e.isNotOffered { throw RepliesNotOffered() }
    }
    public func openPage(session: String, call: String) async throws -> ConnectorPage { try await link().openPage(session: session, call: call) }
    public func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply { try await link().pageMessage(session: session, call: call, message: message, pressed: pressed) }
    public func thread(session: String, message: String) async throws -> MessagePage {
        let c = try await link()
        let p: LinkPage
        do { p = try await c.thread(session: session, message: message) } catch let e as LinkError where e.isNotOffered { throw RepliesNotOffered() }
        return MessagePage(session: p.session, messages: messages(of: p, botSession: true), hasMore: p.hasMore)
    }
    public func sendWaiting(session: String, text: String, clientMessageId: String, images: [String], files: [String]) async throws {
        try await send(session: session, text: text, clientMessageId: clientMessageId, images: images, files: files, wait: true)
    }
    private func send(session: String, text: String, clientMessageId: String, images: [String], files: [String], wait: Bool, replyTo: String? = nil, on: HeldBubble? = nil) async throws {
        let c = try await link()
        // The engine takes an attachment only where its token is in the text (`[Image #n]`, `[File #n]`); the core signs
        // the text as sent, tokens included.
        var body = text
        for n in images.indices where !body.contains("[Image #\(n + 1)]") { body += " [Image #\(n + 1)]" }
        for n in files.indices where !body.contains("[File #\(n + 1)]") { body += " [File #\(n + 1)]" }
        // Attachments without a word.
        if text.isEmpty { body = body.trimmingCharacters(in: .whitespaces) }
        // Never retried here: a timeout may have reached the computer. The person's Retry sends it again under the same
        // client id, which the engine takes as the same message.
        do {
            if let replyTo { _ = try await c.sendReply(session: session, text: body, clientMessageId: clientMessageId, images: images, files: files, to: replyTo, on: on); return }
            _ = try await c.sendMessage(session: session, text: body, clientMessageId: clientMessageId, images: images, files: files, wait: wait)
        } catch LinkError.rpc(_, let words, _) where words == EnvironmentRefused.archivedSession.words {
            throw EnvironmentRefused.archivedSession
        }
    }

    // MARK: The message box

    public func servers(_ id: String) async throws -> ServedPages {
        try JSONDecoder().decode(ServedPages.self, from: try await boxCall("session.servers", ["id": id], link()))
    }
    public func openPage(_ id: String, url: String) async throws -> ViewableTab {
        struct Page: Decodable {
            struct Tab: Decodable {
                struct Owner: Decodable { let kind: String; let session: String? }
                struct Size: Decodable { let width, height: Int }
                let id, title, url, computer: String
                let owner: Owner
                let viewport: Size
                let heldByUser: Bool
            }
            let tab: Tab
        }
        let t = try JSONDecoder().decode(Page.self, from: try await saidWhy("session.openPage", ["id": id, "url": url], link())).tab
        guard t.owner.kind == "session", t.owner.session == id else { throw SessionPanelUnavailable() }
        return ViewableTab(id: t.id, computer: t.computer, owner: .session(id), title: Sealed.visible(t.title), url: Sealed.visible(t.url),
                           width: t.viewport.width, height: t.viewport.height, heldByUser: t.heldByUser)
    }
    public func findSessions(_ query: String) async throws -> SessionMatches {
        try JSONDecoder().decode(SessionMatches.self, from: try await boxCall("session.search", ["query": query, "limit": 50], link()))
    }
    public func earlierSessions(_ query: String, cursor: String?) async throws -> SessionArchive {
        var params = ["query": query]
        if let cursor { params["cursor"] = cursor }
        return try JSONDecoder().decode(SessionArchive.self, from: try await boxCall("archive.list", params, link()))
    }
    public func earlierMessages(_ id: String, cursor: String?) async throws -> ArchivedMessages {
        var params = ["id": id]
        if let cursor { params["cursor"] = cursor }
        return try JSONDecoder().decode(ArchivedMessages.self, from: try await boxCall("archive.history", params, link()))
    }
    public func outsideSessions() async throws -> OutsideSessions {
        try JSONDecoder().decode(OutsideSessions.self, from: try await boxCall("agent.listOutside", [:], link()))
    }
    public func openOutside(_ token: String) async throws -> String {
        struct Answer: Decodable { let session: String }
        return try JSONDecoder().decode(Answer.self, from: try await saidWhy("agent.adoptOutside", ["token": token], link())).session
    }
    public func planUsage(on computer: String?, opened: Bool) async throws -> PlanUsage {
        var params: [String: Any] = [:]
        if let computer { params["computer"] = computer }
        if opened { params["opened"] = true }
        return try JSONDecoder().decode(PlanUsage.self, from: try await boxCall("usage.plans", params, link()))
    }
    public func usageTotals(on computer: String?, from: Int64, to: Int64, group: String, bot: String?) async throws -> UsageTotals {
        var params: [String: Any] = ["from": from, "to": to, "groupBy": group, "timeZone": TimeZone.current.identifier]
        if let computer { params["computer"] = computer }
        if let bot { params["bot"] = bot }
        return try JSONDecoder().decode(UsageTotals.self, from: try await boxCall("usage.summary", params, link()))
    }
    public func usageForSession(on computer: String?, from: Int64, to: Int64, session: String) async throws -> UsageTotals {
        var params: [String: Any] = ["from": from, "to": to, "groupBy": "kind", "session": session]
        if let computer { params["computer"] = computer }
        return try JSONDecoder().decode(UsageTotals.self, from: try await boxCall("usage.summary", params, link()))
    }
    public func usageRows(on computer: String?, from: Int64, to: Int64, cursor: String?) async throws -> CodeUsageRows {
        var params: [String: Any] = ["since": from, "until": to, "limit": 50]
        if let computer { params["computer"] = computer }
        if let cursor { params["cursor"] = cursor }
        return try JSONDecoder().decode(CodeUsageRows.self, from: try await boxCall("usage.rows", params, link()))
    }
    public func beginPrivate(computer: String, model: String?, effort: String?) async throws -> String {
        struct Answer: Decodable { let session: String }
        var params = ["computer": computer]
        if let model { params["model"] = model }
        if let effort { params["effort"] = effort }
        return try JSONDecoder().decode(Answer.self, from: try await saidWhy("agent.startPrivate", params, link())).session
    }
    public func endPrivate(_ id: String) async throws {
        struct Answer: Decodable { let ok: Bool }
        guard try JSONDecoder().decode(Answer.self, from: try await saidWhy("session.closePrivate", ["id": id], link())).ok else {
            throw SessionPanelUnavailable()
        }
        await stopFollowing(session: id)
    }
    public func phoneControls() async throws -> PhoneControls {
        try JSONDecoder().decode(PhoneControls.self, from: try await boxCall("session.phoneFeatures", [:], link()))
    }
    public func context(_ id: String) async throws -> CodeContext {
        try JSONDecoder().decode(CodeContext.self, from: try await boxCall("session.context", ["id": id, "parts": true], link()))
    }
    public func changeWork(_ id: String, _ change: WorkChange) async throws {
        let c = try await link()
        switch change {
        case .many(let on): _ = try await saidWhy("session.setManyAgents", ["id": id, "on": on], c)
        case .style(let name): _ = try await saidWhy("session.setStyle", ["id": id, "style": name], c)
        case .compactAt(let size): _ = try await saidWhy("session.setCompactAt", ["id": id, "size": size.map { $0 as Any } ?? NSNull()], c)
        case .folder(let path): _ = try await saidWhy("session.changeFolder", ["id": id, "folder": path], c)
        }
    }
    public func overviewOrder() async throws -> String {
        struct Fields: Decodable {
            struct Field: Decodable {
                let key: String
                let value: String?
                enum Keys: String, CodingKey { case key, value }
                init(from decoder: Decoder) throws {
                    let c = try decoder.container(keyedBy: Keys.self)
                    key = try c.decode(String.self, forKey: .key)
                    value = try? c.decode(String.self, forKey: .value)
                }
            }
            let settings: [Field]
        }
        let reply = try await boxCall("plugin.settings.get", ["id": "moss/panel"], link())
        guard let field = try JSONDecoder().decode(Fields.self, from: reply).settings.first(where: { $0.key == "sections" }),
              let value = field.value else { throw SessionPanelUnavailable() }
        return value
    }
    public func saveOverviewOrder(_ order: String) async throws {
        struct Answer: Decodable { let applied: Bool }
        let reply = try await saidWhy("plugin.settings.set", ["id": "moss/panel", "key": "sections", "value": order, "noSecret": true], link())
        guard try JSONDecoder().decode(Answer.self, from: reply).applied else { throw SessionPanelUnavailable() }
    }
    public func voiceReady() async throws -> Bool {
        struct Ready: Decodable { let on, available: Bool }
        guard let c = conn, c.state() == .up else { return false }
        let r = try JSONDecoder().decode(Ready.self, from: try await boxCall("talk.phoneReady", [:], c))
        return c === conn && r.on && r.available
    }

    public func startVoice(_ session: String) async throws -> String {
        struct Began: Decodable { let id: String; let rate: Int }
        guard let c = conn, c.state() == .up else { throw SessionPanelUnavailable() }
        let r = try JSONDecoder().decode(Began.self, from: try await boxCall("talk.phoneOpen", ["session": session], c))
        guard c === conn, r.rate == VoiceAudio.rate, !Task.isCancelled else {
            _ = try? await boxCall("talk.phoneEnd", ["id": r.id], c)
            throw CancellationError()
        }
        voiceID = r.id
        return r.id
    }
    public func writeVoice(_ id: String, pcm: Data) async throws {
        guard id == voiceID, let c = conn, c.state() == .up, VoiceAudio.accepts(pcm) else { throw SessionPanelUnavailable() }
        _ = try await boxCall("talk.phoneWrite", ["id": id, "pcm": pcm.base64EncodedString()], c)
    }
    public func readVoice(_ id: String) async throws -> VoiceAudio {
        guard id == voiceID, let c = conn, c.state() == .up else { throw SessionPanelUnavailable() }
        let frame = try JSONDecoder().decode(VoiceAudio.self, from: try await boxCall("talk.phoneRead", ["id": id], c))
        guard c === conn, voiceID == id, frame.pcm.map(VoiceAudio.accepts) != false else { throw SessionPanelUnavailable() }
        return frame
    }
    public func endVoice(_ id: String) async {
        guard id == voiceID else { return }
        voiceID = nil
        if let c = conn, c.state() == .up { _ = try? await boxCall("talk.phoneEnd", ["id": id], c) }
    }

    public func codeSchedules() async throws -> CodeSchedules {
        try JSONDecoder().decode(CodeSchedules.self, from: try await boxCall("coderoutines.list", [:], link()))
    }
    public func codeSchedule(_ row: CodeSchedule) async throws -> CodeSchedulePage {
        let data = try await boxCall("coderoutines.get", ["computer": row.computer, "id": row.id], link())
        return try JSONDecoder().decode(CodeSchedulePage.self, from: data)
    }
    public func saveSchedule(_ draft: CodeScheduleDraft, editing: CodeSchedulePage?) async throws -> CodeSchedule {
        struct Saved: Decodable { let routine: CodeSchedule }
        let c = try await link()
        guard let p = try JSONSerialization.jsonObject(with: draft.request(editing: editing)) as? [String: Any] else { throw SessionPanelUnavailable() }
        let data: Data
        do { data = try await boxCall(editing == nil ? "coderoutines.create" : "coderoutines.edit", p, c) }
        catch LinkError.rpc(let code, let words, _) where code != -32603 && !words.isEmpty { throw EnvironmentRefused(words: words) }
        return try JSONDecoder().decode(Saved.self, from: data).routine
    }
    public func scheduleAction(_ row: CodeSchedule, _ action: ScheduleAction) async throws -> String? {
        let c = try await link()
        var params: [String: Any] = ["computer": row.computer, "id": row.id]
        switch action {
        case .pause(let paused):
            params["patch"] = ["paused": paused]
            _ = try await saidWhy("coderoutines.edit", params, c)
        case .run:
            struct Result: Decodable { let session: String }
            return try JSONDecoder().decode(Result.self, from: try await saidWhy("coderoutines.runNow", params, c)).session
        case .remove: _ = try await saidWhy("coderoutines.delete", params, c)
        case .stop: _ = try await saidWhy("coderoutines.stop", params, c)
        case .open(let session):
            _ = try await saidWhy("coderoutines.openRun", ["computer": row.computer, "session": session], c)
            return session
        }
        return nil
    }

    public func codeProjects() async throws -> ProjectList {
        try JSONDecoder().decode(ProjectList.self, from: try await boxCall("projects.list", [:], link()))
    }
    public func codeProject(_ id: String) async throws -> ProjectPage {
        try JSONDecoder().decode(ProjectPage.self, from: try await boxCall("projects.get", ["id": id], link()))
    }
    public func editProject(_ original: ProjectInfo, to updated: ProjectInfo) async throws {
        let c = try await link()
        guard let params = try JSONSerialization.jsonObject(with: updated.patch(from: original)) as? [String: Any] else { throw SessionPanelUnavailable() }
        _ = try await saidWhy("projects.edit", params, c)
    }
    public func openMember(_ id: String, session: String) async throws {
        _ = try await saidWhy("projects.openSession", ["project": id, "session": session], link())
    }
    public func moveMember(_ session: String, to project: String?) async throws {
        let c = try await link()
        _ = try await saidWhy("projects.moveSession", ["session": session, "project": project.map { $0 as Any } ?? NSNull()], c)
    }
    public func tellMembers(_ id: String, words: String, message: String) async throws -> ProjectDelivery {
        let data = try await saidWhy("projects.tell", ["id": id, "text": words, "clientMessageId": message], link())
        return try JSONDecoder().decode(ProjectDelivery.self, from: data)
    }
    public func instructionFolders() async throws -> AgentInstructions {
        try JSONDecoder().decode(AgentInstructions.self, from: try await boxCall("coding.list", [:], link()))
    }
    public func instructionText(project: String?, note: String?) async throws -> String {
        struct Answer: Decodable { let text: String }
        let c = try await link()
        var params: [String: Any] = [:]
        if let project { params["project"] = project }
        if let note { params["note"] = note }
        return try JSONDecoder().decode(Answer.self, from: try await boxCall("coding.get", params, c)).text
    }
    public func saveInstructions(project: String?, note: String?, text: String?) async throws {
        let c = try await link()
        var params: [String: Any] = ["text": text.map { $0 as Any } ?? NSNull()]
        if let project { params["project"] = project }
        if let note { params["note"] = note }
        _ = try await saidWhy("coding.set", params, c)
    }

    public func nextMessages(_ id: String) async throws -> [String] {
        struct Setting: Decodable { let key: String; let value: Bool? }
        struct Panel: Decodable { let settings: [Setting] }
        struct Next: Decodable { let messages: [String] }
        let c = try await link()
        let preferences = try await boxCall("plugin.settings.get", ["id": "moss/composer"], c)
        guard try JSONDecoder().decode(Panel.self, from: preferences).settings.first(where: { $0.key == "nextMessages" })?.value == true else { return [] }
        try Task.checkCancellation()
        let answer = try await boxCall("session.nextMessages", ["id": id], c)
        return try JSONDecoder().decode(Next.self, from: answer).messages
    }

    public func toolPictures(_ id: String, call: String, after: Int64) async throws -> ToolPictures {
        let c = try await link()
        let data = try await boxCall("session.toolPreview", ["id": id, "call": call, "after": after], c)
        return try JSONDecoder().decode(ToolPictures.self, from: data)
    }

    /// Use a separate cursor. Opening an export must not move the conversation's scrollback or attach a new session.
    public func exportMessages(_ id: String) async throws -> [ChatMessage] {
        let c = try await link()
        var before: Int64?
        var pages: [[ChatMessage]] = []
        while true {
            try Task.checkCancellation()
            let p = try await c.history(session: id, beforeSeq: before, limit: 100)
            guard p.session == id, conn === c else { throw SessionPanelUnavailable() }
            pages.append(messages(of: p, botSession: false).filter { $0.step != nil || [.user, .bot, .agent].contains($0.role) })
            if !p.hasMore { return pages.reversed().flatMap { $0 } }
            guard let first = p.items.map(\.seq).filter({ !EarlierShown.isShown($0) }).min(),
                  let previous = Int64(exactly: first), previous < (before ?? Int64.max) else { throw SessionPanelUnavailable() }
            before = previous
        }
    }
    public func simulators(_ id: String) async throws -> SimulatorList {
        try JSONDecoder().decode(SimulatorList.self, from: try await boxCall("session.simulators", ["id": id], link()))
    }
    public func watchSimulator(_ id: String, udid: String) async throws -> String {
        struct Answer: Decodable { let watch: String }
        guard let c = conn, c.state() == .up else { throw SessionPanelUnavailable() }
        let data = try await boxCall("session.watchSimulator", ["id": id, "udid": udid], c)
        let watch = try JSONDecoder().decode(Answer.self, from: data).watch
        guard c === conn, !Task.isCancelled else {
            _ = try? await boxCall("session.stopSimulator", ["watch": watch], c)
            throw CancellationError()
        }
        return watch
    }
    public func simulatorFrames(_ watch: String) async throws -> SimulatorStreamPart {
        guard let c = conn, c.state() == .up else { throw SessionPanelUnavailable() }
        return try JSONDecoder().decode(SimulatorStreamPart.self, from: try await boxCall("session.simulatorFrames", ["watch": watch], c))
    }
    public func stopSimulator(_ watch: String) async {
        if let c = conn, c.state() == .up { _ = try? await boxCall("session.stopSimulator", ["watch": watch], c) }
    }
    public func turnChanges(_ id: String, calls: [String]) async throws -> TurnChanges {
        let c = try await link()
        return try JSONDecoder().decode(TurnChanges.self, from: try await boxCall("session.turnChanges", ["id": id, "calls": calls], c))
    }
    public func work(_ id: String) async throws -> SessionWork {
        try JSONDecoder().decode(SessionWork.self, from: try await boxCall("session.tasks", ["id": id], link()))
    }
    public func taskPrint(_ id: String, task: String) async throws -> TaskPrint {
        try JSONDecoder().decode(TaskPrint.self, from: try await boxCall("session.taskOutput", ["id": id, "task": task], link()))
    }
    public func taskSteps(_ id: String, task: String) async throws -> TaskSteps {
        try JSONDecoder().decode(TaskSteps.self, from: try await boxCall("session.taskSteps", ["id": id, "task": task, "limit": 200], link()))
    }
    public func labels(_ id: String, of: [String], make: Bool) async throws -> WorkLabels {
        var params: [String: Any] = ["id": id, "of": of]
        if make { params["make"] = true }
        let c = try await link()
        return try JSONDecoder().decode(WorkLabels.self, from: try await boxCall("session.labels", params, c))
    }
    public func stopTask(_ id: String, task: String?) async throws -> Int {
        struct Answer: Decodable { let stopped: Int }
        let c = try await link()
        var params = ["id": id]
        if let task { params["task"] = task }
        return try JSONDecoder().decode(Answer.self, from: try await saidWhy("session.stopTask", params, c)).stopped
    }
    public func clearTasks(_ id: String) async throws {
        _ = try await saidWhy("session.clearTasks", ["id": id], link())
    }
    public func retryFailedTurn(_ id: String) async throws -> Int64 {
        struct Sent: Decodable { let seq: Int64 }
        return try JSONDecoder().decode(Sent.self, from: try await saidWhy("session.resend", ["session": id], link())).seq
    }
    public func answerProposal(_ id: String, proposal: String, start: Bool) async throws -> String? {
        struct Answer: Decodable { let session: String? }
        return try JSONDecoder().decode(Answer.self, from: try await saidWhy("session.answerProposal", ["id": id, "proposal": proposal, "start": start], link())).session
    }
    public func putAway(_ id: String, card: String) async throws {
        _ = try await saidWhy("session.putAway", ["id": id, "card": card], link())
    }
    public func outputs(_ id: String) async throws -> SessionOutputs {
        try JSONDecoder().decode(SessionOutputs.self, from: try await boxCall("session.outputs", ["id": id, "limit": 100], link()))
    }
    public func pins(_ id: String) async throws -> AnswerPins {
        try JSONDecoder().decode(AnswerPins.self, from: try await boxCall("session.pins", ["id": id], link()))
    }
    public func pin(_ id: String, seq: Int64, on: Bool) async throws {
        _ = try await saidWhy("session.pin", ["id": id, "seq": seq, "on": on], link())
    }

    private func boxCall(_ method: String, _ params: [String: Any], _ c: ConnectionLink) async throws -> Data {
        let body = String(decoding: try JSONSerialization.data(withJSONObject: params), as: UTF8.self)
        do { return Data(try await c.hostCall(method: method, params: body).utf8) } catch let e as LinkError where e.isNotOffered { throw MessageBoxNotOffered() }
    }

    /// As `boxCall`, for what a person presses in a session's repository: why it wasn't done is the environment's own sentence, where it sends one.
    private func saidWhy(_ method: String, _ params: [String: Any], _ c: ConnectionLink) async throws -> Data {
        do { return try await boxCall(method, params, c) }
        catch LinkError.rpc(let code, let words, let data) {
            if words.isEmpty || code == -32602 { throw LinkError.rpc(code: code, words: words, dataJSON: data) }
            throw EnvironmentRefused(words: words)
        } catch LinkError.refused(let words) where !words.isEmpty { throw EnvironmentRefused(words: words) }
    }

    public func messageBox(session: String) async throws -> MessageBox {
        struct Context: Decodable { let used: Double? }
        let c = try await link()
        var box = try JSONDecoder().decode(MessageBox.self, from: try await boxCall("session.offers", ["id": session], c))
        // Only for the hint that there is little room left: without it the box is whole.
        if box.compacts, let full = try? await boxCall("session.context", ["id": session], c) { box.used = (try? JSONDecoder().decode(Context?.self, from: full))??.used }
        return box
    }

    @discardableResult
    public func act(session: String, _ act: BoxAct) async throws -> String? {
        struct Answer: Decodable { let text: String?; let id: String? }
        let c = try await link()
        // A side chat, a version or a new session whose answer never came is looked for among the session's own: never begun twice.
        let makes = switch act { case .sideChat, .anew, .branch: true; default: false }
        @Sendable func ours(_ row: SessionRow) -> Bool {
            switch act {
            case .sideChat: row.sideOf == session
            case .anew: row.version?.from == session
            case .branch: row.branchOf == session && row.version == nil
            default: false
            }
        }
        func beside() async throws -> [String] { try await c.sessions().filter(ours).map(\.id) }
        let before = makes ? try await beside() : []
        let method: String, more: [String: Any]
        switch act {
        case .takeBack(let seq): (method, more) = ("session.takeBack", ["seq": seq])
        case .sendNow(let seq): (method, more) = ("session.sendWaiting", ["seq": seq])
        case .compact: (method, more) = ("session.compact", [:])
        case .sideChat: (method, more) = ("session.sideChat", [:])
        case .anew(let seq): (method, more) = ("session.branch", ["place": "folder", "instead": seq])
        case .branch(let seq?, let place): (method, more) = ("session.branch", ["place": place.rawValue, "seq": seq])
        case .branch(nil, let place): (method, more) = ("session.branch", ["place": place.rawValue])
        case .folder(let path, let on): (method, more) = (on ? "session.addFolder" : "session.removeFolder", ["folder": path])
        }
        let data: Data
        do { data = try await boxCall(method, more.merging(["id": session]) { $1 }, c) }
        catch let e as MessageBoxNotOffered { if case .folder = act { throw EnvironmentRefused(words: "Update MOSS on your environment to change folders from here.") }; throw e }
        catch LinkError.rpc(let code, let words, let data) {
            // Why not, in that environment's own words.
            switch act {
            case .takeBack where words.contains("isn't waiting any more"), .sendNow where words.contains("isn't waiting any more"): throw MessageNotWaiting()
            case .folder where !words.isEmpty, .branch where !words.isEmpty, .sideChat where !words.isEmpty: throw EnvironmentRefused(words: words)
            case .takeBack where !words.isEmpty && code != -32603, .sendNow where !words.isEmpty && code != -32603, .compact where !words.isEmpty && code != -32603: throw EnvironmentRefused(words: words)
            default: break
            }
            throw LinkError.rpc(code: code, words: words, dataJSON: data)
        }
        catch LinkError.timeout(let why) {
            // A conversation is made short in its own time, longer than a call waits: it goes on there.
            if act == .compact { return nil }
            let made = makes ? try await beside().filter { !before.contains($0) } : []
            if made.count == 1 { return made[0] }
            throw LinkError.timeout(why)
        }
        let answer = try JSONDecoder().decode(Answer.self, from: data)
        return answer.text ?? answer.id
    }

    public func stop(session: String) async throws { try await editing { try await link().stop(session: session) } }

    // MARK: Moving a session to another environment

    private func moveCall(_ method: String, _ params: [String: Any]) async throws -> Data {
        let c = try await link()
        let body = String(decoding: try JSONSerialization.data(withJSONObject: params), as: UTF8.self)
        do { return Data(try await c.hostCall(method: method, params: body).utf8) }
        catch let e as LinkError where e.isNotOffered { throw EnvironmentRefused(words: "Update MOSS on your environment to move it from here.") }
        catch LinkError.rpc(_, let words, _) where !words.isEmpty { throw EnvironmentRefused(words: words) }
    }
    public func moveStand(session: String) async throws -> MoveStand? {
        try JSONDecoder().decode(MoveStand?.self, from: try await moveCall("session.moveStatus", ["id": session]))
    }
    @discardableResult
    public func move(session: String, _ act: MoveAct) async throws -> String? {
        struct Made: Decodable { let id: String }
        switch act {
        case .begin(let to, let asks): _ = try await moveCall("session.move", ["id": session, "computer": to].merging(asks ? [:] : ["ask": false]) { $1 })
        case .go(let take): _ = try await moveCall("session.moveGo", ["id": session, "take": take])
        case .stop: _ = try await moveCall("session.moveStop", ["id": session])
        case .copy: return try JSONDecoder().decode(Made.self, from: try await moveCall("session.moveCopy", ["id": session])).id
        }
        return nil
    }

    // MARK: Cards

    /// The pending cards, each as the core issued it on this connection: a card `card.list` names that the shelf
    /// doesn't hold is fetched through the core (which checks it), and one no longer listed leaves the shelf.
    public func cards() async throws -> [Card] {
        let c = try await link()
        let ids = try await notOfferedMapped("card.list") { try await c.pendingCardIDs() }
        let listed = Set(ids)
        for held in shelf.order where !listed.contains(held) { shelf.resolve(held) }
        for id in ids where shelf.held[id] == nil {
            if let s = try? await c.fetchCard(id) { shelf.issue(s) }
        }
        return shelf.cards
    }

    /// The cards read again from the engine's list (after events were missed): each one no longer pending is resolved on the
    /// screens, and each new one is drawn. One held already is read again too: its environment may have gone or come back meanwhile.
    private func cardsAgain() async {
        let held = shelf.held, before = Set(shelf.order)
        guard let now = try? await cards() else { return }
        let listed = Set(now.map(\.id))
        for id in before.subtracting(listed).sorted() { emit(.cardResolved(id: id)) }
        for card in now where !before.contains(card.id) { emit(.cardRequested(card)) }
        guard let c = try? await link() else { return }
        for card in now {
            guard let old = held[card.id], let s = try? await c.fetchCard(card.id), shelf.held[card.id]?.shown === old.shown, s.card != old.card else { continue }
            emit(.cardRequested(shelf.issue(s)))
        }
    }

    public func answer(card: Card, option: CardOption, children: [String]) async throws {
        // A broken card is only ever refused.
        guard card.broken == nil || option.kind == .deny else { throw CardAnswerError.notShownWhole }
        // Only the core's own issue of exactly the card on screen is signed; nothing is fetched in between.
        guard let shown = shelf.shown(for: card), card.options.contains(option) else { throw CardNotShown() }
        // Only checkboxes the drawn card has (the core checks them against its own copy too, and signs them).
        guard children.allSatisfy({ id in (card.children ?? []).contains { $0.id == id } }) else { throw CardNotShown() }
        let c = try await link()
        let r: (accepted: Bool, reason: String?)
        do {
            r = try await c.answer(shown, option: option.id, children: children)
        } catch LinkError.timeout(let t) {
            // A timeout after the answer began going out may have reached the computer: it is read back, never sent
            // again by itself. Settled with the option this phone sent: taken. Settled any other way: answered elsewhere.
            // Still pending: the timeout stands, and the card stays for the person to try again.
            guard let back = try? await c.cardOutcome(id: card.id), back.outcome != nil else { throw LinkError.timeout(t) }
            shelf.resolve(card.id, ifStill: shown)
            if back.option == option.id { return }
            throw card.expiresAt <= now() ? CardAnswerError.expired : CardAnswerError.answeredElsewhere
        } catch LinkError.refused(let why) {
            // The core refused to sign: the card is no longer pending, or it is not this connection's issue.
            shelf.resolve(card.id, ifStill: shown)
            throw why.localizedCaseInsensitiveContains("pending") ? CardAnswerError.answeredElsewhere : CardAnswerError.refused(why)
        }
        // A newer issue of the same id that landed while this answer was out is kept (it is the card on screen now).
        shelf.resolve(card.id, ifStill: shown)
        if r.accepted { return }
        throw Self.answerError(r.reason, expired: card.expiresAt <= now())
    }

    /// The engine's reason for not taking an answer (`card-methods.ts`'s REASONS), as the screens tell them apart.
    static func answerError(_ reason: String?, expired: Bool) -> CardAnswerError {
        let r = reason ?? ""
        if r.contains("already answered") || r.contains("no such card") { return expired ? .expired : .answeredElsewhere }
        if r.contains("changed since it was shown") { return .changed }
        return .refused(r.isEmpty ? "it gave no reason" : r)
    }

    /// A card belongs to the bot or session that raised it: MOSS shows bots' cards, MOSS Code the others', and both show
    /// a card that is neither's (a device or a computer change), the first answer winning (item 91).
    public func shows(_ card: Card, in app: MossPhoneKit.PhoneApp) async -> Bool {
        // Whose it is, as the core read it from the card it issued.
        let issued = shelf.held[card.id]?.shown
        if (issued?.bot ?? card.bot) != nil { return app == .moss }
        if let s = issued?.session ?? card.session { return (botOfSession[s] != nil) == (app == .moss) }
        return true
    }

    // MARK: Starting a session

    public func backends(on place: String?) async throws -> [AgentBackend] { try await link().backends(computer: place) }
    public func startOptions(backend: String, on place: String?) async throws -> BackendOptions { try await link().startOptions(backend: backend, computer: place ?? computer?.name) }
    public func recentStart() async throws -> RecentStart { try await link().recentStart() }
    public func finishProject(session: String) async throws {
        try await editing { try await link().finishProject(session: session) }
    }

    public func startDirectory(on computer: String, root: String?) async throws -> StartDirectory {
        var params = ["computer": computer]
        if let root { params["root"] = root }
        return try JSONDecoder().decode(StartDirectory.self, from: try await boxCall("agent.folders", params, link()))
    }
    public func repositories(on computer: String, refresh: Bool) async throws -> StartRepositories {
        try JSONDecoder().decode(StartRepositories.self, from: try await boxCall("agent.repositories", ["computer": computer, "refresh": refresh], link()))
    }
    public func clone(on computer: String, repo: String) async throws -> String {
        struct Answer: Decodable { let clone: String }
        return try JSONDecoder().decode(Answer.self, from: try await saidWhy("agent.clone", ["computer": computer, "repo": repo], link())).clone
    }
    public func cloneStatus(on computer: String, id: String) async throws -> RepositoryClone {
        try JSONDecoder().decode(RepositoryClone.self, from: try await boxCall("agent.cloneStatus", ["computer": computer, "clone": id], link()))
    }
    public func stopClone(on computer: String, id: String) async throws {
        _ = try await saidWhy("agent.cloneStop", ["computer": computer, "clone": id], link())
    }
    public func startSession(_ request: StartRequest) async throws -> String {
        var r = request
        // The screens may leave the computer to the client: the one this phone is linked to.
        if r.computer.isEmpty { r.computer = computer?.name ?? "" }
        let c = try await link()
        // An earlier start of the same folder whose answer never came: looked for first, never a second session blindly.
        if let i = unsureStarts.firstIndex(where: { $0.request.computer == r.computer && $0.request.root == r.root && $0.request.backend == r.backend && $0.request.projectName == r.projectName && $0.request.chat == r.chat && $0.request.worktree == r.worktree && $0.request.base == r.base }) {
            let u = unsureStarts[i]
            let rows = try await c.sessions()
            // By what it is, not by its place: while the list was read, another call may have taken it, or another environment emptied them all.
            unsureStarts.removeAll { $0.request == u.request && $0.at == u.at }
            if let made = Self.started(u.request, in: rows, before: u.before, since: u.at) { return made }
        }
        // What exists before, to tell a session this start made from one already there; unknown when the list can't be read.
        let before: Set<String>? = (try? await c.sessions()).map { Set($0.map(\.id)) }
        let at = now()
        do { return try await c.startSession(r) } catch LinkError.rpc(let code, let words, let data) {
            // The same code covers different fields. A refusal of a model or effort says nothing about folders.
            if code != -32603, code != -32700, !words.isEmpty { throw EnvironmentRefused(words: words) }
            if code == -32602, !r.chat { throw StartError.folderRefused }
            throw LinkError.rpc(code: code, words: words, dataJSON: data)
        } catch LinkError.timeout {
            // It may have reached the computer: read back by folder, agent and time before anything else is started. With no
            // list from before, an existing session can't be told from a new one: nothing is adopted, the person checks.
            guard let before else { throw MayHaveReached() }
            if let rows = try? await c.sessions(), let made = Self.started(r, in: rows, before: before, since: at) { return made }
            unsureStarts.append((r, before, at))
            throw MayHaveReached()
        }
    }
    /// A session this request made: new since `before`, in its folder with its agent, started at or after the call (a minute's skew).
    static func started(_ r: StartRequest, in rows: [SessionRow], before: Set<String>, since: Int64) -> String? {
        rows.first { row in
            guard row.sideOf == nil, !before.contains(row.id), row.computer == r.computer, row.chat == r.chat, r.chat || row.root == r.root,
                  row.backend == r.backend, row.startedAt >= since - 60_000 else { return false }
            if let name = r.projectName { return row.isProjectLead && row.codingProject?.name == name }
            return row.codingProject == nil
        }?.id
    }

    // MARK: Composer

    /// `session.composerOffers`. An engine that doesn't offer it to a phone yet gets what its other doors give: for a
    /// coding session the models it may switch to; no pictures or files (their doors came with it).
    public func composerOffers(session: String, kind: ConversationKind) async throws -> ComposerOffers {
        let c = try await link()
        do {
            let o = try await c.composerOffers(session: session)
            offers[session] = o
            return o
        } catch let e as LinkError where e.isNotOffered {
            offers[session] = nil
            guard kind == .codingSession else { return ComposerOffers() }
            let models = try await c.models(session: session).models
            let row = try? await c.sessions().first { $0.id == session }
            return ComposerOffers(efforts: models.first { $0.id == row?.model }?.efforts ?? [], models: models, model: row?.model)
        }
    }
    /// `session.setIcon`: the person's icon for a session, `nil` to clear it. The change comes back to every device as the
    /// session's own `sessionChanged`. A computer whose engine doesn't offer it (an older one) can't keep icons.
    public func setSessionIcon(session: String, icon: String?) async throws {
        let c = try await link()
        do { try await c.setSessionIcon(session: session, icon: icon) } catch let e as LinkError where e.isNotOffered { throw IconsNotKept() }
    }
    /// `session.setLevel`: the session's approval level. An engine that does not let a phone call it (an older one) is refused, which
    /// reads as `LevelNotOffered`: the screen says so plainly.
    public func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> LevelChange {
        let c = try await link()
        return try await editing {
            do { return LevelChange(appliesWhenTurnEnds: try await c.setSessionLevel(session: session, level: level, confirmed: confirmed)) }
            catch let e as LinkError where e.isNotOffered { throw LevelNotOffered() }
        }
    }
    public func setMode(session: String, option: String, mode: String) async throws {
        let c = try await link()
        try await editing { try await c.setMode(session: session, option: option, mode: mode) }
    }
    public func setModel(session: String, model: String?, effort: String?) async throws {
        let c = try await link()
        // `session.setModel` always names the model: an effort alone keeps the session's model now.
        var m = model
        if m == nil { m = try await c.sessions().first { $0.id == session }?.model }
        guard let m else { throw NotAvailableYet("session.setModel") }
        try await editing { try await c.setModel(session: session, model: m, effort: effort) }
    }

    /// A picture for the next message (`session.stagePicture`, in chunks, through the core).
    public func stageImage(session: String, data: Data) async throws -> String {
        guard offers[session]?.pictures == true else { throw NotAvailableYet("session.stagePicture") }
        return try await link().stageImage(session: session, mediaType: Self.mediaType(data), data: data)
    }
    static func mediaType(_ d: Data) -> String {
        if d.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
        if d.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if d.starts(with: [0x47, 0x49, 0x46]) { return "image/gif" }
        if d.count > 12, d[d.startIndex + 8..<d.startIndex + 12] == Data("WEBP".utf8) { return "image/webp" }
        if d.count > 12, d[d.startIndex + 4..<d.startIndex + 8] == Data("ftyp".utf8) { return "image/heic" }
        return "image/jpeg"
    }

    public func stageFile(session: String, name: String, data: Data) async throws -> StagedFile {
        guard let o = offers[session], o.files else { throw NotAvailableYet("session.stageFile") }
        let limit = o.fileLimit ?? StagingLimits.maxFileBytes, most = o.maxFiles ?? StagingLimits.maxFilesPerMessage
        if Int64(data.count) > limit { throw FileTooLarge(limit: limit) }
        _ = most   // a message's count is the conversation's (its staged chips) and the engine's
        let r = try await link().stageFile(session: session, name: name, data: data)
        return StagedFile(path: r.path, name: r.name, size: Int64(data.count))
    }

    public func filePiece(_ at: FileAt, offset: Int64) async throws -> FilePiece { try await fileWords { try await link().filePiece(at, offset: offset) } }
    public func libraryPreview(_ id: String) async throws -> Data? { try await link().libraryPreview(id) }
    public func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage { try await link().library(ask, cursor: cursor) }
    public func librarySpace() async throws -> LibrarySpace { try await link().librarySpace() }
    public func memory(bot: String) async throws -> [BotMemoryFile] { try await link().memory(bot: bot) }
    public func memoryText(bot: String, path: String) async throws -> String { try await link().memoryText(bot: bot, path: path) }
    public func removeFromLibrary(_ files: [String]) async throws { try await editing { try await link().removeFromLibrary(files) } }
    /// Why an environment doesn't give a file, in its own words: it is off, too large, or not there any more.
    private func fileWords(_ body: () async throws -> FilePiece) async throws -> FilePiece {
        do { return try await notOfferedMapped("session.replyFile", body) }
        catch LinkError.rpc(let code, let words, let data) {
            if words.isEmpty || code == -32602 { throw LinkError.rpc(code: code, words: words, dataJSON: data) }
            throw EnvironmentRefused(words: words)
        } catch LinkError.refused(let words) { throw EnvironmentRefused(words: words) }
    }

    public func keptFiles(_ ids: [String]) async throws -> [KeptFile] { try await link().libraryFiles(ids) }

    public func newBotOptions() async throws -> NewBotOptions { try await link().models(session: nil) }
    public func createBot(name: String, model: String?, instructions: String?) async throws -> Bot {
        let c = try await link()
        // An earlier make of this exact bot whose answer never came: looked for first, never a second bot blindly.
        if let i = unsureBots.firstIndex(where: { $0.name == name && $0.model == model }) {
            let u = unsureBots[i]
            let bots = try await c.bots()
            // By what it is, not by its place: while the list was read, another call may have taken it, or another environment emptied them all.
            unsureBots.removeAll { $0.name == u.name && $0.model == u.model && $0.before == u.before }
            if let made = Self.made(name: name, model: model, in: bots, before: u.before) {
                botOfSession[made.mainSession] = made
                // Its words were changed before this try: the bot that was made gets them.
                if u.instructions != instructions { _ = try? await host(HostRequest.setInstructions(made.id, instructions ?? "")) }
                return made
            }
        }
        // What exists before, to tell the bot this make made from one already there; unknown when the list can't be read.
        let before: Set<String>? = (try? await c.bots()).map { Set($0.map(\.id)) }
        do {
            let b = try await c.createBot(name: name, model: model, instructions: instructions)
            botOfSession[b.mainSession] = b
            return b
        } catch LinkError.timeout {
            // It may have reached the computer: read back by exact name and model before another is made. With no list from
            // before, an existing bot of that name can't be told from a new one: nothing is adopted, the person checks.
            guard let before else { throw MayHaveReached() }
            if let bots = try? await c.bots(), let made = Self.made(name: name, model: model, in: bots, before: before) { botOfSession[made.mainSession] = made; return made }
            unsureBots.append((name, model, instructions, before))
            throw MayHaveReached()
        } catch let e as LinkError where e.isNotOffered {
            throw NotAvailableYet("bot.create")
        } catch LinkError.rpc(_, let words, _) {
            // The engine refused (its daily limit for a phone, a name it won't take): shown in its own words, cleaned by the core.
            throw BotCreateRefused(message: words)
        }
    }
    /// The bot this make made: new since `before`, with exactly this name, and this model when one was asked for.
    static func made(name: String, model: String?, in bots: [Bot], before: Set<String>) -> Bot? {
        bots.first { !before.contains($0.id) && $0.name == name && (model == nil || $0.model == model) }
    }
    public func runCommand(session: String, command: String) async throws { try await editing { try await link().runCommand(name: command) } }

    public func watchableTabs(on: String?) async throws -> [ViewableTab] {
        try await notOfferedMapped("browser.watchable") { try await link().watchable(on: on) }
    }
    public func tabPicture(id: String, after: UInt64?, on: String?) async throws -> TabPicture? {
        struct Answer: Decodable { struct Image: Decodable { let number: UInt64; let data: Data }; let image: Image?; let loading: Bool? }
        var params: [String: Any] = ["id": id]
        if let after { params["after"] = after }
        if let on { params["computer"] = on }
        let body = String(decoding: try JSONSerialization.data(withJSONObject: params), as: UTF8.self)
        do {
            let answer = try JSONDecoder().decode(Answer.self, from: Data(try await link().hostCall(method: "browser.picture", params: body).utf8))
            if answer.image == nil, answer.loading == true { throw TabPageLoading() }
            return answer.image.map { TabPicture(number: $0.number, jpeg: $0.data) }
        } catch LinkError.rpc(let code, _, _) where code == -32004 { throw TabGone() }
        // An engine that has no such call, or that says so of another environment. Anything else (out of reach, a slip) passes: it is asked again.
        catch LinkError.rpc(let code, _, _) where [-32601, -32600, -32602, -32010, -32001].contains(code) { throw TabPicturesNotOffered() }
    }
    public func watchTab(id: String, on: String?) async throws -> TabWatching {
        try await notOfferedMapped("browser.stream") { try await link().watchTab(id: id, maxKbps: nil, on: on) }
    }
    public func pointAt(tab: String, on: String?) async throws -> PageReading {
        struct Part: Decodable { let x, y, width, height: Double; let kind, name: String }
        struct Picture: Decodable { let data: Data }
        struct Page: Decodable { let title, url: String; let width, height: Double; let parts: [Part]; let picture: Picture }
        let page = try JSONDecoder().decode(Page.self, from: try await boxCall("browser.point", on.map { ["id": tab, "computer": $0] } ?? ["id": tab], link()))
        guard page.width > 0, page.height > 0 else { throw SessionPanelUnavailable() }
        return PageReading(title: page.title, url: page.url, size: CGSize(width: page.width, height: page.height),
                           parts: page.parts.map { PagePart(at: CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height), kind: $0.kind, name: $0.name) }, picture: page.picture.data)
    }
    public func pointed(tab: String, at choice: PageChoice, on: String?) async throws -> PartWords {
        struct Said: Decodable { let words, place: String }
        var p: [String: Any] = ["id": tab]
        if let on { p["computer"] = on }
        switch choice {
        case .part(let index): p["of"] = index
        case .area(let at): p["of"] = ["x": at.minX, "y": at.minY, "width": at.width, "height": at.height]
        }
        do {
            let said = try JSONDecoder().decode(Said.self, from: try await boxCall("browser.point", p, link()))
            return PartWords(words: said.words, place: said.place)
        } catch LinkError.rpc(_, let words, _) where words.contains("The page has changed.") { throw PageChanged() }
    }
    public func showPage(tab: String, stream: String, as device: PageDevice?, on: String?) async throws {
        var p: [String: Any] = ["id": tab, "stream": stream]
        if let on { p["computer"] = on }
        if let device { p["device"] = ["kind": device.kind.rawValue, "width": device.width, "height": device.height] as [String: Any] }
        _ = try await saidWhy("browser.device", p, link())
    }
    public func botScreen(bot: String, after: UInt64?, on: String?) async throws -> BotScreenNow? {
        try await screenMapped { try await link().botScreen(bot: bot, after: after, on: on) }
    }
    public func giveBackScreen(_ worker: ScreenWorker, on: String?) async throws { try await screenMapped { try await link().giveBackScreen(worker, on: on) } }
    public func screenWorks() async throws -> [ScreenWork] { try await screenMapped { try await link().screenWorks() } }
    public func screenWork(_ worker: ScreenWorker, after: UInt64?, on: String?) async throws -> (now: ScreenWork, picture: ScreenPicture?)? {
        try await screenMapped { try await link().screenWork(worker, after: after, on: on) }
    }
    public func computerDisplays(on: String?) async throws -> ComputerDisplays {
        try await screenMapped { try await link().screenDisplays(on: on) }
    }
    public func watchScreen(display: UInt32, codecs: [ScreenCodec], on: String?) async throws -> ScreenWatching {
        try await screenMapped { try await link().watchScreen(display: display, maxKbps: nil, codecs: codecs, on: on) }
    }
    /// A screen call an older engine doesn't offer reads as `ScreenNotOffered` (the screens say to update the computer).
    private func screenMapped<T>(_ body: () async throws -> T) async throws -> T {
        do { return try await body() }
        catch let e as LinkError where e.isNotOffered { throw ScreenNotOffered() }
        catch LinkError.refused(let words) { throw ScreenRefused(words: words) }
        // The computer's own sentence for a refusal (a missing grant, for one), already cleaned by the core. An internal or
        // parse error (-32603, -32700) is not a sentence for a person: it keeps the screens' own words.
        catch LinkError.rpc(let code, let words, _) where code != -32603 && code != -32700 { throw ScreenRefused(words: words) }
    }

    public func pendingQuestion(session: String) async throws -> AskQuestion? { try await link().pendingQuestion(session: session) }
    public func answerQuestion(session: String, question: AskQuestion, answers: [String: String]) async throws {
        try await editing { try await link().answerQuestion(session: session, callId: question.callId, answers: answers) }
    }
    public func skipQuestion(session: String, question: AskQuestion) async throws {
        try await editing { try await link().skipQuestion(session: session, callId: question.callId) }
    }
}

/// What `f` waits for is worked on in the link's own queue, another actor's part of it too.
func own<T>(_ f: () async throws -> T) async rethrows -> T {
    try await withTaskExecutorPreference(OwnQueue.link) { try await f() }
}
