import Foundation
@testable import MossPhoneKit
import Security
import XCTest
@testable import MossEngineClient

// The client over a fake link (no core): the card shelf's rule, the Keychain's status mapping, the decoding of the
// engine's payloads and events, and the unpair's wipe.

private func cardJSON(_ id: String, hash: String = "h", fields: String = #"{"title":{"type":"text","text":"T"}}"#,
                      options: String = #"[{"id":"approve","kind":"approve","label":"Allow"},{"id":"deny","kind":"deny","label":"Deny"}]"#,
                      bot: String? = nil, expires: String = "null") -> String {
    #"{"id":"\#(id)","kind":"change","computer":null,"origin":"user","issuedAt":1,"expiresAt":\#(expires),"hash":"\#(hash)","fields":\#(fields),"options":\#(options)\#(bot.map { #","bot":"\#($0)""# } ?? "")}"#
}
/// What the binding makes of a card's JSON (`Records.card`): the kit's own reading of it.
func testCard(_ json: String) -> Card? { Card.read(json: json) }
private func shown(_ id: String, hash: String = "h", json: String? = nil) -> ShownCard {
    ShownCard(id: id, hash: hash, card: testCard(json ?? cardJSON(id, hash: hash)), handle: NSObject())
}

final class CardShelfTests: XCTestCase {
    func testOnlyTheIssuedCardAsDrawnIsAnswerable() throws {
        var shelf = CardShelf()
        let s = shown("card_aaaaaa")
        let card = shelf.issue(s)
        XCTAssertEqual(card.expiresAt, Int64.max, "no expiry: it waits")
        XCTAssertTrue(shelf.shown(for: card) === s)
        var altered = card
        altered.fields["title"] = .text("Something else")
        XCTAssertNil(shelf.shown(for: altered), "a card that isn't the one drawn is never signed")
        shelf.resolve(card.id)
        XCTAssertNil(shelf.shown(for: card), "a resolved card isn't answered from here")
    }

    func testACardOfThingsThisPhoneHasNeverHeardOfIsDrawnAndAnswered() {
        var shelf = CardShelf()
        let first = shelf.issue(shown("card_bbbbbb"))
        let s = shown("card_bbbbbb", json: cardJSON("card_bbbbbb", fields: #"{"title":{"type":"chart","x":1},"new":[1,2]}"#, options: #"[{"id":"x","kind":"maybe","label":"Perhaps"}]"#))
        let reissued = shelf.issue(s)
        XCTAssertNil(reissued.broken)
        XCTAssertEqual(reissued.fields["new"], .list(["1", "2"]))
        XCTAssertEqual(reissued.options.map(\.kind), [.other("maybe")])
        XCTAssertTrue(shelf.shown(for: reissued) === s, "it is answered as the issue it is")
        XCTAssertNil(shelf.shown(for: first), "the old text is answered nowhere")
        XCTAssertEqual(shelf.cards.map(\.id), ["card_bbbbbb"])
    }

    func testOnlyBrokenDataIsNotApproved() {
        var shelf = CardShelf()
        // Another hash than the issue's: no card of this issue, so a stand-in that says so and has no answer.
        let d = shelf.issue(shown("card_dddddd", hash: "other", json: cardJSON("card_dddddd", hash: "h")))
        XCTAssertNotNil(d.broken); XCTAssertTrue(d.options.isEmpty)
        // A plugin OK's checkboxes are drawn on the phone and answered there; a label may come by language.
        func boxes(_ id: String, _ children: String) -> Card { shelf.issue(shown(id, json: cardJSON(id).replacingOccurrences(of: #""kind":"change""#, with: #""kind":"change","children":\#(children)"#))) }
        let ok = boxes("card_eeeee1", #"[{"id":"pack-a","label":"A","checked":true},{"id":"pack-b","label":{"fr":"B fr","en":"B"},"checked":false}]"#)
        XCTAssertNil(ok.broken)
        XCTAssertEqual(ok.children?.map(\.label), ["A", "B"])
        XCTAssertEqual(ok.checkedByDefault, ["pack-a"])
        XCTAssertNotNil(shelf.shown(for: ok))
        XCTAssertNil(boxes("card_eeeee2", #"[{"id":"pack-a","label":" ","checked":true}]"#).broken, "a box with no name goes by its id")
        XCTAssertNotNil(boxes("card_eeeee3", #"[{"id":"pack-a","label":"A","checked":true},{"id":"pack-a","label":"A2","checked":false}]"#).broken, "two boxes under one id")
    }

    func testAResolveKeepsANewerIssueOfTheSameCard() {
        var shelf = CardShelf()
        let old = shown("card_ffff01")
        _ = shelf.issue(old)
        let new = shown("card_ffff01", hash: "h2")
        let card = shelf.issue(new)
        XCTAssertFalse(shelf.resolve("card_ffff01", ifStill: old), "the answer to the old issue leaves the new one")
        XCTAssertTrue(shelf.shown(for: card) === new)
    }

    func testAPartOfTheCardItselfThisPhoneDoesntKnowIsShown() throws {
        let json = cardJSON("card_eeeeee").replacingOccurrences(of: #""kind":"change""#, with: #""kind":"change","newThing":{"a":[1,2]},"children":[]"#)
        XCTAssertEqual(try XCTUnwrap(testCard(json)).fields["newThing"], .rows([.init(label: "A", value: "1\n2")]))
    }

    /// Generated sequences of issues, re-lists and resolutions: the shelf answers for a card exactly when the last thing
    /// it heard of that id was an issue (on its own, or in the latest pending list) of that same content.
    func testGeneratedSequencesKeepTheRule() {
        var rng = SystemRandomNumberGenerator()
        let ids = (0..<5).map { "card_seq00\($0)" }
        for _ in 0..<300 {
            var shelf = CardShelf()
            var model: [String: ShownCard] = [:]
            for _ in 0..<40 {
                let id = ids.randomElement(using: &rng)!
                switch Int.random(in: 0..<4, using: &rng) {
                case 0, 1:
                    let s = shown(id, hash: "h\(Int.random(in: 0..<3, using: &rng))")
                    _ = shelf.issue(s); model[id] = s
                case 2:
                    shelf.resolve(id); model[id] = nil
                default:
                    let list = ids.filter { _ in Bool.random(using: &rng) }.map { shown($0, hash: "h\(Int.random(in: 0..<3, using: &rng))") }
                    _ = shelf.replacePending(list)
                    model = Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) })
                }
                for id in ids {
                    let expect = model[id]
                    let card = expect.flatMap { $0.card }
                    if let card { XCTAssertTrue(shelf.shown(for: card) === expect) }
                    XCTAssertEqual(shelf.cards.contains { $0.id == id }, expect != nil)
                    XCTAssertEqual(Set(shelf.cards.map(\.id)).count, shelf.cards.count, "one card per id")
                }
            }
        }
    }
}

final class KeychainMappingTests: XCTestCase {
    private func items(read: OSStatus = errSecSuccess, update: OSStatus = errSecSuccess, add: OSStatus = errSecSuccess, log: Log = Log()) -> KeychainItems {
        KeychainItems(service: "t", api: .init(
            copyMatching: { _, out in if read == errSecSuccess { out?.pointee = Data([7]) as CFData }; return read },
            add: { _ in log.calls.append("add"); return add },
            update: { _, _ in log.calls.append("update"); return update },
            delete: { _ in log.calls.append("delete"); return errSecSuccess }))
    }
    final class Log: @unchecked Sendable { var calls: [String] = [] }

    func testNotFoundIsNilAndALockedKeychainIsNotAvailable() {
        XCTAssertNil(try items(read: errSecItemNotFound).load("x"))
        XCTAssertEqual(try items().load("x"), Data([7]))
        XCTAssertThrowsError(try items(read: errSecInteractionNotAllowed).load("x")) { XCTAssertEqual($0 as? KeychainItems.Failure, .notAvailable("the Keychain is locked")) }
        XCTAssertThrowsError(try items(read: errSecMissingEntitlement).load("x")) {
            guard case .failed = $0 as? KeychainItems.Failure else { return XCTFail("a missing entitlement isn't 'not found'") }
        }
    }

    func testASaveUpdatesInPlaceAndNeverDeletesFirst() throws {
        let log = Log()
        try items(log: log).save("x", Data([1]))
        XCTAssertEqual(log.calls, ["update"])
        let log2 = Log()
        try items(update: errSecItemNotFound, log: log2).save("x", Data([1]))
        XCTAssertEqual(log2.calls, ["update", "add"])
        XCTAssertThrowsError(try items(update: errSecInteractionNotAllowed).save("x", Data([1]))) { XCTAssertEqual($0 as? KeychainItems.Failure, .notAvailable("the Keychain is locked")) }
    }
}

// MARK: The client over a fake link

final class FakeConnection: ConnectionLink, @unchecked Sendable {
    var libraryRequest: (LibraryAsk, String?)?
    func library(_ ask: LibraryAsk, cursor: String?) async throws -> LibraryPage {
        libraryRequest = (ask, cursor)
        return LibraryPage(items: [], next: "next")
    }
    var answers: [String: String] = [:]
    var calls: [(String, String)] = []
    var answered: [(ShownCard, String)] = []
    var accept = true
    var botList: [Bot] = []
    var offersOffered = false, filesOffered = false
    private var queue: [LinkEvent] = []
    private var waiter: CheckedContinuation<LinkEvent?, Never>?
    private let lock = NSLock()
    func push(_ e: LinkEvent) {
        lock.lock()
        if let w = waiter { waiter = nil; lock.unlock(); w.resume(returning: e); return }
        queue.append(e); lock.unlock()
    }
    private func notOffered() -> LinkError { .rpc(code: -32001, words: "remote role may not call it", dataJSON: nil) }
    /// A canned answer for a method (JSON), as the engine would give it.
    private func call(_ method: String, _ paramsJSON: String) async throws -> [String: Any] {
        lock.withLock { calls.append((method, paramsJSON)) }
        guard let a = answers[method] else { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
        return (try? JSONSerialization.jsonObject(with: Data(a.utf8))) as? [String: Any] ?? [:]
    }
    /// The person's environments as it tells them; none: an older MOSS, which has no such list. `heard`: told as the core takes them in.
    var group: LinkGroup?
    var heard: (LinkGroup) -> Void = { _ in }
    func readEnvironments() async throws -> LinkGroup {
        guard let group else { throw LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil) }
        heard(group)
        return group
    }
    /// The phone's other keys it was told of, and whether it knows them yet.
    var said: [LinkSamePhone] = []
    var knowsKeys = true
    func saySamePhone(_ other: LinkSamePhone) async throws -> Bool { lock.withLock { said.append(other) }; return knowsKeys }
    /// How often it was to say what the earlier keys said.
    var replacedSaid = 0
    func sayReplaced() async throws { lock.withLock { replacedSaid += 1 } }
    var attachSince: [UInt64?] = []
    func attach(session: String, since: UInt64?) async throws -> UInt64 {
        lock.withLock { attachSince.append(since) }
        return (try await call("session.attach", #"{"id":"\#(session)"}"#)["lastSeq"] as? NSNumber)?.uint64Value ?? 0
    }
    func detach(session: String) async throws { _ = try await call("session.detach", #"{"id":"\#(session)"}"#) }
    func pendingCardIDs() async throws -> [String] {
        ((try await call("card.list", "{}")["cards"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }
    }
    func cardOutcome(id: String) async throws -> LinkCardOutcome {
        let o = try await call("card.get", #"{"id":"\#(id)"}"#)
        return LinkCardOutcome(outcome: o["outcome"] as? String, option: o["option"] as? String)
    }
    func nextEvent() async -> LinkEvent? {
        await withCheckedContinuation { k in
            lock.lock()
            if !queue.isEmpty { let e = queue.removeFirst(); lock.unlock(); k.resume(returning: e) }
            else if ends, disconnected > 0 { lock.unlock(); k.resume(returning: nil) }
            else { waiter = k; lock.unlock() }
        }
    }
    /// What `card.get` gives for an id, when a test says so.
    private var cardsNow: [String: ShownCard] = [:]
    func isNow(_ card: ShownCard) { lock.withLock { cardsNow[card.id] = card } }
    func fetchCard(_ id: String) async throws -> ShownCard { lock.withLock { cardsNow[id] } ?? shown(id) }
    var answerTimesOut = false
    var createTimesOut = false
    var creates = 0
    func answer(_ card: ShownCard, option: String, children: [String]) async throws -> (accepted: Bool, reason: String?) {
        await answersLate()
        answered.append((card, option))
        if answerTimesOut { throw LinkError.timeout("no answer") }
        return (accept, accept ? nil : "the card was already answered, or its time ran out")
    }
    var sent: [(String, String, [String])] = []
    /// Answers from a thread of its own a moment later, as the core does, and goes on in the link's queue, as every call through the binding does.
    var late = false
    private func answersLate() async {
        guard late else { return }
        await withTaskExecutorPreference(OwnQueue.link) { await withCheckedContinuation { k in Thread.detachNewThread { Thread.sleep(forTimeInterval: 0.02); k.resume() } } }
    }
    var sendFailure: LinkError?
    func sendMessage(session: String, text: String, clientMessageId: String, images: [String], files: [String], wait: Bool) async throws -> UInt64 { if let sendFailure { throw sendFailure }; await answersLate(); sent.append((session, text, images)); if wait { waits.append(text) }; return 1 }
    var waits: [String] = []
    var replies: [(text: String, to: String, on: HeldBubble?)] = []
    var reactions: [String] = []
    func sendReply(session: String, text: String, clientMessageId: String, images: [String], files: [String], to message: String, on: HeldBubble?) async throws -> UInt64 { replies.append((text, message, on)); return 1 }
    func react(session: String, message: String, piece: String, emoji: String?, words: String) async throws { reactions.append("\(message) \(piece) \(emoji ?? "-") \(words)") }
    func openPage(session: String, call: String) async throws -> ConnectorPage { ConnectorPage(html: "<p>\(call)</p>", csp: "default-src 'none'", maxHeight: 1_200) }
    func pageMessage(session: String, call: String, message: String, pressed: Bool) async throws -> ConnectorPageReply { ConnectorPageReply(messages: []) }
    func thread(session: String, message: String) async throws -> LinkPage {
        LinkPage(session: session, items: [(5, .message(ChatMessage(id: "s1#5", role: .agent, text: "Shall I?", at: 1)))], hasMore: false)
    }
    func stageFile(session: String, name: String, data: Data) async throws -> (name: String, path: String) { await answersLate(); return (name, "bots/a/\(name)") }
    func stageImage(session: String, mediaType: String, data: Data) async throws -> String { "staged/1.png" }
    /// What is done with a piece before it is handed on, when a test says so: the unpacking of a large one.
    var unpacks: (() -> Void)?
    func filePiece(_ at: FileAt, offset: Int64) async throws -> FilePiece { unpacks?(); return FilePiece(size: 5, bytes: Data("bytes".utf8), next: nil) }
    var botsTake: Duration?
    func bots() async throws -> [Bot] { if let botsTake { try await Task.sleep(for: botsTake) }; return botList }
    func botSummaries() async throws -> [BotSummary] { [] }
    /// When set, the conversation's pages by where they start (nil: the newest): an answer in the newest, its question
    /// in an older one.
    var pages: [Int64?: LinkPage]?
    var pagesRead: [Int64?] = []
    /// When set, the conversation's log by its places, a page of it being so many events, as an engine gives it.
    var log: [LinkItem]?
    func conversation(bot: String, beforeSeq: Int64?, limit: UInt32) async throws -> LinkPage {
        if let log {
            pagesRead.append(beforeSeq)
            let end = min(beforeSeq.map { Int($0) } ?? log.count, log.count), start = max(0, end - Int(limit))
            return LinkPage(session: "s1", items: (start..<end).map { (UInt64($0), log[$0]) }, hasMore: start > 0)
        }
        if let pages { pagesRead.append(beforeSeq); return pages[beforeSeq] ?? LinkPage(session: "s1", items: [], hasMore: false) }
        return LinkPage(session: "s1", items: [(3, .message(ChatMessage(id: "s1#3", role: .agent, text: "Hi", at: 1))), (4, .turnEnded)], hasMore: true)
    }
    func markRead(bot: String, at: Int64) async throws {}
    func botOrder() async throws -> BotOrder? { nil }
    func setBotOrder(_ order: BotOrder) async throws -> BotOrder? { nil }
    var noticeList: [EngineNotice] = []
    var noticeCalls: [String] = []
    func notices() async throws -> [EngineNotice] { noticeList }
    func noticesSeen(id: String?) async throws { lock.withLock { noticeCalls.append("seen:\(id ?? "all")") } }
    func noticesDismiss(id: String?) async throws { lock.withLock { noticeCalls.append("dismiss:\(id ?? "all")") } }
    var instructionsSent: [String?] = []
    var makes = false
    func createBot(name: String, model: String?, instructions: String?) async throws -> Bot {
        creates += 1
        instructionsSent.append(instructions)
        if makes { return Bot(id: "cook", name: name, mainSession: "b_cook") }
        if createTimesOut { throw LinkError.timeout("no answer") }
        throw notOffered()
    }
    var sessionsTake: Duration?
    func sessions() async throws -> [SessionRow] { if let sessionsTake { try await Task.sleep(for: sessionsTake) }; return lock.withLock { sessionRows } }
    func history(session: String, beforeSeq: Int64?, limit: UInt32) async throws -> LinkPage {
        // Its own page where a row gives one for this session; a bot's pages are read by `conversation`.
        if let p = pages?[beforeSeq], p.session == session { return p }
        return LinkPage(session: session, items: [], hasMore: false)
    }
    func stop(session: String) async throws { if let hostRefusal { throw hostRefusal } }
    func setMode(session: String, option: String, mode: String) async throws {}
    func setModel(session: String, model: String, effort: String?) async throws {}
    /// The sessions the engine lists; an icon set on one shows on its row, `nil` clears it.
    var sessionRows: [SessionRow] = []
    /// What `setSessionLevel` was asked: (session, level); and whether the engine refuses it from a remote role (an older engine).
    var levelAsked: [(String, String, Bool)] = []
    var refusesLevel = false
    var levelRefusal: LinkError?
    var levelAtTurnEnd = false
    func setSessionLevel(session: String, level: String, confirmed: Bool) async throws -> Bool {
        if let levelRefusal { throw levelRefusal }
        if refusesLevel { throw LinkError.rpc(code: -32601, words: "method not found", dataJSON: nil) }
        lock.withLock { levelAsked.append((session, level, confirmed)) }
        return levelAtTurnEnd
    }
    func setSessionIcon(session: String, icon: String?) async throws {
        lock.withLock { if let i = sessionRows.firstIndex(where: { $0.id == session }) { sessionRows[i].icon = icon } }
    }
    func composerOffers(session: String) async throws -> ComposerOffers {
        if offersOffered { return ComposerOffers(pictures: true, files: filesOffered) }
        throw notOffered()
    }
    func pendingQuestion(session: String) async throws -> AskQuestion? { nil }
    func answerQuestion(session: String, callId: String, answers: [String: String]) async throws {}
    func skipQuestion(session: String, callId: String) async throws {}
    func backends(computer: String?) async throws -> [AgentBackend] { [] }
    func startOptions(backend: String, computer: String?) async throws -> BackendOptions { BackendOptions(backend: backend, models: []) }
    func recentStart() async throws -> RecentStart { RecentStart() }
    var startTimesOut = false, starts = 0
    var startRefusal: LinkError?
    func startSession(_ request: StartRequest) async throws -> String {
        lock.withLock { starts += 1 }
        if let startRefusal { throw startRefusal }
        if startTimesOut { throw LinkError.timeout("no answer") }
        return "c1"
    }
    func models(session: String?) async throws -> NewBotOptions { NewBotOptions(models: []) }
    func runCommand(name: String) async throws {}
    /// What the computer asks of the phone's browser, when a test has it ask; without that there is no such stream.
    var phoneStream = false
    private var phoneItems: [PhoneLinkItem] = [], phoneWaiter: CheckedContinuation<PhoneLinkItem?, Never>?
    private(set) var phoneSaid: [String] = []
    func askPhone(_ json: String) {
        let waits = lock.withLock { () -> CheckedContinuation<PhoneLinkItem?, Never>? in
            defer { phoneWaiter = nil }
            if phoneWaiter == nil { phoneItems.append(.request(json)) }
            return phoneWaiter
        }
        waits?.resume(returning: .request(json))
    }
    var phoneAnswers: [String] { lock.withLock { phoneSaid } }
    func nextPhoneItem() async -> PhoneLinkItem? {
        guard phoneStream else { return nil }
        return await withCheckedContinuation { k in
            lock.lock()
            if !phoneItems.isEmpty { let i = phoneItems.removeFirst(); lock.unlock(); k.resume(returning: i) } else { phoneWaiter = k; lock.unlock() }
        }
    }
    func sendPhoneMessage(_ json: String) throws { lock.withLock { phoneSaid.append(json) } }
    var tabs: [ViewableTab] = []
    var watchOffered = false
    var watched: [String] = []
    var helloFeatures: [String] = []
    var privateRequests: [PrivatePrompt] = []
    var privateWrites = 0
    var hostRefusal: LinkError?
    var onHostCall: (() -> Void)?
    func hostCall(method: String, params: String) async throws -> String {
        calls.append((method, params))
        onHostCall?()
        if let hostRefusal { throw hostRefusal }
        return answers[method] ?? "{}"
    }
    func secretSave(name: String, purpose: String, value: String) async throws { privateWrites += 1 }
    func providerKey(plugin: String, index: Int, key: String) async throws -> Bool { privateWrites += 1; return accept }
    func settingsSecret(computer: String, id: String, value: String?) async throws -> SettingsEntry {
        privateWrites += 1
        return SettingsEntry(id: id, section: "keys", title: "Token", kind: "secret", set: value != nil)
    }
    func secretPending() async throws -> [PrivatePrompt] { privateRequests }
    func secretRefuse(request: String) async throws -> Bool {
        guard privateRequests.contains(where: { $0.id == request }) else { return false }
        privateRequests.removeAll { $0.id == request }
        return true
    }
    func secretSubmit(request: String, value: String) async throws -> Bool {
        privateWrites += 1
        return privateRequests.contains { $0.id == request } && !value.isEmpty
    }
    var settingsEnvironments: [SettingsComputerList] = []
    var settingsChoicesList: [SettingChoice] = []
    var settingsSetError: LinkError?
    var settingsSetCalls: [(computer: String, id: String, value: SettingValue, confirmed: Bool)] = []
    func features() -> [String] { helloFeatures }
    private(set) var settingsListed: [String?] = []
    private(set) var settingsLooks = 0
    func settingsLook() async throws -> [SettingsComputerList] { settingsLooks += 1; return settingsEnvironments }
    func settingsList(computer: String?) async throws -> [SettingsComputerList] {
        settingsListed.append(computer)
        guard let computer else { return settingsEnvironments }
        guard settingsEnvironments.contains(where: { $0.computer == computer }) else { throw LinkError.rpc(code: -32000, words: "There is no environment named \(computer)", dataJSON: nil) }
        return settingsEnvironments.filter { $0.computer == computer }
    }
    func settingsChoices(computer: String, list: String) async throws -> SettingChoices { SettingChoices(settingsChoicesList, more: true) }
    func settingsSet(computer: String, id: String, value: SettingValue, confirmed: Bool) async throws -> SettingsEntry {
        if let e = settingsSetError { throw e }
        settingsSetCalls.append((computer, id, value, confirmed))
        return SettingsEntry(id: id, section: "appearance", title: "Setting", kind: "text", value: value)
    }
    func watchable(on: String?) async throws -> [ViewableTab] {
        if watchOffered { return tabs }
        throw notOffered()
    }
    func watchTab(id: String, maxKbps: Int?, on: String?) async throws -> TabWatching {
        guard watchOffered else { throw notOffered() }
        watched.append(id)
        return FakeTabWatch(pieces: [.config(codec: .jpeg, width: 10, height: 10, codecString: "jpeg")])
    }
    var disconnected = 0
    var linkState: LinkState = .up
    func state() -> LinkState { linkState }
    /// What its tries came to, when a test sets it.
    var reached: LinkReach?
    func reach() -> LinkReach { reached ?? (linkState == .up ? .up : .trying) }
    func networkChanged() {}
    /// Its events end when it is let go, as the core's do.
    var ends = false
    func disconnect() {
        lock.lock(); disconnected += 1
        let k = ends ? waiter : nil
        if ends { waiter = nil }
        lock.unlock(); k?.resume(returning: nil)
    }
}

final class FakePairing: PairingLink, @unchecked Sendable {
    let words: [String]
    let computerName: String
    let onConfirm: @Sendable () -> LinkComputer
    var rejected = false
    init(computerName: String, words: [String] = ["oak", "river", "linen", "stone"], onConfirm: @escaping @Sendable () -> LinkComputer) {
        self.computerName = computerName
        self.words = words
        self.onConfirm = onConfirm
    }
    /// The environment is asked until it answers: this phone's cancel ends that with an error, as the core does, unless `yes` came first.
    var asks = false
    var yes = false
    func confirm() async throws -> LinkComputer {
        while asks && !yes && !rejected { try? await Task.sleep(for: .milliseconds(10)) }
        if rejected && !yes { throw LinkError.closed("the pairing was cancelled on this phone") }
        return onConfirm()
    }
    func reject() async { rejected = true }
}

final class FakeCore: CoreLink, @unchecked Sendable {
    let conn: FakeConnection
    var computers: [LinkComputer]
    var nextPairingComputer: LinkComputer?
    var asks = false
    var pairing: FakePairing?
    var shutdowns = 0
    init(_ conn: FakeConnection, computers: [LinkComputer], nextPairingComputer: LinkComputer? = nil) {
        self.conn = conn
        self.computers = computers
        self.nextPairingComputer = nextPairingComputer
    }
    var deviceName: String { "iPhone" }
    var deviceID = "phone"
    func samePhone(computerId: String, first: String) throws -> LinkSamePhone { LinkSamePhone(publicKey: deviceID, sig: "\(computerId) \(first)") }
    func replacedBy(computerId: String, new: String) throws -> LinkSamePhone { LinkSamePhone(publicKey: deviceID, sig: "\(computerId) \(new) for \(deviceID)") }
    var kept: [String: [LinkSamePhone]] = [:]
    func keepReplaced(computerId: String, _ said: LinkSamePhone) throws { kept[computerId, default: []].append(said) }
    func pairedComputers() throws -> [LinkComputer] { if let unreadable { throw unreadable }; return computers }
    func beginPairing(qr: String, app: LinkApp) async throws -> PairingLink {
        if let refuses { throw refuses }
        guard let next = nextPairingComputer else { throw LinkError.invalid("not a code") }
        let p = FakePairing(computerName: next.name) { [weak self] in
            self?.computers.append(next)
            return next
        }
        p.asks = asks
        pairing = p
        return p
    }
    func pairAgain(qr: String, app: LinkApp) async throws -> PairingLink {
        again += 1
        return try await beginPairing(qr: qr, app: app)
    }
    var again = 0
    /// Connections opened, each after `opensIn`.
    var connects = 0
    var connectedTo: [String] = []
    var opensIn: Duration = .zero
    func connect(computerId: String, clientName: String, areas: [String]) async throws -> ConnectionLink {
        connects += 1
        self.areas = areas
        if let undialled { throw undialled }
        connectedTo.append(computerId)
        if opensIn > .zero { try? await Task.sleep(for: opensIn) }
        return conn
    }
    /// The codes handed to it, and what it answers a pairing with instead of showing words.
    var codes: [String] = []
    var refuses: LinkError?
    func pairedByCode(_ qr: String) throws -> LinkComputer? { codes.append(qr); return computers.first }
    func forgetComputer(_ id: String) throws { computers.removeAll { $0.id == id } }
    /// What the other app's introduction lets this store pair with; an error when it is refused or nothing answers.
    var introduced: Result<LinkComputer, LinkError> = .failure(.refused("no matching phone app invitation on this device"))
    var joins = 0
    func joinPhonePairing(_ id: String, app: LinkApp) async throws -> LinkComputer {
        joins += 1
        let c = try introduced.get()
        computers.append(c)
        return c
    }
    /// The keys it left an introduction in place of.
    var leftFor: [String] = []
    func sharePhonePairingAgain(_ id: String, replaces: String) throws { leftFor.append("\(id) \(replaces)") }
    /// The store can't be read.
    var unreadable: LinkError?
    var undialled: LinkError?
    var areas: [String] = []
    /// How long it takes to close: some seconds where its environment doesn't answer.
    var closesIn: Duration = .zero
    func shutdown() async {
        shutdowns += 1
        if closesIn > .zero { try? await Task.sleep(for: closesIn) }
    }
}

final class ClientTests: XCTestCase {
    private func client(_ conn: FakeConnection, wiped: @escaping @Sendable () -> Void = {}) -> (CoreEngineClient, FakeCore) {
        let core = FakeCore(conn, computers: [LinkComputer(id: "c1", name: "Studio", app: .moss, pairedAt: 1)])
        return (CoreEngineClient(factory: CoreFactory(make: { core }, wipeStore: wiped, visible: { $0.replacingOccurrences(of: "\u{202E}", with: "\\u202E") }), app: .moss), core)
    }

    func testCodeConsumesOnlySessionLinksFromCoreEvents() async throws {
        let conn = FakeConnection()
        let core = FakeCore(conn, computers: [LinkComputer(id: "c1", name: "Studio", app: .code, pairedAt: 1)])
        let client = CoreEngineClient(factory: CoreFactory(make: { core }, wipeStore: {}, visible: { $0 }), app: .code)
        let stream = await client.events()
        _ = await client.pairedComputer
        let wire = #"{"type":"session_link","ts":123,"from":{"end":"session","session":"a","kind":"coding"},"to":{"session":"b","kind":"agent"},"link":"spawn"}"#
        conn.push(.up)
        conn.push(.notification(method: "event", paramsJSON: wire))
        conn.push(.notification(method: "core.event", paramsJSON: wire))
        conn.push(.sessionRemoved(id: "b"))
        var pairs = [SessionConnection]()
        for await event in stream {
            if case .sessionLink(let pair) = event { pairs.append(pair) }
            if case .sessionRemoved = event { break }
        }
        XCTAssertEqual(pairs, [try XCTUnwrap(SessionConnection.live(wire))])
    }

    /// What a person waits for, with none of Swift's shared threads free: a reply's text comes, in its order; a message is sent; a card comes and is
    /// answered; the link comes back; the phone is unpaired.
    @MainActor
    func testTextSendingCardsReconnectingAndUnpairingGoOnWhileTheSystemHoldsEveryOneOfSwiftsThreads() throws {
        let conn = FakeConnection()
        conn.late = true
        let alpha = Bot(id: "alpha", name: "Alpha", mainSession: "s1")
        conn.botList = [alpha]
        conn.answers["session.attach"] = #"{"lastSeq":3}"#
        conn.answers["card.list"] = #"{"cards":[]}"#
        conn.pages = [nil: LinkPage(session: "s1", items: [(3, .message(ChatMessage(id: "s1#3", role: .agent, text: "Hi", at: 1)))], hasMore: false)]
        let (c, core) = client(conn)
        let chat = ConversationModel(source: .bot(alpha), client: c), cards = CardsModel(client: c, app: .moss, settleWait: .milliseconds(50))
        let keeper = LinkKeeper(client: c, window: .seconds(60))
        let pushes = Count()
        ThreadsWaiting.asTheApp { chat.start(); cards.start(); keeper.start(); await c.enablePush(PushKeys(removed: pushes)) }
        conn.push(.up)
        XCTAssertTrue(ThreadsWaiting.main(20) { chat.messages.map(\.text) == ["Hi"] && cards.loaded && !keeper.reconnecting })
        ThreadsWaiting().during {
            for n in 4...23 { conn.push(.sessionItem(session: "s1", seq: UInt64(n), item: .message(ChatMessage(id: "s1#\(n)", role: .agent, text: "Part \(n)", at: Int64(n))))) }
            XCTAssertTrue(ThreadsWaiting.main(10) { chat.messages.count == 21 }, "the reply's text")
            XCTAssertEqual(chat.messages.map(\.text), ["Hi"] + (4...23).map { "Part \($0)" }, "in its order")

            var sent: Bool?
            chat.draft = "On my way"
            ThreadsWaiting.asTheApp { sent = await chat.send() }
            XCTAssertTrue(ThreadsWaiting.main(10) { sent != nil }, "a message is sent")
            XCTAssertEqual(sent, true)
            XCTAssertEqual(conn.sent.map(\.1), ["On my way"])
            XCTAssertEqual(chat.draft, "")

            conn.push(.cardRequested(shown("card_hhhhhh")))
            XCTAssertTrue(ThreadsWaiting.main(10) { cards.cards.first.map { card in card.options.contains { $0.kind == .deny && cards.mayAnswer(card, with: $0) } } == true }, "a card comes")
            if let card = cards.cards.first, let deny = card.options.first(where: { $0.kind == .deny }) {
                ThreadsWaiting.asTheApp { await cards.answer(card, with: deny) }
                XCTAssertTrue(ThreadsWaiting.main(10) { cards.cards.isEmpty }, "it is answered")
                XCTAssertEqual(conn.answered.map(\.1), ["deny"])
            }

            // A yes counts only once the card was drawn and its place on the screen held: each frame is waited for, as the screen's own are.
            @MainActor func drawn() async { await withCheckedContinuation { k in DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { k.resume() } } }
            var framing: Task<Void, Never>?
            @MainActor func frames() { if let t = cards.frameRequest["here"] { framing?.cancel(); framing = cards.frames(for: "here", from: t, frame: drawn) } }
            conn.push(.cardRequested(shown("card_iiiiii")))
            XCTAssertTrue(ThreadsWaiting.main(10) { cards.cards.map(\.id) == ["card_iiiiii"] && cards.settling.isEmpty }, "the next card")
            cards.surface("here", inFront: true)
            cards.layout("here", CardsModel.SurfaceLayout(contentSize: CGSize(width: 1, height: 1), visible: CGRect(x: 0, y: 0, width: 1, height: 1)), userScrolling: false)
            frames()
            XCTAssertTrue(ThreadsWaiting.main(10) { cards.isPresented("here") }, "its place is drawn")
            if let card = cards.cards.first, let approve = card.options.first(where: { $0.kind == .approve }) {
                cards.sighted(card, on: "here"); frames()
                XCTAssertTrue(ThreadsWaiting.main(10) { cards.mayAnswer(card, with: approve) }, "it was seen")
                ThreadsWaiting.asTheApp { await cards.answer(card, with: approve) }
                XCTAssertTrue(ThreadsWaiting.main(10) { cards.cards.isEmpty }, "it takes a yes")
                XCTAssertEqual(conn.answered.map(\.1), ["deny", approve.id])
            }

            conn.push(.down(reason: "no network"))
            XCTAssertTrue(ThreadsWaiting.main(10) { keeper.reconnecting }, "the link is away")
            conn.push(.up)
            XCTAssertTrue(ThreadsWaiting.main(10) { !keeper.reconnecting }, "and back")

            var unpaired = false
            ThreadsWaiting.asTheApp { await c.unpair(); unpaired = true }
            XCTAssertTrue(ThreadsWaiting.main(10) { unpaired }, "the phone is unpaired")
            XCTAssertTrue(core.computers.isEmpty)
            XCTAssertGreaterThan(pushes.now, 0, "its keys for notifications are gone")
        }
        chat.stopListening(); cards.stopListening(); keeper.stop()
    }

    /// The lists, the notices and a file added to a message, with none of Swift's shared threads free.
    @MainActor
    func testListsNoticesAndAddedFilesGoOnWhileTheSystemHoldsEveryOneOfSwiftsThreads() {
        let conn = FakeConnection()
        conn.late = true
        let alpha = Bot(id: "alpha", name: "Alpha", mainSession: "s1")
        conn.botList = [alpha]
        let (c, _) = client(conn)
        let bots = BotsListModel(client: c, store: MemoryPinStore()), sessions = SessionsListModel(client: c), notices = NoticesModel(client: c)
        let chat = ConversationModel(source: .bot(alpha), client: c)
        conn.offersOffered = true; conn.filesOffered = true
        ThreadsWaiting.asTheApp { bots.start(); sessions.start(); notices.start(); await chat.loadComposer() }
        conn.push(.up)
        XCTAssertTrue(ThreadsWaiting.main(20) { bots.loaded && sessions.loaded && notices.loaded && chat.offers?.files == true })
        ThreadsWaiting().during {
            conn.push(.botChanged(Bot(id: "beta", name: "Beta", mainSession: "s2")))
            conn.push(.sessionChanged(SessionRow(id: "c9", computer: "Studio", title: "Lamp", status: .idle, startedAt: 1, updatedAt: 5)))
            conn.push(.noticeChanged([EngineNotice(id: "n1", text: "An update is ready.")], gone: false))
            XCTAssertTrue(ThreadsWaiting.main(10) { (bots.pinned + bots.others).contains { $0.bot.id == "beta" } }, "a new bot")
            XCTAssertTrue(ThreadsWaiting.main(10) { sessions.sessions.contains { $0.id == "c9" } }, "a new session")
            XCTAssertTrue(ThreadsWaiting.main(10) { notices.notices.map(\.id) == ["n1"] }, "a notice")
            ThreadsWaiting.asTheApp { await chat.stageFile(name: "plan.txt", size: 4, data: Data("plan".utf8)) }
            XCTAssertTrue(ThreadsWaiting.main(10) { chat.stagedFiles.map(\.name) == ["plan.txt"] }, "a file added to a message")
        }
        bots.stop(); sessions.stopListening(); notices.stopListening()
    }

    /// A large file is unpacked in the link's own queue: the main thread, and with it scrolling and typing, goes on.
    @MainActor
    func testUnpackingALargeFileDoesntStopTheMainThread() {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let steps = Count(), offMain = Count()
        // It isn't done before the main thread went on twenty times.
        conn.unpacks = {
            guard !Thread.isMainThread else { return }
            offMain.add()
            let end = Date(timeIntervalSinceNow: 20)
            while steps.now < 20, Date() < end { usleep(1_000) }
        }
        var got: Data?
        Task { got = try? await c.filePiece(.library(id: "f1"), offset: 0).bytes }
        XCTAssertTrue(ThreadsWaiting.main(30) { steps.add(); return got != nil })
        XCTAssertEqual(got, Data("bytes".utf8))
        XCTAssertEqual(offMain.now, 1, "not on the main thread")
        XCTAssertGreaterThanOrEqual(steps.now, 20)
    }

    /// Paired and unpaired again and again: no link, no client and nothing that listens to them stays.
    @MainActor
    func testPairingAndUnpairingManyTimesLeavesNothingBehind() async {
        final class Weak { weak var client: CoreEngineClient?; weak var conn: FakeConnection?; weak var core: FakeCore? }
        var were: [Weak] = []
        for _ in 0..<30 {
            let w = Weak()
            were.append(w)
            let conn = FakeConnection()
            conn.ends = true
            let (c, core) = client(conn)
            w.client = c; w.conn = conn; w.core = core
            let keeper = LinkKeeper(client: c), cards = CardsModel(client: c, app: .moss)
            keeper.start(); cards.start()
            _ = await c.pairedComputer
            conn.push(.up)
            await c.unpair()
            keeper.stop(); cards.stopListening()
        }
        for _ in 0..<400 where were.contains(where: { $0.client != nil || $0.conn != nil || $0.core != nil }) { try? await Task.sleep(for: .milliseconds(25)) }
        XCTAssertEqual(were.filter { $0.client != nil }.count, 0, "clients")
        XCTAssertEqual(were.filter { $0.conn != nil }.count, 0, "links")
        XCTAssertEqual(were.filter { $0.core != nil }.count, 0, "cores")
    }

    /// What the computer asks of the phone's browser is taken from the link and answered, with none of Swift's shared threads free.
    @MainActor
    func testTheComputersBrowserRequestsAreAnsweredWhileTheSystemHoldsEveryOneOfSwiftsThreads() {
        let conn = FakeConnection()
        conn.phoneStream = true
        let core = FakeCore(conn, computers: [LinkComputer(id: "c1", name: "Studio", app: .code, pairedAt: 1)])
        let client = CoreEngineClient(factory: CoreFactory(make: { core }, wipeStore: {}, visible: { $0 }), app: .code, phoneBrowser: WebKitBrowserBackend())
        Task(priority: .userInitiated) { _ = await client.pairedComputer }
        func answered(_ id: Int) -> Bool { conn.phoneAnswers.contains { $0.contains("\"id\":\(id)") && $0.contains("\"ok\":true") } }
        conn.askPhone(#"{"id":1,"method":"tab.open","params":{"id":"t"}}"#)
        XCTAssertTrue(ThreadsWaiting.main(20) { answered(1) })
        ThreadsWaiting().during {
            conn.askPhone(#"{"id":2,"method":"tab.list","params":{}}"#)
            XCTAssertTrue(ThreadsWaiting.main(10) { answered(2) }, "the first one")
            conn.askPhone(#"{"id":3,"method":"tab.command","params":{"id":"t","command":{"kind":"close"}}}"#)
            XCTAssertTrue(ThreadsWaiting.main(10) { answered(3) }, "and the next")
        }
    }

    func testCardsComeFromTheCoresIssueAndAreAnsweredWithIt() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = await c.pairedComputer
        let s = shown("card_ffffff", json: cardJSON("card_ffffff", fields: #"{"title":{"type":"text","text":"a\u202Eb"}}"#))
        conn.push(.up)
        conn.push(.pendingCards([s]))
        var it = stream.makeAsyncIterator()
        var got: Card?
        while got == nil, let e = await it.next() { if case .cardRequested(let card) = e { got = card } }
        let card = try XCTUnwrap(got)
        // The core types the card, every string already through its visible-text rule (`typed.rs`); the client draws
        // exactly the card the core gave, changing nothing.
        XCTAssertEqual(card, s.card, "the card drawn is the core's own")
        try await c.answer(card: card, option: card.options[0])
        XCTAssertTrue(conn.answered.first?.0 === s, "the very object the core issued goes back")
        do { try await c.answer(card: card, option: card.options[0]); XCTFail("answered twice") } catch is CardNotShown {}
    }

    /// Its environment goes and comes back: the same card, with the same hash, said again. The screens have it as it is now each time, also when
    /// it is only read again after a reconnect or missed events, and it can be answered once it is back.
    @MainActor
    func testACardWhoseEnvironmentWentAndCameBackIsDrawnAsItIsAndAnswered() async throws {
        func issue(away: Bool) -> ShownCard {
            let json = cardJSON("card_gggggg")
            return shown("card_gggggg", json: away ? json.replacingOccurrences(of: #""origin""#, with: #""away":"Laptop","origin""#) : json)
        }
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = await c.pairedComputer
        conn.push(.up)
        var it = stream.makeAsyncIterator()
        let screen = CardsModel(client: c, app: .moss)
        func next() async -> Card? {
            while let e = await it.next() { await screen.apply(e); if case .cardRequested(let card) = e { return card } }
            return nil
        }
        conn.push(.pendingCards([issue(away: false)]))
        var card = await next()
        XCTAssertNil(card?.away)
        conn.push(.cardRequested(issue(away: true)))
        card = await next()
        XCTAssertEqual(card?.away, "Laptop")
        XCTAssertEqual(screen.cards.map(\.away), ["Laptop"])
        conn.push(.pendingCards([issue(away: false)]))
        card = await next()
        XCTAssertEqual(screen.cards.count, 1)
        XCTAssertNil(screen.cards.first?.away)
        conn.push(.cardRequested(issue(away: true)))
        _ = await next()
        conn.answers["card.list"] = #"{"cards":[{"id":"card_gggggg"}]}"#
        let back = issue(away: false)
        conn.isNow(back)
        conn.push(.lagged)
        card = await next()
        XCTAssertNil(screen.cards.first?.away)
        let shownNow = try XCTUnwrap(screen.cards.first)
        try await c.answer(card: shownNow, option: shownNow.options[0])
        XCTAssertTrue(conn.answered.first?.0 === back)
    }

    func testCodeForwardsSessionActivityAndKeepsTheLatestStateForNewTabs() async throws {
        let conn = FakeConnection()
        let core = FakeCore(conn, computers: [LinkComputer(id: "c1", name: "Studio", app: .code, pairedAt: 1)])
        let client = CoreEngineClient(factory: CoreFactory(make: { core }, wipeStore: {}, visible: { $0 }), app: .code)
        let stream = await client.events()
        _ = await client.pairedComputer
        conn.push(.up)
        for (index, state) in ["done", "idle"].enumerated() {
            let json = #"{"subject":{"kind":"sessions","id":"one"},"state":"\#(state)","since":\#(index)}"#
            conn.push(.activity(try JSONDecoder().decode(PhoneActivity.self, from: Data(json.utf8))))
        }
        conn.push(.sessionRemoved(id: "other"))
        var states: [String] = []
        for await event in stream {
            if case .activity(let item) = event { states.append(item.state) }
            if case .sessionRemoved = event { break }
        }
        XCTAssertEqual(states, ["done", "idle"])
        let latest = await client.sessionActivity()
        XCTAssertEqual(latest.map(\.state), ["idle"])
    }

    func testOnlyOneCompletionPerLiveTurnEvenWithDuplicateActivityAndLogEvents() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.push(.up)
        for (index, state) in ["idle", "thinking", "working", "done", "done", "idle"].enumerated() {
            let json = #"{"subject":{"kind":"bots","id":"alpha"},"state":"\#(state)","since":\#(index)}"#
            conn.push(.activity(try JSONDecoder().decode(PhoneActivity.self, from: Data(json.utf8))))
        }
        conn.push(.sessionItem(session: "s1", seq: 10, item: .turnEnded))
        conn.push(.sessionItem(session: "s1", seq: 11, item: .turnStarted(messages: [])))
        var count = 0
        for await event in stream {
            if case .answerFinished = event { count += 1 }
            if case .statusLine(_, .some) = event { break }
        }
        XCTAssertEqual(count, 1)
    }

    func testTypedEventsBecomeMessagesAndTheStatusLine() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.push(.up)
        conn.push(.sessionItem(session: "s1", seq: 4, item: .turnStarted(messages: [])))
        conn.push(.sessionItem(session: "s1", seq: 5, item: .message(ChatMessage(id: "s1#5", role: .agent, text: "Hi", at: 11))))
        conn.push(.sessionItem(session: "s1", seq: 6, item: .other))
        conn.push(.sessionItem(session: "s1", seq: 7, item: .turnEnded))
        var seen: [EngineEvent] = []
        var it = stream.makeAsyncIterator()
        while seen.filter({ if case .statusLine = $0 { return true }; return false }).count < 2, let e = await it.next() { seen.append(e) }
        XCTAssertTrue(seen.contains(.statusLine(subject: "s1", line: "Alpha is thinking")))
        XCTAssertTrue(seen.contains(.message(subject: "s1", ChatMessage(id: "s1#5", role: .bot, text: "Hi", at: 11))), "a bot's words are the bot's")
        XCTAssertTrue(seen.contains(.statusLine(subject: "s1", line: nil)))
    }

    /// The person's own message over the log: queued, then a turn naming it; queued then dropped by Stop; and a turn the Stop ended.
    func testDeliveryMarksFollowTheLogsEvents() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.push(.up)
        func user(_ seq: UInt64, queued: Bool) -> LinkItem {
            .message(ChatMessage(id: "s1#\(seq)", role: .user, text: "m\(seq)", at: 1, delivery: queued ? .queued : nil))
        }
        conn.push(.sessionItem(session: "s1", seq: 3, item: user(3, queued: true)))
        conn.push(.sessionItem(session: "s1", seq: 4, item: .turnStarted(messages: [3])))
        conn.push(.sessionItem(session: "s1", seq: 5, item: user(5, queued: true)))
        conn.push(.sessionItem(session: "s1", seq: 6, item: .delivery(messages: [5], change: .notDelivered, why: DeliveryWords.stoppedBeforeRunWhy)))
        conn.push(.sessionItem(session: "s1", seq: 7, item: .turnAborted(ChatMessage(id: "s1#7", role: .note, text: DeliveryWords.interrupted, at: 2))))
        var seen: [EngineEvent] = []
        var it = stream.makeAsyncIterator()
        func noted() -> Bool { seen.contains { if case .message(_, let m) = $0 { return m.id == "s1#7" }; return false } }
        while !noted(), let e = await it.next() { seen.append(e) }
        func message(_ id: String) -> ChatMessage? { seen.compactMap { if case .message(_, let m) = $0, m.id == id { return m }; return nil }.first }
        XCTAssertEqual(message("s1#3")?.delivery, .queued, "it arrived queued")
        XCTAssertTrue(seen.contains(.delivered(subject: "s1", id: "s1#3", mark: .taken)), "the turn explicitly acknowledged this message")
        XCTAssertEqual(message("s1#5")?.delivery, .queued)
        XCTAssertTrue(seen.contains(.delivered(subject: "s1", id: "s1#5", mark: .notDelivered(why: DeliveryWords.stoppedBeforeRunWhy))))
        XCTAssertEqual(Delivery.notDelivered(why: DeliveryWords.stoppedBeforeRunWhy).label, "Not run: you pressed Stop before it ran")
        XCTAssertEqual(message("s1#7")?.text, "Interrupted", "an aborted turn is noted")
    }

    /// An environment that says when a request went out: live, and read again from its page, a message is seen by that and not by its turn's start.
    func testAMessageIsSeenWhenItsRequestWentOutLiveAndInItsPage() async throws {
        func user(_ seq: UInt64, queued: Bool) -> LinkItem {
            .message(ChatMessage(id: "s1#\(seq)", role: .user, text: "m\(seq)", at: 1, delivery: queued ? .queued : nil))
        }
        let items: [(UInt64, LinkItem)] = [(3, user(3, queued: true)), (4, .turnStarted(messages: [3], tellsSent: true)), (5, .delivery(messages: [3], change: .taken, why: nil)),
                                           (6, .turnEnded), (7, user(7, queued: false)), (8, .turnStarted(messages: [7], tellsSent: true)), (9, .turnEnded)]
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.push(.up)
        for (seq, item) in items { conn.push(.sessionItem(session: "s1", seq: seq, item: item)) }
        conn.push(.sessionItem(session: "s1", seq: 10, item: .turnAborted(ChatMessage(id: "s1#10", role: .note, text: DeliveryWords.interrupted, at: 2))))
        var marks: [EngineEvent] = []
        for await e in stream {
            if case .delivered = e { marks.append(e) }
            if case .message(_, let m) = e, m.id == "s1#10" { break }
        }
        XCTAssertEqual(marks, [.delivered(subject: "s1", id: "s1#3", mark: nil), .delivered(subject: "s1", id: "s1#3", mark: .taken)])

        let again = FakeConnection()
        again.botList = conn.botList
        again.pages = [nil: LinkPage(session: "s1", items: items.map { (seq: $0.0, item: $0.1) }, hasMore: false)]
        let (d, _) = client(again)
        _ = try await d.bots()
        let page = try await d.conversation(bot: "alpha", before: nil, limit: 50)
        XCTAssertEqual(page.messages.filter { $0.role == .user }.map(\.delivery), [.taken, nil])
    }

    /// A bot's message corrected and taken back while its conversation is open: the screens hear both at once.
    func testABotsMessageIsCorrectedAndTakenBackLive() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.push(.up)
        conn.push(.sessionItem(session: "s1", seq: 5, item: .message(ChatMessage(id: "s1#5", role: .agent, text: "It leaves at 9:14.", at: 1))))
        conn.push(.sessionItem(session: "s1", seq: 6, item: .corrected(of: 5, text: "It leaves at 9:40.")))
        conn.push(.sessionItem(session: "s1", seq: 7, item: .reacted(of: 5, mine: true, piece: "1", emoji: "👍")))
        conn.push(.sessionItem(session: "s1", seq: 7, item: .delivery(messages: [5], change: .takenBack, why: nil)))
        conn.push(.sessionItem(session: "s1", seq: 8, item: .message(ChatMessage(id: "s1#8", role: .note, text: "The end", at: 2))))
        var seen: [EngineEvent] = []
        var it = stream.makeAsyncIterator()
        func ended() -> Bool { seen.contains { if case .message(_, let m) = $0 { return m.id == "s1#8" }; return false } }
        while !ended(), let e = await it.next() { seen.append(e) }
        XCTAssertTrue(seen.contains(.corrected(subject: "s1", id: "s1#5", text: "It leaves at 9:40.")))
        XCTAssertTrue(seen.contains(.reacted(subject: "s1", id: "s1#5", mine: true, piece: "1", emoji: "👍")))
        XCTAssertTrue(seen.contains(.delivered(subject: "s1", id: "s1#5", mark: .takenBack)))
    }

    /// An answer to a message, a reaction to one bubble, and a whole thread go to the environment and come back as the bot's conversation has them.
    func testAReplyAReactionAndAThread() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        _ = try await c.bots()
        try await c.send(session: "s1", text: "at what time?", clientMessageId: "c-1", images: [], files: ["bots/a/x"], replyTo: "m5-aaaaa", on: HeldBubble(piece: "1", words: "Shall I?"))
        try await c.send(session: "s1", text: "hello", clientMessageId: "c-2", images: [], files: [], replyTo: nil, on: nil)
        XCTAssertEqual(conn.replies.map { [$0.text, $0.to, $0.on?.piece, $0.on?.words] }, [["at what time? [File #1]", "m5-aaaaa", "1", "Shall I?"]])
        XCTAssertEqual(conn.sent.map(\.1), ["hello"])
        try await c.react(session: "s1", message: "m5-aaaaa", piece: "1", emoji: "👍", words: "Shall I?")
        XCTAssertEqual(conn.reactions, ["m5-aaaaa 1 👍 Shall I?"])
        let thread = try await c.thread(session: "s1", message: "m5-aaaaa")
        XCTAssertEqual(thread.messages.map { [$0.id, $0.role == .bot ? "bot" : "?"] }, [["s1#5", "bot"]])
    }

    func testWorkNamesOneTaskBeforeAskingForOutput() async throws {
        let conn = FakeConnection()
        conn.answers["session.tasks"] = #"{"tasks":[{"id":"job","kind":"command","title":"Test","state":"running","startedAt":1,"failed":0,"canStop":true,"output":true,"step":"call"}],"running":1,"finished":0}"#
        conn.answers["session.taskOutput"] = #"{"command":"make test","text":"ok","cut":false}"#
        conn.answers["session.labels"] = #"{"labels":[],"making":["call:one"]}"#
        conn.answers["session.stopTask"] = #"{"stopped":1}"#
        let (c, _) = client(conn)
        let list = try await c.work("s")
        XCTAssertEqual(list.tasks.first?.step, "call")
        XCTAssertEqual(conn.calls.map(\.0), ["session.tasks"])
        let output = try await c.taskPrint("s", task: "job")
        XCTAssertEqual(output.command, "make test")
        XCTAssertEqual(output.text, "ok")
        _ = try await c.labels("s", of: ["call:one"], make: false)
        _ = try await c.labels("s", of: ["call:one"], make: true)
        _ = try await c.stopTask("s", task: "job")
        _ = try await c.stopTask("s", task: nil)
        try await c.clearTasks("s")
        let parameters = try conn.calls.map { try JSONSerialization.jsonObject(with: Data($0.1.utf8)) as? [String: Any] }
        XCTAssertEqual(parameters[1]?["task"] as? String, "job")
        XCTAssertNil(parameters[2]?["make"])
        XCTAssertEqual(parameters[3]?["make"] as? Bool, true)
        XCTAssertEqual(parameters[4]?["task"] as? String, "job")
        XCTAssertNil(parameters[5]?["task"])
        XCTAssertEqual(conn.calls.last?.0, "session.clearTasks")
    }

    func testRepositoryPickerAndOverviewUseTheirNamedMethods() async throws {
        let conn = FakeConnection()
        conn.answers["agent.folders"] = #"{"root":"home/Studio/code","parent":"home/Studio","name":"code","folders":[],"more":false,"git":{"repository":"code","branch":"main","branches":[{"name":"release"}]}}"#
        conn.answers["agent.repositories"] = #"{"signedIn":true,"repositories":[{"repo":"sample/shop","private":false}],"more":false}"#
        conn.answers["agent.clone"] = #"{"clone":"job"}"#
        conn.answers["agent.cloneStatus"] = #"{"state":"running","step":"downloading","percent":40}"#
        conn.answers["plugin.settings.get"] = #"{"settings":[{"key":"sections","value":"tasks,changes"}]}"#
        conn.answers["plugin.settings.set"] = #"{"applied":true}"#
        let (c, _) = client(conn)
        _ = try await c.startDirectory(on: "Studio", root: "home/Studio/code")
        _ = try await c.repositories(on: "Studio", refresh: true)
        let job = try await c.clone(on: "Studio", repo: "sample/shop")
        _ = try await c.cloneStatus(on: "Studio", id: job)
        try await c.stopClone(on: "Studio", id: job)
        let order = try await c.overviewOrder()
        XCTAssertEqual(order, "tasks,changes")
        try await c.saveOverviewOrder("changes,tasks")
        XCTAssertEqual(conn.calls.map(\.0), ["agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop", "plugin.settings.get", "plugin.settings.set"])
        let saved = try JSONSerialization.jsonObject(with: Data(conn.calls[6].1.utf8)) as? [String: Any]
        XCTAssertEqual(saved?["noSecret"] as? Bool, true)
        XCTAssertEqual(saved?["key"] as? String, "sections")
        XCTAssertEqual(saved?["id"] as? String, "moss/panel")
    }

    func testLibraryAskReachesTheLinkWithItsFiltersAndCursor() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let engine: any EngineClient = c
        let query = LibraryAsk("notes", kinds: ["document"], by: .bots, bot: "alpha", sort: .oldest, computer: "Studio")
        let page = try await engine.library(query, cursor: "here")
        XCTAssertEqual(conn.libraryRequest?.0, query)
        XCTAssertEqual(conn.libraryRequest?.1, "here")
        XCTAssertEqual(page.next, "next")
    }

    /// A file saved as it was opened, over whatever is there by choice, and what the environment says when it changed.
    func testAFileIsSavedAsItWasOpenedAndWhatChangedIsSaid() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        func sent() throws -> NSDictionary { try XCTUnwrap(JSONSerialization.jsonObject(with: Data(XCTUnwrap(conn.calls.last).1.utf8)) as? NSDictionary) }
        conn.answers["session.saveFile"] = #"{"saved":true,"size":3,"modified":9}"#
        let saved = try await c.saveFile(session: "c1", path: "a.txt", data: Data("abc".utf8), was: FileStamp(size: 2, modified: 5))
        XCTAssertEqual(saved, .saved(FileStamp(size: 3, modified: 9)))
        XCTAssertEqual(try sent(), ["id": "c1", "path": "a.txt", "data": "YWJj", "was": ["size": 2, "modified": 5]])
        conn.answers["session.saveFile"] = #"{"saved":false,"why":"changed"}"#
        let changed = try await c.saveFile(session: "c1", path: "a.txt", data: Data(), was: nil)
        XCTAssertEqual(changed, .changed)
        XCTAssertNil(try sent()["was"])
        conn.answers["session.saveFile"] = #"{"saved":false,"why":"gone"}"#
        let gone = try await c.saveFile(session: "c1", path: "a.txt", data: Data(), was: FileStamp(size: 2, modified: 5))
        XCTAssertEqual(gone, .gone)
        conn.hostRefusal = .timeout("no answer")
        let unanswered = try await c.saveFile(session: "c1", path: "a.txt", data: Data(), was: nil)
        XCTAssertEqual(unanswered, .unanswered)
        conn.hostRefusal = .rpc(code: -32001, words: "Laptop doesn't let another environment do this at its level", dataJSON: nil)
        do {
            _ = try await c.saveFile(session: "c1", path: "a.txt", data: Data(), was: nil)
            XCTFail("it was refused")
        } catch let refused as EnvironmentRefused { XCTAssertEqual(refused.words, "Laptop doesn't let another environment do this at its level") }
    }

    /// A page pointed at, and shown as a phone's, on the environment it is on.
    func testAPageIsPointedAtAndShownAsAPhones() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        func sent() throws -> NSDictionary { try XCTUnwrap(JSONSerialization.jsonObject(with: Data(XCTUnwrap(conn.calls.last).1.utf8)) as? NSDictionary) }
        conn.answers["browser.point"] = #"{"title":"Shop","url":"https://example.com","width":400,"height":300,"parts":[{"x":1,"y":2,"width":3.5,"height":4,"kind":"button","name":"Pay"}],"picture":{"format":"jpeg","data":"AQID"}}"#
        let page = try await c.pointAt(tab: "t1", on: "Studio")
        XCTAssertEqual(page, PageReading(title: "Shop", url: "https://example.com", size: CGSize(width: 400, height: 300), parts: [PagePart(at: CGRect(x: 1, y: 2, width: 3.5, height: 4), kind: "button", name: "Pay")], picture: Data([1, 2, 3])))
        XCTAssertEqual(try sent(), ["id": "t1", "computer": "Studio"])
        conn.answers["browser.point"] = #"{"words":"Pay now","place":"main"}"#
        let part = try await c.pointed(tab: "t1", at: .part(0), on: nil)
        XCTAssertEqual(part, PartWords(words: "Pay now", place: "main"))
        XCTAssertEqual(try sent(), ["id": "t1", "of": 0])
        _ = try await c.pointed(tab: "t1", at: .area(CGRect(x: 1, y: 2, width: 30, height: 40)), on: "Studio")
        XCTAssertEqual(try sent(), ["id": "t1", "computer": "Studio", "of": ["x": 1, "y": 2, "width": 30, "height": 40]])
        conn.answers["browser.device"] = #"{"ok":true}"#
        try await c.showPage(tab: "t1", stream: "st", as: PageDevice(kind: .tablet, width: 820, height: 1180), on: nil)
        XCTAssertEqual(try sent(), ["id": "t1", "stream": "st", "device": ["kind": "tablet", "width": 820, "height": 1180]])
        try await c.showPage(tab: "t1", stream: "st", as: nil, on: "Studio")
        XCTAssertEqual(try sent(), ["id": "t1", "stream": "st", "computer": "Studio"])
    }

    /// The cross on an agent's closing card names the card, so a newer one is left standing.
    func testAClosingCardIsPutAwayByItsOwnId() async throws {
        let conn = FakeConnection()
        conn.answers["session.putAway"] = "{}"
        let (c, _) = client(conn)
        try await c.putAway("c1", card: "card_k")
        XCTAssertEqual(conn.calls.map(\.0), ["session.putAway"])
        let sent = try XCTUnwrap(conn.calls.last?.1.data(using: .utf8))
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: sent), ["id": "c1", "card": "card_k"])
    }

    /// The message box of a coding session: read, its acts, a message told to wait, one taken back, and an older engine.
    func testTheMessageBoxIsReadAndPressed() async throws {
        let conn = FakeConnection()
        conn.answers["session.offers"] = #"{"joins":true,"compacts":true,"sideChats":true,"folders":[],"commands":[{"name":"review","description":"Look it over","kind":"command"}],"waiting":[{"seq":7,"text":"then this","images":0,"files":1}]}"#
        conn.answers["session.context"] = #"{"used":0.93,"tokens":93,"window":100}"#
        conn.answers["session.takeBack"] = #"{"text":"then this"}"#
        conn.answers["session.sideChat"] = #"{"id":"c9"}"#
        let (c, _) = client(conn)
        let box = try await c.messageBox(session: "c1")
        XCTAssertEqual(box, MessageBox(joins: true, compacts: true, sideChats: true, commands: [.init(name: "review", description: "Look it over")], waiting: [.init(seq: 7, text: "then this", files: 1)], used: 0.93, folders: []))
        let words = try await c.act(session: "c1", .takeBack(7)), chat = try await c.act(session: "c1", .sideChat)
        let none = try await c.act(session: "c1", .sendNow(8))
        try await c.act(session: "c1", .compact)
        XCTAssertEqual([words, chat, none], ["then this", "c9", nil])
        XCTAssertEqual(conn.calls.map(\.0), ["session.offers", "session.context", "session.takeBack", "session.sideChat", "session.sendWaiting", "session.compact"])
        conn.answers["session.resend"] = #"{"seq":42}"#
        let retried = try await c.retryFailedTurn("c1")
        XCTAssertEqual(retried, 42)
        XCTAssertEqual(conn.calls.last?.0, "session.resend")
        let payload = try XCTUnwrap(conn.calls.last?.1.data(using: .utf8))
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: payload), ["session": "c1"])
        try await c.sendWaiting(session: "c1", text: "later", clientMessageId: "m1", images: [], files: [])
        try await c.send(session: "c1", text: "now", clientMessageId: "m2", images: [], files: [])
        XCTAssertEqual(conn.sent.map(\.1), ["later", "now"]); XCTAssertEqual(conn.waits, ["later"])
        conn.answers["session.offers"] = #"{"joins":false,"compacts":false,"commands":[],"waiting":[]}"#
        let plain = try await c.messageBox(session: "c1")
        XCTAssertEqual(plain, MessageBox())
        // An answer that never comes: the conversation is made short in its own time, and a side chat that was begun is the one found.
        conn.hostRefusal = .timeout("no answer")
        conn.onHostCall = { conn.sessionRows = [SessionRow(id: "c10", computer: "Studio", status: .idle, startedAt: 1, updatedAt: 1, sideOf: "c1")] }
        let short = try await c.act(session: "c1", .compact)
        XCTAssertNil(short)
        conn.sessionRows = []
        let begun = try await c.act(session: "c1", .sideChat)
        XCTAssertEqual(begun, "c10")
        do { try await c.act(session: "c1", .sendNow(3)); XCTFail("not known to have gone") } catch {}
        // A new session from an answer: the same, a version of the chat isn't it.
        conn.sessionRows = []
        conn.onHostCall = { conn.sessionRows = [SessionRow(id: "c11", computer: "Studio", status: .idle, startedAt: 1, updatedAt: 1, branchOf: "c1"),
                                                SessionRow(id: "c12", computer: "Studio", status: .idle, startedAt: 1, updatedAt: 1, chat: true, version: ChatVersion(root: "c1", from: "c1", at: 3), branchOf: "c1")] }
        let went = try await c.act(session: "c1", .branch(4, .worktree))
        XCTAssertEqual(went, "c11")
        func sent() throws -> NSDictionary { try JSONSerialization.jsonObject(with: Data(XCTUnwrap(conn.calls.last { $0.0 == "session.branch" }).1.utf8)) as! NSDictionary }
        XCTAssertEqual(try sent(), ["id": "c1", "place": "worktree", "seq": 4])
        conn.onHostCall = nil
        conn.hostRefusal = LinkError.rpc(code: -32001, words: "There is no answer to go on from yet.", dataJSON: nil)
        do { try await c.act(session: "c1", .branch(nil, .folder)); XCTFail("refused") } catch { XCTAssertEqual(error as? EnvironmentRefused, EnvironmentRefused(words: "There is no answer to go on from yet.")) }
        XCTAssertEqual(try sent(), ["id": "c1", "place": "folder"])
        // A waiting message: that it isn't waiting any more is the environment's word alone.
        conn.hostRefusal = LinkError.rpc(code: -32004, words: "that message isn't waiting any more", dataJSON: nil)
        do { try await c.act(session: "c1", .takeBack(3)); XCTFail("refused") } catch { XCTAssertTrue(error is MessageNotWaiting) }
        conn.hostRefusal = .offline("not connected")
        do { try await c.act(session: "c1", .sendNow(3)); XCTFail("not reached") } catch { XCTAssertFalse(error is MessageNotWaiting) }
        conn.onHostCall = nil
        conn.hostRefusal = LinkError.rpc(code: -32601, words: "no such method", dataJSON: nil)
        do { _ = try await c.messageBox(session: "c1"); XCTFail("an older engine has none") } catch { XCTAssertTrue(error is MessageBoxNotOffered) }
    }

    /// What a person presses in a session and the environment refuses: why is its own sentence, never one of ours in its place.
    func testRefusalsOfWhatIsPressedInASessionKeepTheEnvironmentsWords() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        conn.hostRefusal = LinkError.rpc(code: -32001, words: "This session is working. Stop it first.", dataJSON: nil)
        func refused(_ what: String, _ act: () async throws -> Void) async {
            do { try await act(); XCTFail(what + " was done") } catch { XCTAssertEqual((error as? EnvironmentRefused)?.words, "This session is working. Stop it first.", what) }
        }
        await refused("the folder") { try await c.changeWork("c1", .folder("/Users/sam/notes")) }
        await refused("the style") { try await c.changeWork("c1", .style("Brief")) }
        await refused("stop") { _ = try await c.stopTask("c1", task: "tests") }
        await refused("clear") { try await c.clearTasks("c1") }
        await refused("pin") { try await c.pin("c1", seq: 3, on: true) }
        await refused("the proposal") { _ = try await c.answerProposal("c1", proposal: "p", start: true) }
        await refused("the terminal") { _ = try await c.openTerminal("c1", on: "Studio", cols: 80, rows: 24) }
        await refused("the clone") { _ = try await c.clone(on: "Studio", repo: "waifucave/moss") }
        await refused("the clone's end") { try await c.stopClone(on: "Studio", id: "clone") }
        await refused("the turn's end") { try await c.stop(session: "c1") }
        await refused("the summary") { _ = try await c.act(session: "c1", .compact) }
        await refused("the page") { _ = try await c.openPage("c1", url: "http://localhost:3000") }
        await refused("a change seen") { try await c.repositoryAction("c1", .seen(path: "a.swift", mark: "m", seen: true)) }
        await refused("the link to a pull request") { try await c.repositoryAction("c1", .unlinkPR("https://github.com/waifucave/moss/pull/1")) }
        await refused("the terminal's end") { try await c.terminalAction("c1", tab: "t", .close) }
        await refused("a private chat") { _ = try await c.beginPrivate(computer: "Studio", model: nil, effort: nil) }
        await refused("the private chat's end") { try await c.endPrivate("private-1") }
    }

    /// The engine's notices: the list is read through the link, a `notice_changed` arrives as an event, and seen and dismiss go through.
    func testNoticesAreListedChangedAndDismissed() async throws {
        let conn = FakeConnection()
        conn.noticeList = [EngineNotice(id: "n-1", text: "Two relays are on.", at: 5)]
        let (c, _) = client(conn)
        let stream = await c.events()
        let listed = try await c.notices()
        XCTAssertEqual(listed.map(\.id), ["n-1"])
        conn.push(.up)
        conn.push(.noticeChanged([EngineNotice(id: "n-2", text: "Said twice.", at: 9, count: 2)], gone: false))
        conn.push(.noticeChanged([EngineNotice(id: "n-1", text: "Two relays are on.", at: 5)], gone: true))
        var seen: [EngineEvent] = []
        var it = stream.makeAsyncIterator()
        func gone() -> Bool { seen.contains { if case .noticesChanged(_, let g) = $0 { return g }; return false } }
        while !gone(), let e = await it.next() { seen.append(e) }
        XCTAssertTrue(seen.contains(.noticesChanged([EngineNotice(id: "n-2", text: "Said twice.", at: 9, count: 2)], gone: false)))
        XCTAssertTrue(seen.contains(.noticesChanged([EngineNotice(id: "n-1", text: "Two relays are on.", at: 5)], gone: true)))
        try await c.noticesSeen(id: nil)
        try await c.noticesDismiss(id: "n-2")
        XCTAssertEqual(conn.noticeCalls, ["seen:all", "dismiss:n-2"])
    }

    /// A message read again from a page without the event that settled it keeps the mark that event gave it.
    func testAMessageReadAgainFromAnOlderPageKeepsWhatALiveEventSettled() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let queued = ChatMessage(id: "s1#5", role: .user, text: "later", at: 1, delivery: .queued)
        conn.pages = [nil: LinkPage(session: "s1", items: [(3, .message(ChatMessage(id: "s1#3", role: .user, text: "first", at: 0))), (5, .message(queued))], hasMore: false)]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.push(.up)
        conn.push(.sessionItem(session: "s1", seq: 5, item: .message(queued)))
        conn.push(.sessionItem(session: "s1", seq: 7, item: .delivery(messages: [5], change: .notDelivered, why: "its turn failed")))
        var it = stream.makeAsyncIterator()
        while let e = await it.next() { if case .delivered = e { break } }
        let page = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertNil(page.messages.first { $0.id == "s1#3" }?.delivery)
        XCTAssertEqual(page.messages.first { $0.id == "s1#5" }?.delivery?.label, "Not delivered: its turn failed")
    }

    /// An answer whose question is in a page not loaded: the client reads back for the question's words (once), so the
    /// answer's caption names it.
    func testAnAnswerNamesItsQuestionFromAnOlderPage() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let asked = ChatMessage(id: "s1#2", role: .question, text: "Which colour?", at: 1,
                                question: AskedQuestion(callId: "ask_7", text: "Which colour?", options: ["Green"]))
        let answer = ChatMessage(id: "s1#9", role: .user, text: "Green", at: 5, answersQuestion: "ask_7")
        conn.pages = [nil: LinkPage(session: "s1", items: [(9, .message(answer))], hasMore: true),
                      9: LinkPage(session: "s1", items: [(2, .message(asked))], hasMore: false)]
        let (c, _) = client(conn)
        let page = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(page.messages.first?.answersQuestionText, "Which colour?", "named from the older page")
        XCTAssertEqual(conn.pagesRead, [nil, 9], "one page read back")
        _ = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(conn.pagesRead, [nil, 9, nil], "known now: nothing read back again")
    }

    /// The message the bot gets is written for the bot: the person sees what they answered, each answer under its question, and a skip as a skip.
    func testAnAnswerShowsWhatThePersonGaveNotTheWordsWrittenForTheBot() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let raw = "My answers to your questions:\n- \"Which folder?\" (options: \"Work\"): chose \"Work\"\n- \"What should it do?\": their own words: Anything"
        func asked(_ id: String, _ seq: Int, _ texts: [String]) -> (UInt64, LinkItem) {
            (UInt64(seq), .message(ChatMessage(id: "s1#\(seq)", role: .question, text: texts[0], at: 1, question: AskedQuestion(callId: id, parts: texts.map { .init(text: $0, options: []) }))))
        }
        func said(_ id: String, _ seq: Int) -> (UInt64, LinkItem) { (UInt64(seq), .message(ChatMessage(id: "s1#\(seq)", role: .user, text: raw, at: 5, answersQuestion: id))) }
        conn.pages = [nil: LinkPage(session: "s1", items: [
            asked("two", 1, ["Which folder?", "What should it do?"]),
            (2, .questionResolved(callId: "two", state: .answered, answers: [.init(question: "What should it do?", answer: "Anything"), .init(question: "Which folder?", answer: "Work")])), said("two", 3),
            asked("one", 4, ["Which folder?"]), (5, .questionResolved(callId: "one", state: .answered, answers: [.init(question: "Which folder?", answer: "Work")])), said("one", 6),
            asked("skip", 7, ["Which folder?"]), (8, .questionResolved(callId: "skip", state: .skipped, answers: [])), said("skip", 9),
        ], hasMore: false)]
        let (c, _) = client(conn)
        let page = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        let mine = page.messages.filter { $0.role == .user }
        XCTAssertEqual(mine[0].answers, [.init(question: "Which folder?", answer: "Work"), .init(question: "What should it do?", answer: "Anything")])
        XCTAssertEqual(mine.map(\.text), ["Which folder?\nWork\n\nWhat should it do?\nAnything", "Work", "Skipped"])
    }

    /// A coding session's answer is told nowhere but in the end of its question: it stands with the question, on a page and live.
    func testACodingSessionsAnswerStandsWithItsQuestion() async throws {
        let conn = FakeConnection()
        let asked = ChatMessage(id: "c1#1", role: .question, text: "Which one?", at: 1, question: AskedQuestion(callId: "q", parts: [.init(text: "Which one?", options: ["Postgres"])]))
        conn.pages = [nil: LinkPage(session: "c1", items: [(1, .message(asked)), (2, .questionResolved(callId: "q", state: .answered, answers: [.init(question: "Which one?", answer: "Postgres")]))], hasMore: false)]
        let (c, _) = client(conn)
        let page = try await c.history(session: "c1", before: nil, limit: 60)
        XCTAssertEqual(page.messages.first?.question?.given, [.init(question: "Which one?", answer: "Postgres")])
        XCTAssertEqual(page.messages.first?.question?.state, .answered)
    }

    func testSearchingDoesNotFollowOrAdvanceAConversation() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        conn.pages = [
            nil: LinkPage(session: "s1", items: [(10, .message(ChatMessage(id: "s1#10", role: .agent, text: "Now", at: 9)))], hasMore: true),
            10: LinkPage(session: "s1", items: [(5, .message(ChatMessage(id: "s1#5", role: .agent, text: "Earlier", at: 1)))], hasMore: true)
        ]
        let (reader, _) = client(conn)
        let first = try await reader.searchPage(bot: "alpha", cursor: nil)
        XCTAssertEqual(first.next, 10)
        XCTAssertTrue(conn.attachSince.isEmpty)
        _ = try await reader.conversation(bot: "alpha", before: nil, limit: 60)
        let older = try await reader.searchPage(bot: "alpha", cursor: first.next)
        XCTAssertEqual(older.messages.first?.text, "Earlier")
        _ = try await reader.conversation(bot: "alpha", before: 9, limit: 60)
        XCTAssertEqual(conn.pagesRead, [nil, nil, 10, 10])
    }

    /// 300 calls since the last message, on an engine that gives them as they are: read on back to the messages before them.
    func testAPageIsReadOnBackToAMessageOrToWhatIsShown() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        conn.log = (0..<130).map { .message(ChatMessage(id: "s1#\($0)", role: $0 % 2 == 0 ? .user : .agent, text: "m\($0)", at: Int64($0))) } + Array(repeating: .other, count: 900)
        let (c, _) = client(conn)
        let page = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(page.messages.map(\.text), (70..<130).map { "m\($0)" })
        XCTAssertEqual(page.messages.last?.role, .bot)
        XCTAssertTrue(page.hasMore)
        XCTAssertEqual([page.low, page.high], [70, 1029])
        XCTAssertEqual(conn.pagesRead.count, 16)
        // Read again: only as far back as what is shown.
        conn.pagesRead = []
        conn.log! += Array(repeating: .other, count: 90)
        let again = try await c.conversation(bot: "alpha", before: nil, limit: 60, from: nil, back: 1029)
        XCTAssertEqual(conn.pagesRead, [nil, 1060])
        XCTAssertEqual([again.low, again.high], [1000, 1119])
        XCTAssertTrue(again.messages.isEmpty)
        // Further back from where the conversation begins, though the newest page was read since.
        let older = try await c.conversation(bot: "alpha", before: 70, limit: 60, from: 70, back: nil)
        XCTAssertEqual(older.messages.map(\.text), (10..<70).map { "m\($0)" })
    }

    func testPagesByPlaceForTheScreensTime() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let (c, _) = client(conn)
        let page = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(page.messages.map(\.role), [.bot])
        XCTAssertTrue(page.hasMore)
        XCTAssertTrue(conn.calls.contains { $0.0 == "session.attach" }, "the conversation is followed live")
    }

    /// A bot whose session isn't known yet (its list couldn't be read): the page says the session, so it is followed then and the page read once
    /// more behind the follow. Nothing falls between the two.
    func testABotWhoseSessionThePageNamesIsReadOnceMoreBehindTheFollow() async throws {
        let conn = FakeConnection()
        conn.pages = [nil: LinkPage(session: "s1", items: [(10, .message(ChatMessage(id: "s1#10", role: .agent, text: "Hi", at: 1)))], hasMore: false)]
        let (c, _) = client(conn)
        let page = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(page.messages.map(\.text), ["Hi"])
        XCTAssertEqual(conn.pagesRead, [nil, nil])
        XCTAssertFalse(conn.attachSince.isEmpty)
    }

    /// After a reconnect a followed conversation is followed again from the last event seen: the core replays what was
    /// missed, so nothing past the newest page is lost; and the newest page is not read again over those replays.
    func testAReconnectFollowsAgainFromTheLastEventSeen() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        conn.answers["session.attach"] = #"{"lastSeq":10}"#
        conn.pages = [nil: LinkPage(session: "s1", items: [(10, .message(ChatMessage(id: "s1#10", role: .agent, text: "Hi", at: 1)))], hasMore: false)]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(conn.attachSince, [nil], "first followed from now")
        // A live event past the attach point, then the link drops and comes back.
        conn.push(.sessionItem(session: "s1", seq: 12, item: .other))
        conn.push(.up)
        var seen: [EngineEvent] = []
        var it = stream.makeAsyncIterator()
        while let e = await it.next() {
            if case .statusLine = e { break }
            seen.append(e)
        }
        XCTAssertEqual(conn.attachSince, [nil, 12], "followed again from the last seq seen")
        XCTAssertFalse(seen.contains { if case .message = $0 { return true }; return false }, "no page read over the replay: no message twice")
        XCTAssertEqual(conn.pagesRead, [nil], "only the first page, read when the conversation opened")
    }

    /// A conversation that shows records the computer set aside (seqs from 2^50, `EarlierShown`) is followed again after a
    /// reconnect from the log's own last seq: the core replays everything missed, not only its newest records.
    func testAReconnectAfterShownSetAsideRecordsFollowsFromTheLogsOwnSeq() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        conn.answers["session.attach"] = #"{"lastSeq":10}"#
        let base = UInt64(EarlierShown.base)
        conn.pages = [nil: LinkPage(session: "s1", items: [
            (10, .message(ChatMessage(id: "s1#10", role: .agent, text: "Hi", at: 1))),
            (base, .message(ChatMessage(id: "s1#\(base)", role: .note, text: "Earlier on iPhone", at: 2))),
            (base + 1, .message(ChatMessage(id: "s1#\(base + 1)", role: .user, text: "set aside", at: 1))),
        ], hasMore: true)]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        conn.push(.sessionItem(session: "s1", seq: 12, item: .other))
        conn.push(.sessionItem(session: "s1", seq: base + 1, item: .other))
        conn.push(.up)
        var it = stream.makeAsyncIterator()
        while let e = await it.next() { if case .statusLine = e { break } }
        XCTAssertEqual(conn.attachSince, [nil, 12], "followed again from the log's last seq, never a shown one")
        // The page before goes on from the log's oldest place, not a shown record's.
        _ = try await c.conversation(bot: "alpha", before: 1, limit: 60)
        XCTAssertEqual(conn.pagesRead, [nil, 10])
    }

    /// Events went past before the phone read them (the core's `Lagged`): the cards are read again from the engine's list
    /// (a new one drawn, a settled one gone), and an open conversation reads its page again, filling its gap.
    @MainActor
    func testMissedEventsReadTheCardsAndTheOpenConversationAgain() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        conn.answers["session.attach"] = #"{"lastSeq":3}"#
        conn.pages = [nil: LinkPage(session: "s1", items: [(3, .message(ChatMessage(id: "s1#3", role: .agent, text: "Hi", at: 1)))], hasMore: false)]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = await c.pairedComputer
        conn.push(.up)
        conn.push(.pendingCards([shown("card_old")]))
        var it = stream.makeAsyncIterator()
        while let e = await it.next() { if case .cardRequested(let k) = e, k.id == "card_old" { break } }
        let m = ConversationModel(source: .bot(Bot(id: "alpha", name: "Alpha", mainSession: "s1")), client: c)
        await m.load()
        XCTAssertEqual(m.messages.map(\.text), ["Hi"])
        // While events were dropped: a record the phone never heard, a card settled, another raised.
        conn.pages = [nil: LinkPage(session: "s1", items: [
            (3, .message(ChatMessage(id: "s1#3", role: .agent, text: "Hi", at: 1))),
            (4, .message(ChatMessage(id: "s1#4", role: .agent, text: "missed", at: 2))),
        ], hasMore: false)]
        conn.answers["card.list"] = #"{"cards":[{"id":"card_new"}]}"#
        conn.push(.lagged)
        var resolved = false, raised = false
        while !(resolved && raised), let e = await it.next() {
            m.apply(e)
            if case .cardResolved(let id) = e, id == "card_old" { resolved = true }
            if case .cardRequested(let k) = e, k.id == "card_new" { raised = true }
        }
        await m.rereadTask?.value
        XCTAssertEqual(m.messages.map(\.text), ["Hi", "missed"], "the open conversation filled its gap")
        let cards = try await c.cards()
        XCTAssertEqual(cards.map(\.id), ["card_new"])
    }

    /// MOSS Code's tab bar follows several sessions at once. When the app comes back and the link is dialled again, every
    /// followed session is followed again, each from the last event seen in it, in one pass (none twice, none left out).
    func testAReconnectFollowsEverySessionAgainFromItsOwnLastEventInOnePass() async throws {
        let conn = FakeConnection()
        conn.answers["session.attach"] = #"{"lastSeq":10}"#
        let (c, _) = client(conn)
        let stream = await c.events()
        for s in ["s1", "s2", "s3"] { _ = try await c.history(session: s, before: nil, limit: 60) }
        XCTAssertEqual(conn.attachSince, [nil, nil, nil], "each followed from now when first read")
        conn.push(.sessionItem(session: "s1", seq: 12, item: .other))
        conn.push(.sessionItem(session: "s3", seq: 11, item: .other))
        conn.push(.up)
        var lines = 0
        var it = stream.makeAsyncIterator()
        while lines < 3, let e = await it.next() { if case .statusLine = e { lines += 1 } }
        XCTAssertEqual(conn.attachSince, [nil, nil, nil, 12, 10, 11], "one pass, in the order followed, each from its own last seq")
    }

    /// The bar's 16 sessions stay followed when more conversations are opened beside them, and are all in the reconnect pass.
    func testTheBarsSessionsStayFollowedWhileOthersAreOpened() async throws {
        let conn = FakeConnection()
        conn.answers["session.attach"] = #"{"lastSeq":10}"#
        let (c, _) = client(conn)
        let stream = await c.events()
        let bar = (1...16).map { "b\($0)" }
        for s in bar { _ = try await c.history(session: s, before: nil, limit: 60) }
        await c.keepFollowing(bar)
        for i in 1...20 { _ = try await c.history(session: "o\(i)", before: nil, limit: 60) }
        let detached = conn.calls.filter { $0.0 == "session.detach" }.map(\.1)
        XCTAssertEqual(detached.count, 4, "room was made from the oldest conversations that are not the bar's (o1 to o4)")
        XCTAssertFalse(detached.contains { $0.contains("\"b") }, "no bar session was detached; detached: \(detached)")
        // The link drops and comes back: every bar session is followed again.
        let before = conn.calls.count
        conn.push(.up)
        var lines = 0
        var it = stream.makeAsyncIterator()
        while lines < 32, let e = await it.next() { if case .statusLine = e { lines += 1 } }
        let again = conn.calls.dropFirst(before).filter { $0.0 == "session.attach" }.map(\.1)
        for s in bar { XCTAssertTrue(again.contains { $0.contains("\"\(s)\"") }, "\(s) is in the reconnect pass; pass: \(again)") }
        XCTAssertEqual(again.count, 32)
    }

    /// A conversation used again goes to the back of the line, so the most recently used stay followed.
    func testAConversationUsedAgainIsTheLastToBeLetGo() async throws {
        let conn = FakeConnection()
        conn.answers["session.attach"] = #"{"lastSeq":10}"#
        let (c, _) = client(conn)
        for i in 1...32 { _ = try await c.history(session: "s\(i)", before: nil, limit: 60) }
        _ = try await c.history(session: "s1", before: nil, limit: 60)   // used again
        _ = try await c.history(session: "s33", before: nil, limit: 60)  // one more than there is room for
        let detached = conn.calls.filter { $0.0 == "session.detach" }.map(\.1)
        XCTAssertEqual(detached.count, 1)
        XCTAssertTrue(detached[0].contains("\"s2\""), "s2 was the oldest not used again; s1 stayed")
    }

    /// An icon the person picks goes to the engine and shows on the session's row; clearing it leaves none, and a phone
    /// draws its own default pick for a session without one (or with an id it doesn't know).
    func testSettingAnIconShowsOnTheSessionsRowAndClearingFallsBackToTheDefault() async throws {
        let conn = FakeConnection()
        conn.sessionRows = [SessionRow(id: "s9", computer: "Studio", title: "Work", status: .idle, startedAt: 1, updatedAt: 1)]
        let (c, _) = client(conn)
        try await c.setSessionIcon(session: "s9", icon: "rocket")
        let withIcon = try await c.sessions().first
        XCTAssertEqual(withIcon?.icon, "rocket")
        XCTAssertEqual(SessionIcons.shown(icon: withIcon?.icon, session: "s9"), "rocket")
        try await c.setSessionIcon(session: "s9", icon: nil)
        let cleared = try await c.sessions().first
        XCTAssertNil(cleared?.icon)
        XCTAssertEqual(SessionIcons.shown(icon: cleared?.icon, session: "s9"), SessionIcons.defaultID(for: "s9"))
        try await c.setSessionIcon(session: "s9", icon: "from-a-newer-app")
        let unknown = try await c.sessions().first
        XCTAssertEqual(unknown?.icon, "from-a-newer-app", "the engine keeps what the person's other app chose")
        XCTAssertEqual(SessionIcons.shown(icon: unknown?.icon, session: "s9"), SessionIcons.defaultID(for: "s9"), "an id this phone doesn't have draws its default")
    }

    /// A phone sets the level through the core; a raise during a turn says it applies at its end; an older engine's
    /// -32601 reads as `LevelNotOffered`, not as a silent failure.
    func testSettingTheApprovalLevelAndAnOlderEnginesRefusal() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let plain = try await c.setSessionLevel(session: "s9", level: "accept-edits", confirmed: false)
        XCTAssertFalse(plain.appliesWhenTurnEnds)
        XCTAssertEqual(conn.levelAsked.first?.1, "accept-edits")
        conn.levelAtTurnEnd = true
        let later = try await c.setSessionLevel(session: "s9", level: "automatic", confirmed: true)
        XCTAssertTrue(later.appliesWhenTurnEnds)
        XCTAssertEqual(conn.levelAsked.map(\.2), [false, true], "fully automatic is asked with the person's confirmation, the other level without")
        conn.levelRefusal = .rpc(code: -32001, words: "This session is archived.", dataJSON: nil)
        do {
            _ = try await c.setSessionLevel(session: "s9", level: "ask", confirmed: false)
            XCTFail("the change was refused")
        } catch let refusal as EnvironmentRefused { XCTAssertEqual(refusal.words, "This session is archived.") }
        conn.levelRefusal = nil
        conn.refusesLevel = true
        do { _ = try await c.setSessionLevel(session: "s9", level: "ask", confirmed: false); XCTFail("an older engine refuses it") } catch is LevelNotOffered {}
    }

    func testTheEnginesReasonsAreToldApart() {
        XCTAssertEqual(CoreEngineClient.answerError("the card was already answered, or its time ran out", expired: false), .answeredElsewhere)
        XCTAssertEqual(CoreEngineClient.answerError("the card was already answered, or its time ran out", expired: true), .expired)
        XCTAssertEqual(CoreEngineClient.answerError("the card changed since it was shown", expired: false), .changed)
        XCTAssertEqual(CoreEngineClient.answerError("the answer's time is too far from this environment's", expired: false), .refused("the answer's time is too far from this environment's"))
    }

    func testATimedOutAnswerCountsOnlyWithTheOptionSent() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = await c.pairedComputer
        conn.push(.up)
        conn.push(.pendingCards([shown("card_t00001")]))
        var it = stream.makeAsyncIterator()
        var got: Card?
        while got == nil, let e = await it.next() { if case .cardRequested(let card) = e { got = card } }
        let card = try XCTUnwrap(got)
        conn.answerTimesOut = true
        conn.answers["card.get"] = #"{"card":{},"outcome":"denied","option":"deny"}"#
        do { try await c.answer(card: card, option: card.options[0]); XCTFail("another option settled it") } catch let e as CardAnswerError { XCTAssertEqual(e, .answeredElsewhere) }
    }

    func testATimedOutMakeIsLookedForBeforeAnother() async throws {
        let conn = FakeConnection()
        conn.createTimesOut = true
        let (c, _) = client(conn)
        do { _ = try await c.createBot(name: "Gamma", model: nil); XCTFail("no answer, nothing listed") } catch is MayHaveReached {}
        // It turns out it was made: the second tap finds it and makes none.
        conn.botList = [Bot(id: "gamma", name: "Gamma", mainSession: "b_gamma")]
        conn.createTimesOut = false
        let b = try await c.createBot(name: "Gamma", model: nil)
        XCTAssertEqual(b.id, "gamma")
        XCTAssertEqual(conn.creates, 1, "one make only")
    }

    func testASecondMakeWhileTheFirstStillLooksEndsWellToo() async throws {
        let conn = FakeConnection()
        conn.createTimesOut = true
        let (c, _) = client(conn)
        do { _ = try await c.createBot(name: "Gamma", model: nil); XCTFail("no answer, nothing listed") } catch is MayHaveReached {}
        conn.botList = [Bot(id: "gamma", name: "Gamma", mainSession: "b_gamma")]
        conn.createTimesOut = false
        // The list is slow: the second tap arrives while the first still waits for it.
        conn.botsTake = .milliseconds(300)
        async let first = c.createBot(name: "Gamma", model: nil)
        async let second = c.createBot(name: "Gamma", model: nil)
        let made = try await [first.id, second.id]
        XCTAssertEqual(made, ["gamma", "gamma"])
        XCTAssertEqual(conn.creates, 1, "one make only")
    }

    func testARefusedChatStartSaysWhichChoiceWasRefused() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let request = StartRequest(backend: "moss-code", computer: "Studio", root: "", chat: true)
        for code: Int64 in [-32602, -32001] {
            conn.startRefusal = .rpc(code: code, words: "Choose an available model.", dataJSON: nil)
            do { _ = try await c.startSession(request); XCTFail("the choice was refused") }
            catch let refusal as EnvironmentRefused { XCTAssertEqual(refusal.words, "Choose an available model.") }
        }
    }

    func testASecondStartWhileTheFirstStillLooksEndsWellToo() async throws {
        let conn = FakeConnection()
        conn.startTimesOut = true
        let (c, _) = client(conn)
        let request = StartRequest(backend: "moss-code", computer: "Studio", root: "home/Studio/shop")
        do { _ = try await c.startSession(request); XCTFail("no answer, nothing listed") } catch is MayHaveReached {}
        var made = SessionRow(id: "c20", computer: "Studio", status: .idle, startedAt: Int64(Date().timeIntervalSince1970 * 1000), updatedAt: 1)
        made.root = request.root; made.backend = request.backend
        conn.sessionRows = [made]
        conn.startTimesOut = false
        conn.sessionsTake = .milliseconds(300)
        async let first = c.startSession(request)
        async let second = c.startSession(request)
        let both = try await [first, second]
        XCTAssertEqual(both, ["c20", "c20"])
        XCTAssertEqual(conn.starts, 1, "one start only")
    }

    func testWhatANewBotShouldDoGoesWithItsMake() async throws {
        let conn = FakeConnection()
        conn.makes = true
        let (c, _) = client(conn)
        _ = try await c.createBot(name: "Cook", model: nil, instructions: "Plan our meals.")
        _ = try await c.createBot(name: "Cook", model: nil)
        XCTAssertEqual(conn.instructionsSent, ["Plan our meals.", nil])
    }

    func testABotFoundAfterATimedOutMakeGetsTheWordsOfTheSecondTry() async throws {
        let conn = FakeConnection()
        conn.createTimesOut = true
        conn.answers["bot.instructions.set"] = #"{"applied":true}"#
        let (c, _) = client(conn)
        do { _ = try await c.createBot(name: "Gamma", model: nil, instructions: "One"); XCTFail("no answer, nothing listed") } catch is MayHaveReached {}
        conn.botList = [Bot(id: "gamma", name: "Gamma", mainSession: "b_gamma")]
        _ = try await c.createBot(name: "Gamma", model: nil, instructions: "Two")
        let set = conn.calls.last { $0.0 == "bot.instructions.set" }
        XCTAssertEqual(set?.1, #"{"id":"gamma","text":"Two"}"#)
        XCTAssertEqual(conn.creates, 1)
    }

    @MainActor
    func testArchivedSessionKeepsTheDraftAndAsksForRestore() async {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        conn.sendFailure = .rpc(code: -32600, words: "This session is archived. Restore it first.", dataJSON: nil)
        let model = ConversationModel(source: .session(SessionRow(id: "c1", computer: "Studio", status: .idle, startedAt: 1, updatedAt: 1)), client: c)
        model.draft = "Continue"
        let sent = await model.send()
        XCTAssertFalse(sent)
        XCTAssertEqual(model.errorText, "This session is archived. Restore it first.")
        XCTAssertEqual(model.draft, "Continue")
    }

    func testASendNamesItsAttachmentsInTheText() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        try await c.send(session: "s1", text: "Look", clientMessageId: "m1", images: ["staged/1.png"], files: ["bots/a/f.pdf"])
        XCTAssertEqual(conn.sent.first?.1, "Look [Image #1] [File #1]")
        try await c.send(session: "s1", text: "", clientMessageId: "m2", images: ["staged/2.png"], files: [])
        XCTAssertEqual(conn.sent.last?.1, "[Image #1]", "a picture without a word")
    }

    func testUnpairForgetsEveryComputerAndWipesTheStore() async throws {
        let conn = FakeConnection()
        final class Flag: @unchecked Sendable { var wiped = false }
        let flag = Flag()
        let (c, core) = client(conn, wiped: { flag.wiped = true })
        _ = await c.pairedComputer
        await c.unpair()
        XCTAssertTrue(core.computers.isEmpty)
        XCTAssertTrue(flag.wiped, "the device's own keys go too")
    }

    func testWatchingATabGoesThroughTheLinkAndAnOlderEngineSaysSo() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        do { _ = try await c.watchableTabs(); XCTFail("no such door here") } catch let e as NotAvailableYet { XCTAssertEqual(e.method, "browser.watchable") }
        do { _ = try await c.watchTab(id: "t1"); XCTFail("no such door here") } catch let e as NotAvailableYet { XCTAssertEqual(e.method, "browser.stream") }
        conn.watchOffered = true
        conn.tabs = [ViewableTab(id: "t1", computer: "Studio", owner: .bot("alpha"), title: "A page", url: "https://example.com")]
        let tabs = try await c.watchableTabs()
        XCTAssertEqual(tabs.map(\.id), ["t1"])
        let w = try await c.watchTab(id: "t1")
        XCTAssertEqual(conn.watched, ["t1"])
        let first = await w.nextPiece()
        XCTAssertEqual(first, .config(codec: .jpeg, width: 10, height: 10, codecString: "jpeg"))
        w.stop()
    }

    func testATabsPictureIsAskedForByWhatIsHereAndEachRefusalIsToldApart() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        conn.answers["browser.picture"] = #"{"image":{"number":4,"width":2,"height":1,"data":"/9j/2Q=="}}"#
        let first = try await c.tabPicture(id: "t1", after: nil, on: nil)
        XCTAssertEqual(first, TabPicture(number: 4, jpeg: Data([0xff, 0xd8, 0xff, 0xd9])))
        conn.answers["browser.picture"] = "{}"
        let same = try await c.tabPicture(id: "t1", after: 4, on: "Laptop")
        XCTAssertNil(same)
        let asked = try conn.calls.filter { $0.0 == "browser.picture" }.map { try XCTUnwrap(JSONSerialization.jsonObject(with: Data($0.1.utf8)) as? NSDictionary) }
        XCTAssertEqual(asked, [["id": "t1"], ["id": "t1", "after": 4, "computer": "Laptop"]])
        conn.hostRefusal = .rpc(code: -32004, words: "there's no tab t1", dataJSON: nil)
        do { _ = try await c.tabPicture(id: "t1", after: nil, on: nil); XCTFail("the tab is gone") } catch is TabGone {}
        // (-32600: another environment, whose MOSS is older.)
        for code: Int64 in [-32601, -32600] {
            conn.hostRefusal = .rpc(code: code, words: "no", dataJSON: nil)
            do { _ = try await c.tabPicture(id: "t1", after: nil, on: "Laptop"); XCTFail("no such call there") } catch is TabPicturesNotOffered {}
        }
        conn.hostRefusal = .offline("not connected")
        do { _ = try await c.tabPicture(id: "t1", after: nil, on: nil); XCTFail("out of reach") } catch let e as LinkError { XCTAssertEqual(e, .offline("not connected")) }
        conn.hostRefusal = nil
        conn.answers["browser.picture"] = #"{"loading":true}"#
        do { _ = try await c.tabPicture(id: "t1", after: 4, on: nil); XCTFail("the page has no picture yet") } catch is TabPageLoading {}
        conn.hostRefusal = .rpc(code: -32600, words: "The page has changed.", dataJSON: nil)
        do { _ = try await c.pointed(tab: "t1", at: .part(0), on: nil); XCTFail("the page went on") } catch is PageChanged {}
    }

    func testAnEngineWithoutThePhoneDoorsSaysSo() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let offers = try await c.composerOffers(session: "s1", kind: .bot)
        XCTAssertTrue(offers.isEmpty, "no rows where the engine offers nothing")
        do { _ = try await c.createBot(name: "N", model: nil); XCTFail("no such door here") } catch let e as NotAvailableYet { XCTAssertEqual(e.method, "bot.create") }
        do { _ = try await c.stageImage(session: "s1", data: Data([0x89, 0x50, 0x4E, 0x47])); XCTFail("a picture where none is offered") } catch is NotAvailableYet {}
        conn.offersOffered = true
        let offered = try await c.composerOffers(session: "s1", kind: .bot)
        XCTAssertTrue(offered.pictures)
        let path = try await c.stageImage(session: "s1", data: Data([0x89, 0x50, 0x4E, 0x47]))
        XCTAssertEqual(path, "staged/1.png")
        do { _ = try await c.stageFile(session: "s1", name: "f", data: Data([1])); XCTFail("a file where only pictures are offered") } catch is NotAvailableYet {}
    }

    func testSettingsOwnPagesGoByTheirOwnCallsAndATypedValueNeverByThePlainOne() async throws {
        let conn = FakeConnection()
        conn.answers["reads.list"] = #"{"rules":["Read(~/Private/**)"]}"#
        let (c, _) = client(conn)
        _ = await c.pairedComputer
        let rules = try await c.host(.reads)
        XCTAssertEqual(rules.map(\.place), ["~/Private"])
        let value = UUID().uuidString
        try await c.saveSecret(name: "mail", purpose: "Send the digest", value: value)
        let taken = try await c.saveProviderKey(plugin: "moss/model-mistral", index: 0, key: value)
        XCTAssertTrue(taken)
        XCTAssertEqual(conn.privateWrites, 2)
        XCTAssertFalse(conn.calls.contains { $0.1.contains(value) })
        conn.hostRefusal = .rpc(code: -32010, words: "", dataJSON: nil)
        do { _ = try await c.host(.reads); XCTFail("an older MOSS keeps these to its window") } catch is HostSettingsNotOffered {}
    }

    func testAKeyForASettingGoesOnceOverTheLiveLinkAndNotAtAllToAnOlderMoss() async throws {
        let conn = FakeConnection()
        conn.helloFeatures = ["settings.list"]
        let (c, _) = client(conn)
        _ = await c.pairedComputer
        let value = UUID().uuidString, id = "plugin:moss/github.token"
        do { _ = try await c.saveSettingKey(computer: "Studio", id: id, value: value); XCTFail("an older MOSS is sent no key") } catch is KeyNeedsUpdate {}
        XCTAssertEqual(conn.privateWrites, 0)
        conn.helloFeatures = ["settings.list", "settings.secret"]
        let saved = try await c.saveSettingKey(computer: "Studio", id: id, value: value)
        XCTAssertEqual(saved.set, true); XCTAssertNil(saved.value)
        let removed = try await c.saveSettingKey(computer: "Studio", id: id, value: nil)
        XCTAssertEqual(removed.set, false)
        conn.linkState = .down
        do { _ = try await c.saveSettingKey(computer: "Studio", id: id, value: value); XCTFail("never held for a dial") } catch is NotSaved {}
        XCTAssertEqual(conn.privateWrites, 2)
        XCTAssertTrue(conn.settingsSetCalls.isEmpty)
        XCTAssertFalse(conn.calls.contains { $0.1.contains(value) })
    }

    func testNotNowConsumesOnlyTheRequestShownOnThisLink() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let prompt = PrivatePrompt(request: UUID().uuidString, bot: "alpha", name: "Forecast", purpose: "Weather", replacing: false)
        // Before there is a link nobody says that nothing waits.
        do { _ = try await c.secretPending(); XCTFail("nobody answered") } catch is PrivateEntryUnavailable {}
        _ = await c.pairedComputer
        conn.privateRequests = [prompt]
        do { _ = try await c.secretRefuse(prompt); XCTFail("unseen request") } catch is PrivateEntryUnavailable {}
        _ = try await c.secretPending()
        let refused = try await c.secretRefuse(prompt)
        XCTAssertTrue(refused && conn.privateRequests.isEmpty)
        do { _ = try await c.secretRefuse(prompt); XCTFail("repeated request") } catch is PrivateEntryUnavailable {}
        XCTAssertEqual(conn.privateWrites, 0)
    }

    func testPrivateEntryRequiresTheShownRequestOnTheLiveLink() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        let prompt = PrivatePrompt(request: UUID().uuidString, bot: "alpha", name: "Forecast", purpose: "Weather", replacing: false)
        conn.privateRequests = [prompt]
        let stream = await c.events()
        _ = await c.pairedComputer
        let rows = try await c.secretPending()
        XCTAssertEqual(rows, [prompt])
        conn.push(.secretPromptsChanged)
        for await event in stream {
            if case .secretPromptsChanged = event { break }
        }
        do {
            _ = try await c.secretSubmit(prompt, value: UUID().uuidString)
            XCTFail("stale request")
        } catch is PrivateEntryUnavailable {}
        XCTAssertEqual(conn.privateWrites, 0)
        _ = try await c.secretPending()
        let saved = try await c.secretSubmit(prompt, value: UUID().uuidString)
        XCTAssertTrue(saved)
        do {
            _ = try await c.secretSubmit(prompt, value: UUID().uuidString)
            XCTFail("repeated request")
        } catch is PrivateEntryUnavailable {}
        XCTAssertEqual(conn.privateWrites, 1)
    }

    func testWhatIsNoPageOfSettingsAsksForItsOwnEnvironmentAlone() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        conn.helloFeatures = ["settings.list"]
        func environment(_ name: String, own: Bool) -> SettingsComputerList { SettingsComputerList(computer: name, device: "\(name.lowercased())0000000001", isSelf: own, online: true, asOf: 10, entries: []) }
        conn.settingsEnvironments = [environment("Studio", own: true), environment("Beta", own: false)]
        for _ in 0..<3 { let own = try await c.ownSettings(); XCTAssertEqual(own?.computer, "Studio") }
        XCTAssertEqual(conn.settingsListed, [nil, "Studio", "Studio"])
        // A page of settings that is open reads every environment's, and says that it does.
        let shown = try await c.settingsLook()
        XCTAssertEqual(shown.map(\.computer), ["Studio", "Beta"])
        XCTAssertEqual(conn.settingsLooks, 1)
        // Given another name meanwhile.
        conn.settingsEnvironments = [environment("Desk", own: true), environment("Beta", own: false)]
        let renamed = try await c.ownSettings()
        XCTAssertEqual(renamed?.computer, "Desk")
        XCTAssertEqual(conn.settingsListed.suffix(2), ["Studio", nil])
    }

    func testSettingsChecksHelloFeatureMapsRefusalsAndForwardsEvents() async throws {
        let conn = FakeConnection()
        let (c, _) = client(conn)
        // Lacks "settings.list" in hello features -> older MOSS.
        do { _ = try await c.settingsList(computer: nil); XCTFail("older MOSS must throw SettingsNotOffered") } catch is SettingsNotOffered {}

        // With feature advertised: calls succeed and refusals surface the engine's words.
        conn.helloFeatures = ["settings.list"]
        let entry = SettingsEntry(id: "ui.appearance", section: "appearance", title: "Light or dark", kind: "choice", value: .text("dark"))
        conn.settingsEnvironments = [SettingsComputerList(computer: "Studio", device: "studio0000000001", isSelf: true, online: true, asOf: 10, entries: [entry])]
        conn.settingsChoicesList = [SettingChoice(value: .text("m1"), title: "M1")]

        let list = try await c.settingsList(computer: nil)
        XCTAssertEqual(list.map(\.computer), ["Studio"])
        let choices = try await c.settingsChoices(computer: "Studio", list: "models")
        XCTAssertEqual(choices.choices.map(\.title), ["M1"])
        XCTAssertTrue(choices.more)
        let updated = try await c.settingsSet(computer: "Studio", id: "ui.appearance", value: .text("light"), confirmed: false)
        XCTAssertEqual(updated.value, .text("light"))
        XCTAssertEqual(conn.settingsSetCalls.count, 1)

        conn.settingsSetError = .rpc(code: -32000, words: "Do this on Studio", dataJSON: nil)
        do {
            _ = try await c.settingsSet(computer: "Studio", id: "screen.permissions", value: .bool(true), confirmed: false)
            XCTFail("refusal must throw SettingsRefused")
        } catch let e as SettingsRefused {
            XCTAssertEqual(e.words, "Do this on Studio")
        }

        // `settings_changed` reaches subscribers.
        let stream = await c.events()
        conn.push(.settingsChanged(computer: "Studio", ids: ["computer.level"]))
        var it = stream.makeAsyncIterator()
        var saw = false
        while !saw, let ev = await it.next() {
            if case .settingsChanged(let computer, let ids) = ev {
                XCTAssertEqual(computer, "Studio")
                XCTAssertEqual(ids, ["computer.level"])
                saw = true
            }
        }
        XCTAssertTrue(saw)
    }

    /// MOSS Code's quiet lines: what they go by is told of a coding session, live and on a page, and a request that is tried again until anything
    /// of an answer comes. A bot's conversation hears none of it.
    func testQuietLinesReachACodingSessionOnlyAndARetryEndsWithTheAnswer() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        let log: (String) -> [(seq: UInt64, item: LinkItem)] = { s in [
            (3, .turnStarted(messages: [], at: 70)),
            (4, .message(.quiet(.connection, id: "\(s)#4", at: 5))),
            (5, .toolActivity(callId: "a", icon: .terminal)), (6, .toolActivity(callId: "a", icon: nil)), (7, .toolActivity(callId: "b", icon: .terminal)),
            (8, .message(.quiet(.ended(FinishedTask(title: "Count the crates", end: .completed), task: "a"), id: "\(s)#8", at: 5))),
            (9, .message(ChatMessage(id: "\(s)#9", role: .agent, text: "Done.", at: 5))),
        ] }
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        conn.pages = [nil: LinkPage(session: "s1", items: log("s1"), hasMore: false)]
        let bot = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(bot.messages.map(\.id), ["s1#9"])
        conn.pages = [nil: LinkPage(session: "c9", items: log("c9"), hasMore: false)]
        let page = try await c.history(session: "c9", before: nil, limit: 60)
        XCTAssertEqual(page.messages.map(\.quiet), [.began, .connection, .worked, .ended(FinishedTask(title: "Count the crates", end: .completed), task: "a"), nil], "one sign, however many steps")
        XCTAssertEqual(page.messages.first?.at, 70)

        conn.push(.up)
        let retry = TurnRetry(attempt: 3, most: 10, wait: 1000)
        for s in ["s1", "c9"] {
            conn.push(.sessionItem(session: s, seq: 10, item: .turnStarted(messages: [], at: 80)))
            conn.push(.sessionItem(session: s, seq: 11, item: .message(.quiet(.connection, id: "\(s)#11", at: 5))))
            conn.push(.sessionItem(session: s, seq: 11, item: .retrying(retry)))
            conn.push(.sessionItem(session: s, seq: 12, item: .message(.quiet(.ended(FinishedTask(title: "Weigh the pears", end: .failed), task: "b"), id: "\(s)#12", at: 5))))
            conn.push(.sessionItem(session: s, seq: 12, item: .answering))
            conn.push(.sessionItem(session: s, seq: 12, item: .answering))
            conn.push(.sessionItem(session: s, seq: 13, item: .message(ChatMessage(id: "\(s)#13", role: .agent, text: "Done.", at: 9))))
        }
        var heard: [String] = []
        var it = stream.makeAsyncIterator()
        while heard.last != "c9 c9#13", let e = await it.next() {
            switch e {
            case .retrying(let s, let r): heard.append("\(s) \(r.map { "retrying \($0.attempt) of \($0.most)" } ?? "answers")")
            case .message(let s, let m) where Int(m.id.split(separator: "#").last ?? "") ?? 0 >= 10: heard.append("\(s) \(m.id)")
            default: break
            }
        }
        XCTAssertEqual(heard, ["s1 s1#13", "c9 c9#10", "c9 c9#11", "c9 retrying 3 of 10", "c9 c9#12", "c9 answers", "c9 c9#13"])
    }

    /// MOSS Code's reasoning rows: a coding session's are told (a live one only when its title changes, its close always);
    /// a bot's conversation has none, live or on a page; what an older core or engine can't type (`.other`) tells nothing.
    func testReasoningRowsReachACodingSessionOnlyAndRepeatsAreNotTold() async throws {
        let conn = FakeConnection()
        conn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s1")]
        func thinking(_ session: String, _ block: ThinkingBlock, at: Int64 = 5) -> LinkItem {
            .message(ChatMessage(id: ThinkingBlock.messageID(session: session, block: block.blockId), role: .thinking, text: "", at: at, thinking: block))
        }
        conn.pages = [nil: LinkPage(session: "s1", items: [(3, thinking("s1", ThinkingBlock(blockId: "b0", live: false, text: "x"))),
                                                         (4, .message(ChatMessage(id: "s1#4", role: .agent, text: "Hi", at: 1)))], hasMore: false)]
        let (c, _) = client(conn)
        let stream = await c.events()
        _ = try await c.bots()
        let botPage = try await c.conversation(bot: "alpha", before: nil, limit: 60)
        XCTAssertEqual(botPage.messages.map(\.id), ["s1#4"], "a bot's page has no reasoning row")
        conn.push(.up)
        conn.push(.sessionItem(session: "s1", seq: 5, item: thinking("s1", ThinkingBlock(blockId: "b1", live: true, title: "Reading"))))
        conn.push(.sessionItem(session: "c9", seq: 5, item: thinking("c9", ThinkingBlock(blockId: "b2", live: true))))
        conn.push(.sessionItem(session: "c9", seq: 5, item: thinking("c9", ThinkingBlock(blockId: "b2", live: true, title: "Reading the files"))))
        conn.push(.sessionItem(session: "c9", seq: 5, item: thinking("c9", ThinkingBlock(blockId: "b2", live: true, title: "Reading the files"), at: 6)))
        conn.push(.sessionItem(session: "c9", seq: 6, item: .other))
        conn.push(.sessionItem(session: "c9", seq: 7, item: thinking("c9", ThinkingBlock(blockId: "b2", live: false, title: "Reading the files", text: "All of them.", durationMs: 900))))
        conn.push(.sessionItem(session: "c9", seq: 8, item: .message(ChatMessage(id: "c9#8", role: .agent, text: "Done.", at: 9))))
        var told: [ChatMessage] = []
        var it = stream.makeAsyncIterator()
        while !told.contains(where: { $0.id == "c9#8" }), let e = await it.next() {
            if case .message(let subject, let m) = e { told.append(m); XCTAssertNotEqual(subject, "s1", "a bot's conversation has no reasoning rows") }
        }
        XCTAssertEqual(told.compactMap(\.thinking), [
            ThinkingBlock(blockId: "b2", live: true),
            ThinkingBlock(blockId: "b2", live: true, title: "Reading the files"),
            ThinkingBlock(blockId: "b2", live: false, title: "Reading the files", text: "All of them.", durationMs: 900),
        ], "an unchanged live title is told once")
        XCTAssertEqual(Set(told.filter { $0.role == .thinking }.map(\.id)), ["c9#thinking:b2"])
    }

    func testMultiHostUpgradeAddSwitchRemoveAndPrefixIsolation() async throws {
        final class StoreState: @unchecked Sendable {
            let lock = NSLock()
            var indexData: Data?
            var coresByPrefix: [String: FakeCore] = [:]
            var wipedPrefixes: [String] = []
            var fullWipes = 0
            var studioConn = FakeConnection()
            var secondConn = FakeConnection()
        }
        let store = StoreState()
        store.studioConn.botList = [Bot(id: "alpha", name: "Alpha", mainSession: "s_alpha")]
        store.secondConn.botList = [Bot(id: "cedar", name: "Cedar", mainSession: "s_cedar")]
        let legacyCore = FakeCore(store.studioConn, computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1)])
        store.coresByPrefix[""] = legacyCore

        let factory = CoreFactory(
            makeForPrefix: { prefix in
                store.lock.withLock {
                    if let existing = store.coresByPrefix[prefix] { return existing }
                    let created = FakeCore(store.secondConn, computers: [], nextPairingComputer: LinkComputer(id: "c_ws", name: "Workstation", app: .moss, pairedAt: 2))
                    store.coresByPrefix[prefix] = created
                    return created
                }
            },
            wipePrefix: { prefix in
                store.lock.withLock {
                    store.wipedPrefixes.append(prefix)
                    store.coresByPrefix[prefix] = nil
                }
            },
            wipeStore: {
                store.lock.withLock {
                    store.fullWipes += 1
                    store.indexData = nil
                    store.coresByPrefix = [:]
                }
            },
            loadIndex: { store.lock.withLock { store.indexData } },
            saveIndex: { d in store.lock.withLock { store.indexData = d } },
            deleteIndex: { store.lock.withLock { store.indexData = nil } }
        )

        let c = CoreEngineClient(factory: factory, app: .moss)

        // 1. Seamless upgrade from legacy single pairing: Studio appears as the only active host.
        let initialHosts = await c.hosts()
        XCTAssertEqual(initialHosts.count, 1)
        XCTAssertEqual(initialHosts[0].id, "default")
        XCTAssertEqual(initialHosts[0].name, "Studio")
        XCTAssertTrue(initialHosts[0].isActive)
        XCTAssertNotNil(store.lock.withLock { store.indexData }, "upgrade persists host index in the same store")

        let studioBots = try await c.bots()
        XCTAssertEqual(studioBots.map(\.id), ["alpha"])

        // 2. Add a second host: gets its own isolated prefix; Studio's link disconnects and Workstation connects.
        let proposal = try await c.beginPairing(code: "moss:1:ABCDEFGHIJKLMNOPQRSTUVWX")
        XCTAssertEqual(proposal.computer, "Workstation")
        let added = try await c.confirmPairing(proposal)
        XCTAssertEqual(added.name, "Workstation")
        XCTAssertNotEqual(added.id, "default")
        XCTAssertEqual(store.studioConn.disconnected, 1, "previous host link disconnects when switching to new host")

        let twoHosts = await c.hosts()
        XCTAssertEqual(twoHosts.map(\.name), ["Studio", "Workstation"])
        XCTAssertEqual(twoHosts.map(\.isActive), [false, true])
        XCTAssertEqual(twoHosts.map(\.reachable), [nil, true])

        let wsBots = try await c.bots()
        XCTAssertEqual(wsBots.map(\.id), ["cedar"], "only active host's bots are returned")

        // 3. Switch back to Studio: Workstation disconnects; Studio reconnects cleanly.
        let back = try await c.selectHost(id: "default")
        XCTAssertEqual(back.name, "Studio")
        XCTAssertEqual(store.secondConn.disconnected, 1, "previous host link disconnects on switch")
        let studioBotsAgain = try await c.bots()
        XCTAssertEqual(studioBotsAgain.map(\.id), ["alpha"])

        // 4. Remove inactive host (Workstation): wipes ONLY Workstation's prefix; Studio stays active and untouched.
        let afterRemoveInactive = await c.removeHost(id: added.id)
        XCTAssertEqual(afterRemoveInactive?.id, "default")
        XCTAssertEqual(store.lock.withLock { store.wipedPrefixes }, ["host:\(added.id):"])
        XCTAssertEqual(store.lock.withLock { store.fullWipes }, 0, "removing one host must not wipe the whole store")
        let remainingHosts = await c.hosts()
        XCTAssertEqual(remainingHosts.map(\.name), ["Studio"])

        // 5. Remove the last host (Studio): wipes the whole store and leaves unpaired.
        let afterRemoveLast = await c.removeHost(id: "default")
        XCTAssertNil(afterRemoveLast)
        XCTAssertEqual(store.lock.withLock { store.fullWipes }, 1, "removing the last host wipes the entire Keychain service")
        let noHosts = await c.hosts()
        XCTAssertTrue(noHosts.isEmpty)
    }

    /// The store of an app that may hold several environments, as the first-connection rows use it.
    private final class Shelf: @unchecked Sendable {
        let lock = NSLock()
        var index: Data?
        var cores: [String: FakeCore] = [:]
        var wiped: [String] = []
        /// What a core made for a new prefix can pair with.
        var next: LinkComputer?
        /// The environments the other app left an introduction for, and what a new store gets by it.
        var invited: [String] = []
        var introduced: Result<LinkComputer, LinkError> = .failure(.refused("no matching phone app invitation on this device"))
        var refuses: LinkError?
        func factory(codeOf id: String?) -> CoreFactory {
            var f = CoreFactory(
                makeForPrefix: { p in
                    self.lock.withLock {
                        if let c = self.cores[p] { return c }
                        let c = FakeCore(FakeConnection(), computers: [], nextPairingComputer: self.next)
                        c.refuses = self.refuses
                        c.introduced = self.introduced
                        self.cores[p] = c
                        return c
                    }
                },
                wipePrefix: { p in self.lock.withLock { self.wiped.append(p); self.cores[p] = nil } },
                wipeStore: { self.lock.withLock { self.index = nil; self.cores = [:] } },
                loadIndex: { self.lock.withLock { self.index } },
                saveIndex: { d in self.lock.withLock { self.index = d } },
                deleteIndex: { self.lock.withLock { self.index = nil } })
            f.environmentOfCode = { _ in id }
            f.invitations = { self.lock.withLock { self.invited } }
            f.holdsPairing = { p in self.lock.withLock { self.cores[p]?.computers.isEmpty == false } }
            f.answerWait = .milliseconds(200); f.againAfter = .milliseconds(300); f.lookAfter = .zero
            return f
        }
    }
    private static let code = "moss:1:ABCDEFGHIJKLMNOPQRSTUVWX"

    // MARK: The person's environments, one group

    private static func env(_ id: String, _ name: String, _ at: Int64 = 1) -> LinkComputer { LinkComputer(id: id, name: name, app: .moss, pairedAt: at) }
    /// A phone paired with Studio, whose core takes in what the environment on the link tells.
    private func grouped(_ all: [LinkComputer]) async throws -> (CoreEngineClient, FakeCore, Shelf) {
        let shelf = Shelf()
        let core = FakeCore(FakeConnection(), computers: [Self.env("c_studio", "Studio")])
        core.conn.group = LinkGroup(environments: all)
        core.conn.heard = { [weak core] g in core?.computers = g.environments }
        shelf.cores[""] = core
        let c = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        _ = await c.pairedComputer
        core.conn.push(.up)
        try await eventually { await c.hosts().count == all.count }
        return (c, core, shelf)
    }
    private func eventually(_ holds: () async -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<200 {
            if await holds() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("it never came to that", file: file, line: line)
    }

    func testPairedWithOneThePhoneHasThemAll() async throws {
        let (c, core, shelf) = try await grouped([Self.env("c_studio", "Studio"), Self.env("c_laptop", "Laptop")])
        var hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio", "Laptop"])
        XCTAssertEqual(hosts.map(\.isActive), [true, false])
        XCTAssertEqual(hosts.map(\.joined), [true, true])
        // The other is reached with the same keys, and nothing was paired for it.
        _ = try await c.selectHost(id: hosts[1].id)
        XCTAssertEqual(core.connectedTo.last, "c_laptop")
        XCTAssertEqual(shelf.wiped, [])
        // The next start has them from its own list.
        let next = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        hosts = await next.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio", "Laptop"])
        XCTAssertEqual(hosts.map(\.isActive), [false, true])
    }

    func testAnOlderMossLeavesTheListAsItIs() async throws {
        let shelf = Shelf()
        let core = FakeCore(FakeConnection(), computers: [Self.env("c_studio", "Studio")])
        shelf.cores[""] = core
        let c = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        _ = await c.pairedComputer
        core.conn.push(.up)
        try await Task.sleep(for: .milliseconds(100))
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio"])
        XCTAssertEqual(hosts.map(\.joined), [false])
    }

    func testOneThatIsRemovedAnywhereGoesHereAndTheOthersStay() async throws {
        let (c, core, shelf) = try await grouped([Self.env("c_studio", "Studio"), Self.env("c_laptop", "Laptop"), Self.env("c_server", "Server")])
        core.conn.group = LinkGroup(environments: [Self.env("c_studio", "Studio"), Self.env("c_server", "The server")])
        core.conn.push(.notification(method: "device_removed", paramsJSON: #"{"id":"c_laptop"}"#))
        try await eventually { await c.hosts().map(\.name) == ["Studio", "The server"] }
        XCTAssertEqual(shelf.wiped, [])
        // The one on the screen: the phone goes on with another.
        core.conn.group = LinkGroup(environments: [Self.env("c_server", "The server")])
        core.conn.push(.notification(method: "core.event", paramsJSON: #"{"type":"device_removed","id":"c_studio"}"#))
        try await eventually { await c.hosts().map(\.name) == ["The server"] }
        let now = await c.pairedComputer
        XCTAssertEqual(now?.name, "The server")
        XCTAssertEqual(core.connectedTo.last, "c_server")
        XCTAssertEqual(shelf.wiped, [])
    }

    func testAPhoneThatIsOutOrLeavesHasNoneOfThem() async throws {
        let (c, core, shelf) = try await grouped([Self.env("c_studio", "Studio"), Self.env("c_laptop", "Laptop")])
        core.conn.group = LinkGroup(environments: core.computers, selfOut: true)
        core.conn.push(.notification(method: "device_removed", paramsJSON: #"{"id":"phone"}"#))
        try await eventually { await c.hosts().isEmpty }
        XCTAssertNil(shelf.index)

        let (d, _, other) = try await grouped([Self.env("c_studio", "Studio"), Self.env("c_laptop", "Laptop")])
        await d.unpair()
        let left = await d.hosts()
        XCTAssertEqual(left, [])
        XCTAssertNil(other.index)
    }

    func testEnvironmentsPairedOneByOneHearThatBothKeysAreThisPhone() async throws {
        let shelf = Shelf()
        let studio = FakeCore(FakeConnection(), computers: [Self.env("c_studio", "Studio")])
        let laptop = FakeCore(FakeConnection(), computers: [Self.env("c_laptop", "Laptop", 2)])
        laptop.deviceID = "phone-two"
        studio.conn.group = LinkGroup(environments: [Self.env("c_studio", "Studio"), Self.env("c_laptop", "Laptop")])
        studio.conn.knowsKeys = false
        shelf.cores[""] = studio; shelf.cores["host:b:"] = laptop
        shelf.index = Data(#"{"slots":[{"id":"default","prefix":"","name":"Studio","deviceName":"iPhone","environmentID":"c_studio"},{"id":"b","prefix":"host:b:","name":"Laptop","deviceName":"iPhone","environmentID":"c_laptop"}],"activeId":"default"}"#.utf8)
        let c = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        _ = await c.pairedComputer
        studio.conn.push(.up)
        try await eventually { studio.conn.said.count == 1 }
        XCTAssertEqual(studio.conn.said, [LinkSamePhone(publicKey: "phone-two", sig: "c_studio phone")])
        // It didn't know that key yet: said again when the devices change, and then no more.
        studio.conn.knowsKeys = true
        studio.conn.push(.notification(method: "device_changed", paramsJSON: "{}"))
        try await eventually { studio.conn.said.count == 2 }
        studio.conn.push(.notification(method: "device_changed", paramsJSON: "{}"))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(studio.conn.said.count, 2)
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio", "Laptop"], "one it has already isn't added twice")
        XCTAssertEqual(laptop.shutdowns, 2)
    }

    func testEveryoneWhoAsksWhileTheLinkOpensSharesOneConnection() async throws {
        let (c, core) = client(FakeConnection())
        core.opensIn = .milliseconds(200)
        async let a: Void = c.start()
        async let b = c.pairedComputer
        async let d = c.bots()
        async let e = c.sessions()
        _ = await (a, b); _ = try await (d, e)
        XCTAssertEqual(core.connects, 1, "two links of one phone would take turns replacing each other")
        XCTAssertEqual(core.conn.disconnected, 0)
    }

    /// Two environments in stores of their own, as MOSS Code has them from the MOSS app's invitations; the first is the one in use.
    private func twoPaired(_ app: MossPhoneKit.PhoneApp = .moss) -> (CoreEngineClient, FakeCore, FakeCore, Shelf) {
        let shelf = Shelf(), mine: LinkApp = app == .moss ? .moss : .code
        let off = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_off", name: "Delta", app: mine, pairedAt: 1)])
        let on = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_on", name: "Delta", app: mine, pairedAt: 2)])
        shelf.cores["host:a:"] = off; shelf.cores["host:b:"] = on
        shelf.index = Data(#"{"slots":[{"id":"a","prefix":"host:a:","name":"Delta","deviceName":"iPhone","environmentID":"c_off"},{"id":"b","prefix":"host:b:","name":"Delta","deviceName":"iPhone","environmentID":"c_on"}],"activeId":"a"}"#.utf8)
        return (CoreEngineClient(factory: shelf.factory(codeOf: nil), app: app), off, on, shelf)
    }
    private func code(_ id: String, _ name: String = "Delta") -> LinkComputer { LinkComputer(id: id, name: name, app: .code, pairedAt: 9) }

    // MARK: An entry that is no use

    func testAnEntryThatCannotBeOpenedIsToldApartFromAnEnvironmentThatDoesNotAnswer() async throws {
        let (c, off, _, _) = twoPaired()
        off.conn.linkState = .down
        off.conn.reached = .cantReach
        var reach = await c.linkReach()
        XCTAssertEqual(reach, .cantReach)
        for (makes, says) in [(LinkError.storageNotAvailable("locked"), EntryTrouble.locked), (.storage("broken"), .gone)] {
            let (c, off, _, _) = twoPaired()
            off.unreadable = makes
            reach = await c.linkReach()
            XCTAssertEqual(reach, .cantOpen(says))
        }
        let (d, gone, _, _) = twoPaired()
        gone.computers = []
        reach = await d.linkReach()
        XCTAssertEqual(reach, .cantOpen(.gone))
    }

    func testABrokenEntryIsTakenOverAgainAndTheOthersStay() async throws {
        let (c, off, _, shelf) = twoPaired(.code)
        off.computers = []
        shelf.invited = ["c_off"]
        shelf.introduced = .success(code("c_off"))
        let first = await c.linkReach()
        XCTAssertEqual(first, .trying, "it is being put right")
        try await eventually { await c.linkReach() == .up }
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.id), ["a", "b"], "the same entry, with what the person set for it")
        XCTAssertEqual(hosts.map(\.isActive), [true, false])
        XCTAssertEqual(shelf.wiped.last, "host:a:", "what was left of the broken one goes")
        XCTAssertNotNil(shelf.cores["host:b:"])
        let made = try XCTUnwrap(shelf.cores["host:shared-c_off:"])
        XCTAssertEqual(made.connectedTo, ["c_off"])
        // The next start has it so.
        let next = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .code)
        let reach = await next.linkReach()
        XCTAssertEqual(reach, .up)
    }

    func testAnEntryStaysAsItWasWhenItCannotBeTakenOver() async throws {
        let (c, off, _, shelf) = twoPaired(.code)
        off.conn.linkState = .unpaired; off.conn.reached = .notPaired
        shelf.invited = ["c_off"]
        for fails in [LinkError.refused("no"), .offline("nothing answered")] {
            shelf.introduced = .failure(fails)
            _ = await c.linkReach()
            try await eventually { await c.linkReach() == .notPaired }
            let hosts = await c.hosts()
            XCTAssertEqual(hosts.map(\.id), ["a", "b"])
            XCTAssertEqual(off.computers.map(\.id), ["c_off"])
            XCTAssertFalse(shelf.wiped.contains("host:a:"))
            try await Task.sleep(for: .milliseconds(350))
        }
    }

    /// MOSS Code asks anew also where its entry only gets no answer; MOSS never does: its entry is the person's way in.
    func testMossNeverMakesItsEntryAnewForSilence() async throws {
        for (app, asked) in [(MossPhoneKit.PhoneApp.moss, false), (.code, true)] {
            let (c, off, _, shelf) = twoPaired(app)
            off.conn.linkState = .down; off.conn.reached = .cantReach
            shelf.invited = ["c_off"]
            for _ in 0..<5 {
                let reach = await c.linkReach()
                XCTAssertEqual(reach, .cantReach)
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertEqual(shelf.wiped.contains("host:shared-c_off:"), asked)
            XCTAssertEqual(off.computers.map(\.id), ["c_off"])
        }
    }

    /// Looking for one that answers, or choosing it: an entry that is sound stays, whatever keeps it from being opened now. One that is gone is paired anew.
    func testAnEntryIsPairedAnewOnlyWhenItIsGone() async throws {
        for fails in [LinkError.offline("no network"), .storageNotAvailable("locked"), .timeout("slow")] {
            for dialled in [false, true] {
                let (c, off, on, shelf) = twoPaired()
                off.conn.linkState = .down; off.conn.reached = .cantReach
                if dialled { on.undialled = fails } else { on.unreadable = fails }
                shelf.invited = ["c_off", "c_on"]
                _ = await c.pairedComputer
                let next = await c.goToOneThatAnswers()
                XCTAssertNil(next, "it doesn't answer")
                if !dialled {
                    do { _ = try await c.selectHost(id: "b"); XCTFail("it can't be opened") } catch {}
                }
                XCTAssertFalse(shelf.wiped.contains { $0.hasPrefix("host:shared-") || $0.hasPrefix("host:again-") }, "nothing was asked for anew")
                XCTAssertFalse(shelf.wiped.contains("host:b:"))
                XCTAssertEqual(on.computers.map(\.id), ["c_on"])
            }
        }
        let (c, off, on, shelf) = twoPaired()
        off.conn.linkState = .down; off.conn.reached = .cantReach
        on.computers = []
        shelf.invited = ["c_on"]
        shelf.introduced = .success(LinkComputer(id: "c_on", name: "Delta", app: .moss, pairedAt: 9))
        _ = await c.pairedComputer
        let next = await c.goToOneThatAnswers()
        XCTAssertEqual(next?.id, "b")
        XCTAssertEqual(shelf.cores["host:shared-c_on:"]?.joins, 1)
    }

    /// An error that says nothing of the entry in use leaves it as it is too.
    func testMossKeepsItsEntryWhenItOnlyDoesNotOpen() async throws {
        for (fails, says) in [(LinkError.offline("no network"), LinkReach.cantOpen(.network)), (.storageNotAvailable("locked"), .cantOpen(.locked)), (.timeout("slow"), .cantReach)] {
            let (c, off, _, shelf) = twoPaired()
            off.undialled = fails
            shelf.invited = ["c_off"]
            for _ in 0..<3 {
                let reach = await c.linkReach()
                XCTAssertEqual(reach, says)
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertEqual(shelf.wiped, [])
            XCTAssertEqual(off.computers.map(\.id), ["c_off"])
        }
    }

    /// The pairing was made and the app ended before its list said so: the environment says the earlier key is out, and the entry has the new one.
    func testAPairingMadeJustBeforeTheAppEndedIsFoundAgain() async throws {
        let (c, off, _, shelf) = twoPaired(.code)
        let made = FakeCore(FakeConnection(), computers: [code("c_off")])
        shelf.cores["host:shared-c_off:"] = made
        _ = await c.pairedComputer
        off.conn.push(.up)
        off.conn.push(.revoked)
        try await eventually { made.connectedTo == ["c_off"] }
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.id), ["a", "b"])
        XCTAssertEqual(made.joins, 0)
    }

    /// One that is out again right after it came in anew goes as ever, whatever introduction is there: nothing is taken over in turns.
    func testAPairingThatIsOutAgainAtOnceIsNotTakenOverInTurns() async throws {
        let (_, off, _, shelf) = twoPaired(.code)
        var factory = shelf.factory(codeOf: nil)
        factory.againAfter = .seconds(60)
        let c = CoreEngineClient(factory: factory, app: .code)
        let made = FakeCore(FakeConnection(), computers: [code("c_off")])
        shelf.cores["host:shared-c_off:"] = made
        _ = await c.pairedComputer
        off.conn.push(.up)
        off.conn.push(.revoked)
        try await eventually { made.connectedTo == ["c_off"] }
        shelf.invited = ["c_off"]
        shelf.introduced = .success(code("c_off"))
        made.conn.push(.revoked)
        try await eventually { await c.hosts().map(\.id) == ["b"] }
        XCTAssertNil(shelf.cores["host:again-c_off:"])
    }

    func testAnEnvironmentThatRemovedThePhoneGoesAsEver() async throws {
        let (c, off, _, shelf) = twoPaired(.code)
        shelf.invited = ["c_off"]
        _ = await c.pairedComputer
        off.conn.push(.up)
        off.conn.push(.revoked)
        try await eventually { await c.hosts().map(\.id) == ["b"] }
    }

    func testChoosingAnEntryThatCannotBeOpenedKeepsTheOneInUse() async throws {
        let (c, off, on, _) = twoPaired()
        on.computers = []
        _ = await c.pairedComputer
        do { _ = try await c.selectHost(id: "b"); XCTFail("it can't be opened") }
        catch let e as EntryNotOpened { XCTAssertEqual(e.trouble, .gone) }
        let hosts = await c.hosts(), reach = await c.linkReach()
        XCTAssertEqual(hosts.map(\.isActive), [true, false])
        XCTAssertEqual(reach, .up)
        XCTAssertEqual(off.conn.disconnected, 0)
    }

    func testAnIntroductionForTheOtherAppIsLeftForTheKeyItHasThere() async throws {
        let (c, off, _, _) = twoPaired()
        off.conn.group = LinkGroup(environments: off.computers, otherApp: "code-key")
        _ = await c.pairedComputer
        off.conn.push(.up)
        try await eventually { off.leftFor == ["c_off code-key"] }
        // The other app was paired again: the environment tells of it at once, and the next one names its new key.
        XCTAssertTrue(off.areas.contains("devices"))
        off.conn.group = LinkGroup(environments: off.computers, otherApp: "code-key-2")
        off.conn.push(.notification(method: "device_changed", paramsJSON: "{}"))
        try await eventually { off.leftFor == ["c_off code-key", "c_off code-key-2"] }
    }

    // MARK: Another environment that answers

    func testTheAppGoesToTheEnvironmentThatAnswers() async throws {
        let (c, off, on, _) = twoPaired()
        off.conn.linkState = .down; off.conn.reached = .trying
        _ = await c.pairedComputer
        var next = await c.goToOneThatAnswers()
        XCTAssertNil(next, "it is still being tried")
        off.conn.reached = .cantReach
        on.conn.linkState = .down
        next = await c.goToOneThatAnswers()
        XCTAssertNil(next, "no other one answers")
        on.conn.linkState = .up
        next = await c.goToOneThatAnswers()
        XCTAssertEqual(next?.id, "b")
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.isActive), [false, true])
        next = await c.goToOneThatAnswers()
        XCTAssertNil(next, "the one in use answers")
    }

    func testTwoEnvironmentsOfOneNameAreToldApart() async throws {
        let (c, _, on, shelf) = twoPaired()
        var hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.shown), ["Delta", "Delta 2"], "until the development copy has said what it is")
        on.conn.helloFeatures = ["settings.list", "profile.dev"]
        _ = try await c.selectHost(id: "b")
        on.conn.push(.up)
        try await eventually { await c.hosts().map(\.shown) == ["Delta", "Delta (MOSS Dev)"] }
        // It keeps that name while it is off.
        let next = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        hosts = await next.hosts()
        XCTAssertEqual(hosts.map(\.shown), ["Delta", "Delta (MOSS Dev)"])
        XCTAssertEqual(hosts.map(\.name), ["Delta", "Delta"], "what is asked of an engine goes by the name it has there")
        // Alone, it is its name.
        _ = await next.removeHost(id: "a")
        hosts = await next.hosts()
        XCTAssertEqual(hosts.map(\.shown), ["Delta"])
    }

    /// The one in use doesn't answer, so its link takes seconds to close, and the page asks all the while how its link does: the link that opens
    /// is the chosen one's, never one to the environment that was left.
    func testTheEnvironmentThatIsChosenIsTheOneThatIsDialled() async throws {
        let (c, off, on, _) = twoPaired()
        off.conn.linkState = .down
        off.closesIn = .milliseconds(600)
        on.conn.botList = [Bot(id: "cedar", name: "Cedar", mainSession: "s_cedar")]
        _ = await c.pairedComputer
        XCTAssertEqual(off.connects, 1)
        let page = Task { while !Task.isCancelled { _ = await c.linkReach(); _ = await c.pairedComputer; try? await Task.sleep(for: .milliseconds(20)) } }
        let chosen = try await c.selectHost(id: "b")
        page.cancel(); await page.value
        XCTAssertEqual(chosen.id, "b")
        XCTAssertEqual(off.connects, 1, "the environment that was left isn't dialled again")
        XCTAssertEqual(on.connectedTo, ["c_on"])
        let reach = await c.linkReach()
        XCTAssertEqual(reach, .up)
        let bots = try await c.bots()
        XCTAssertEqual(bots.map(\.id), ["cedar"])
    }

    /// The same over and over, with several that ask at once: between any two of its steps the switch may be asked something.
    func testTheChosenOneIsDialledHoweverOftenThePageAsks() async throws {
        for round in 0..<40 {
            let (c, off, on, _) = twoPaired()
            off.conn.linkState = .down
            off.closesIn = .milliseconds(round % 5)
            _ = await c.pairedComputer
            let pages = (0..<4).map { n in Task { while !Task.isCancelled { if n % 2 == 0 { _ = await c.linkReach() } else { _ = await c.pairedComputer }; await Task.yield() } } }
            _ = try await c.selectHost(id: "b")
            for page in pages { page.cancel(); await page.value }
            XCTAssertEqual(off.connects, 1, "round \(round): the environment that was left isn't dialled again")
            XCTAssertEqual(on.connectedTo, ["c_on"], "round \(round)")
            let reach = await c.linkReach()
            XCTAssertEqual(reach, .up, "round \(round)")
        }
    }

    /// A link that was still being opened when the person chose another environment is let go.
    func testALinkThatOpensLateToTheEnvironmentThatWasLeftIsLetGo() async throws {
        let (c, off, on, _) = twoPaired()
        off.opensIn = .milliseconds(200); off.closesIn = .milliseconds(600)
        let first = Task { await c.start() }
        try await eventually { off.connects == 1 }
        _ = try await c.selectHost(id: "b")
        await first.value
        XCTAssertEqual(off.conn.disconnected, 1)
        XCTAssertEqual(on.connectedTo, ["c_on"])
    }

    func testTheCodeOfAnEnvironmentAlreadyPairedReachesItAndPairsNothing() async throws {
        let shelf = Shelf()
        let studio = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1)])
        shelf.cores[""] = studio
        let c = CoreEngineClient(factory: shelf.factory(codeOf: "c_studio"), app: .moss)
        let model = await PairingModel(client: c, app: .moss)
        _ = await c.hosts()
        // Its link is down: the code says where it is now, and the link opens again from there.
        studio.conn.linkState = .down
        await c.start()
        let opened = studio.connects
        Task { try? await Task.sleep(for: .milliseconds(300)); studio.conn.linkState = .up }
        do { _ = try await c.beginPairing(code: Self.code); XCTFail("nothing to pair") }
        catch let e as AlreadyPaired { XCTAssertEqual(e.host.id, "default") }
        XCTAssertEqual(studio.codes, [Self.code])
        XCTAssertEqual(studio.connects, opened + 1)
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio"])
        XCTAssertEqual(shelf.wiped, [])
        // The screen goes on as after a pairing.
        await model.scanned(Self.code)
        let step = await model.step
        guard case .paired(let host) = step else { return XCTFail("\(step)") }
        XCTAssertEqual(host.id, "default")
    }

    /// Its link didn't come up: it is paired by the key the phone has there, in the store it has, and stays the device it is.
    func testAnEnvironmentThatIsSlowToAnswerIsPairedByTheKeyThePhoneHas() async throws {
        let shelf = Shelf()
        let studio = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1)])
        studio.conn.linkState = .down
        studio.nextPairingComputer = LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 2)
        shelf.cores[""] = studio
        var f = shelf.factory(codeOf: "c_studio")
        f.linkWait = .milliseconds(300)
        let c = CoreEngineClient(factory: f, app: .moss)
        _ = await c.hosts()
        // The person stops it: the pairing there was is whole, and its link goes on.
        let first = try await c.beginPairing(code: Self.code)
        let shut = studio.shutdowns
        await c.cancelPairing(first)
        XCTAssertEqual(studio.shutdowns, shut, "the core its link uses goes on")
        XCTAssertEqual(shelf.wiped, [])
        let again = try await c.confirmPairing(try await c.beginPairing(code: Self.code))
        XCTAssertEqual(again.id, "default")
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio"])
        XCTAssertEqual(shelf.wiped, [], "nothing was made anew, and nothing goes")
        XCTAssertEqual(Array(shelf.cores.keys), [""])
        XCTAssertEqual(studio.kept, [:], "it is the same key: nothing to say")
        XCTAssertEqual(studio.again, 2, "both times as the key it knows")
    }

    /// The person stops it while the environment is asked: it is told, and nothing of the pairing stays on the phone.
    func testStoppedWhileTheEnvironmentIsAskedLeavesNothingUnlessItsYesCameFirst() async throws {
        for yesFirst in [false, true] {
            let new = FakeCore(FakeConnection(), computers: [], nextPairingComputer: LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1))
            new.asks = true
            nonisolated(unsafe) var wiped = 0
            let c = CoreEngineClient(factory: CoreFactory(make: { new }, wipeStore: { wiped += 1 }, visible: { $0 }), app: .moss)
            let proposal = try await c.beginPairing(code: Self.code)
            let asked = Task { try await c.confirmPairing(proposal) }
            try await Task.sleep(for: .milliseconds(100))
            if yesFirst { new.pairing?.yes = true }
            await c.cancelPairing(proposal)
            let ended = await asked.result
            XCTAssertEqual(new.pairing?.rejected, true)
            let hosts = await c.hosts()
            XCTAssertEqual(hosts.map(\.name), yesFirst ? ["Studio"] : [])
            XCTAssertEqual((try? ended.get()) != nil, yesFirst)
            XCTAssertEqual(wiped, yesFirst ? 0 : 1)
        }
    }

    /// The environment doesn't take the key the phone has: a new one is made, and takes the earlier one's place.
    func testAKeyTheEnvironmentRefusesGivesWayToANewOne() async throws {
        let shelf = Shelf()
        let old = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1)])
        old.conn.linkState = .down
        old.refuses = .refused("out")
        shelf.cores[""] = old
        shelf.next = LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 2)
        var f = shelf.factory(codeOf: "c_studio")
        f.linkWait = .milliseconds(300)
        let c = CoreEngineClient(factory: f, app: .moss)
        _ = await c.hosts()
        let proposal = try await c.beginPairing(code: Self.code)
        XCTAssertEqual(shelf.wiped, [])
        let again = try await c.confirmPairing(proposal)
        XCTAssertEqual(again.id, "default")
        XCTAssertEqual(shelf.wiped, [""], "the earlier key goes once the new one is confirmed")
        XCTAssertEqual(shelf.cores.count, 1)
    }

    func testPairingAgainTakesTheEarlierEntrysPlace() async throws {
        let shelf = Shelf()
        let old = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1)])
        // The environment no longer knows the earlier pairing.
        old.conn.linkState = .unpaired
        old.deviceID = "phone-before"
        shelf.cores[""] = old
        shelf.next = LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 2)
        let c = CoreEngineClient(factory: shelf.factory(codeOf: "c_studio"), app: .moss)
        _ = await c.hosts()
        let proposal = try await c.beginPairing(code: Self.code)
        XCTAssertEqual(shelf.wiped, [], "the earlier pairing stays until the new one is made")
        let again = try await c.confirmPairing(proposal)
        XCTAssertEqual(again.id, "default", "the same entry, with what the person set for it")
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.name), ["Studio"])
        XCTAssertEqual(hosts.map(\.isActive), [true])
        XCTAssertEqual(shelf.wiped, [""], "the earlier pairing's keys go")
        let made = try XCTUnwrap(shelf.cores.first { $0.key != "" }?.value)
        XCTAssertEqual(made.kept, ["c_studio": [LinkSamePhone(publicKey: "phone-before", sig: "c_studio phone for phone-before")]], "the earlier key said which one takes its place")
        made.conn.push(.up)
        try await eventually { made.conn.replacedSaid == 1 }
        // The next start finds the new pairing.
        let next = CoreEngineClient(factory: shelf.factory(codeOf: "c_studio"), app: .moss)
        let found = await next.pairedComputer
        XCTAssertEqual(found?.id, "default")
    }

    func testAnEnvironmentPairedTwiceBecomesItsNewestPairing() async throws {
        let shelf = Shelf()
        shelf.cores[""] = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 1)])
        shelf.cores["host:b:"] = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_other", name: "Studio", app: .moss, pairedAt: 2)])
        shelf.cores["host:c:"] = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_studio", name: "Studio", app: .moss, pairedAt: 3)])
        // As an earlier build kept it: the first entry has no environment id, and it is the one used last.
        shelf.index = Data(#"{"slots":[{"id":"default","prefix":"","name":"Studio","deviceName":"iPhone"},{"id":"b","prefix":"host:b:","name":"Studio","deviceName":"iPhone","environmentID":"c_other"},{"id":"c","prefix":"host:c:","name":"Studio","deviceName":"iPhone","environmentID":"c_studio"}],"activeId":"default"}"#.utf8)
        let c = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.id), ["b", "c"])
        XCTAssertEqual(hosts.map(\.isActive), [false, true])
        XCTAssertEqual(shelf.wiped, [""])
    }

    func testTwoEnvironmentsWithOneNameAreToldApart() async throws {
        let shelf = Shelf()
        shelf.cores[""] = FakeCore(FakeConnection(), computers: [LinkComputer(id: "c_a", name: "Studio", app: .moss, pairedAt: 1)])
        shelf.next = LinkComputer(id: "c_b", name: "Studio", app: .moss, pairedAt: 2)
        let c = CoreEngineClient(factory: shelf.factory(codeOf: "c_b"), app: .moss)
        _ = await c.hosts()
        let added = try await c.confirmPairing(try await c.beginPairing(code: Self.code))
        XCTAssertEqual(added.shown, "Studio 2")
        let hosts = await c.hosts()
        XCTAssertEqual(hosts.map(\.shown), ["Studio", "Studio 2"])
        XCTAssertEqual(shelf.wiped, [], "another environment, whatever its name: nothing of the first goes")
        let first = try await c.selectHost(id: "default")
        XCTAssertEqual(first.name, "Studio")
    }

    func testAnEnvironmentThatTurnsTheCodeAwayIsNotCalledUnreachable() async throws {
        let shelf = Shelf()
        shelf.refuses = .refused("the environment isn't showing this pairing")
        let c = CoreEngineClient(factory: shelf.factory(codeOf: nil), app: .moss)
        do { _ = try await c.beginPairing(code: Self.code); XCTFail("refused") }
        catch let e as PairingError { XCTAssertEqual(e, .expired) }
    }

    func testKeychainNamesAndDeleteMatchingOnlyRemovesMatchingPrefix() throws {
        final class MemKeychain: @unchecked Sendable {
            var items: [String: Data] = [
                "hosts": Data([1]),
                "device-key": Data([2]),
                "host:h2:device-key": Data([3]),
                "host:h2:pair-key:abc": Data([4]),
            ]
        }
        let mem = MemKeychain()
        let kc = KeychainItems(service: "t", api: .init(
            copyMatching: { query, out in
                let q = query as NSDictionary
                if (q[kSecReturnAttributes as String] as? Bool) == true {
                    let arr = mem.items.keys.map { [kSecAttrAccount as String: $0] }
                    out?.pointee = arr as CFArray
                    return arr.isEmpty ? errSecItemNotFound : errSecSuccess
                }
                if let acct = q[kSecAttrAccount as String] as? String, let d = mem.items[acct] {
                    out?.pointee = d as CFData
                    return errSecSuccess
                }
                return errSecItemNotFound
            },
            add: { _ in errSecSuccess },
            update: { _, _ in errSecSuccess },
            delete: { query in
                let q = query as NSDictionary
                if let acct = q[kSecAttrAccount as String] as? String {
                    mem.items[acct] = nil
                } else {
                    mem.items = [:]
                }
                return errSecSuccess
            }
        ))

        try kc.deleteMatching { $0.hasPrefix("host:h2:") }
        XCTAssertEqual(Set(try kc.names()), ["hosts", "device-key"])
    }
}

/// Swift's shared threads all waiting, as the system has them wait while the answer to a lookup of its own is late.
final class ThreadsWaiting: @unchecked Sendable {
    private let gate = DispatchSemaphore(value: 0), lock = NSLock()
    private var count = 0
    private let all = ProcessInfo.processInfo.activeProcessorCount
    private func hold() { lock.withLock { count += 1 }; gate.wait() }
    /// Runs `body` meanwhile, on the main thread, which goes on as an app's does.
    @MainActor
    func during(_ body: () -> Void) {
        for _ in 0..<all { Task.detached(priority: .userInitiated) { self.hold() } }
        defer { for _ in 0..<all { gate.signal() } }
        XCTAssertTrue(Self.main(10) { self.lock.withLock { self.count } == self.all }, "every shared thread waits")
        let other = OtherWork()
        Task.detached(priority: .userInitiated) { other.done = true }
        XCTAssertFalse(Self.main(0.5) { other.done }, "other work of the app waits for them")
        body()
    }
    private final class OtherWork: @unchecked Sendable { var done = false }
    /// Begins `work` at the app's own priority. A test's main thread has a lower one, whose work the held threads don't stop.
    @MainActor
    static func asTheApp(_ work: @escaping @MainActor () async -> Void) { Task(priority: .userInitiated) { await work() } }
    /// The main thread goes on until `condition`, `seconds` at most.
    @MainActor
    static func main(_ seconds: Double, until condition: () -> Bool) -> Bool {
        let end = Date(timeIntervalSinceNow: seconds)
        while Date() < end { if condition() { return true }; RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02)) }
        return condition()
    }
}

/// Keeps what notifications need, on Swift's shared threads as every plain actor does.
private actor PushKeys: PhonePushBridge {
    let removed: Count
    init(removed: Count) { self.removed = removed }
    func register(_ link: ConnectionLink, host: String) async {}
    func presence(_ link: ConnectionLink, host: String, front: Bool, off: Bool) async {}
    func remove(host: String, last: Bool) async { removed.add() }
}

private final class Count: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func add() { lock.withLock { n += 1 } }
    var now: Int { lock.withLock { n } }
}
