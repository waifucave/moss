import Foundation
import MossEngineClient
import MossEngineCore
@testable import MossPhoneKit
import OSLog
import Security
import SwiftUI
import UIKit
import XCTest

/// Lane IW's proof, hosted in the app (so the Keychain entitlement is the app's own and the Keychain is real): the app's
/// real client pairs with an engine started on the runner (EngineTests/harness/engine.ts), comparing the four words with
/// the engine's own; lists the bots; sends in a conversation and sees the reply; sees a card waiting at connect and one
/// raised after it, and answers each from the card on screen (the engine takes both); survives the engine restarting;
/// and unpairs, leaving no Keychain item. Each app's test bundle subclasses this with its own app.
class EngineFlowTests: XCTestCase {
    /// The app under test; each bundle's subclass sets it.
    class var app: MossPhoneKit.PhoneApp { .moss }
    /// The base class runs nothing itself: only each app's subclass does.
    override class var defaultTestSuite: XCTestSuite {
        self == EngineFlowTests.self ? XCTestSuite(name: "EngineFlowTests") : super.defaultTestSuite
    }
    /// Not the app's own service: the host app's real client keeps its items apart from the test's.
    let service = "com.waifucave.moss.phone.iwtest"

    /// The real store is reachable and keeps items as the core needs them: this device only, after the first unlock,
    /// never synchronised, and "no such item" is nil. It never skips: a Keychain this app can't reach fails it.
    func testKeychainStoreIsReal() throws {
        let items = KeychainItems(service: service + ".store")
        try items.deleteAll()
        defer { try? items.deleteAll() }
        XCTAssertNil(try items.load("absent"))
        try items.save("k", Data([1, 2, 3]))
        try items.save("k", Data([4, 5]))   // an update in place, never a delete first
        XCTAssertEqual(try items.load("k"), Data([4, 5]))
        var out: CFTypeRef?
        let status = SecItemCopyMatching([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: items.service,
                                          kSecAttrAccount as String: "k", kSecReturnAttributes as String: true] as CFDictionary, &out)
        XCTAssertEqual(status, errSecSuccess, "the Keychain isn't reachable from this app (\(status))")
        let attrs = out as? [String: Any] ?? [:]
        XCTAssertEqual(attrs[kSecAttrAccessible as String] as? String, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        XCTAssertNotEqual(attrs[kSecAttrSynchronizable as String] as? Bool, true)
        // The Keychain reports the protection class alone as an access control (`cku`); the store never adds one, so no
        // item asks for Face ID, Touch ID or a passcode (a user-presence constraint would show as `od(...)` here).
        if let ac = attrs[kSecAttrAccessControl as String] { XCTAssertFalse(String(describing: ac).contains("od("), "no user-presence constraint: \(ac)") }
        try items.delete("k")
        XCTAssertNil(try items.load("k"))
        XCTAssertEqual(try items.count(), 0)
    }

    func eventually(_ what: String, seconds: Double = 30, _ f: @MainActor () async -> Bool) async throws {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if await f() { return }
            await OwnQueue.link.pause(for: .milliseconds(200))
        }
        XCTFail("timed out: \(what)")
        throw Harness.Failure(description: "timed out: \(what)")
    }

    /// Runs `body` while every one of Swift's shared threads waits, as the system has them wait while the answer to a lookup of its own is late.
    @MainActor
    private func whileTheThreadsWait(_ body: @MainActor () async throws -> Void) async throws {
        final class Held: @unchecked Sendable {
            let gate = DispatchSemaphore(value: 0), lock = NSLock()
            private var went = false
            func wait() { gate.wait() }
            func other() { lock.withLock { went = true } }
            var otherWent: Bool { lock.withLock { went } }
        }
        let held = Held(), all = ProcessInfo.processInfo.activeProcessorCount
        for _ in 0..<all { Task.detached(priority: .userInitiated) { held.wait() } }
        defer { for _ in 0..<all { held.gate.signal() } }
        try await withTaskExecutorPreference(OwnQueue.link) {
            // The system may hold some of them itself, so none is counted: they all wait once other work of the app does.
            try await eventually("every shared thread waits") {
                let other = Held()
                Task.detached(priority: .userInitiated) { other.other() }
                await OwnQueue.link.pause(for: .milliseconds(500))
                return !other.otherWent
            }
            // Where the app itself stood still meanwhile, and for how long: that tells a slow Mac from a queue that something holds up.
            let gaps = [Gaps("main thread", .main), Gaps("queue of its own", DispatchQueue(label: "iw.gaps", qos: .userInitiated))]
            let link = Gaps("link queue", nil)
            let beats = Task(executorPreference: OwnQueue.link, priority: .userInitiated) { while !Task.isCancelled { link.beat(); await OwnQueue.link.pause(for: .milliseconds(100)) } }
            defer { beats.cancel(); print("IW threads held: " + (gaps + [link]).map(\.words).joined(separator: ", ")); gaps.forEach { $0.stop() } }
            try await body()
        }
    }

    /// The longest time a queue let pass between two beats, one each 100 ms.
    private final class Gaps: @unchecked Sendable {
        private let name: String, lock = NSLock(), timer: DispatchSourceTimer?
        private var last = DispatchTime.now(), longest = 0.0, beats = 0
        init(_ name: String, _ queue: DispatchQueue?) {
            self.name = name
            timer = queue.map { DispatchSource.makeTimerSource(queue: $0) }
            timer?.schedule(deadline: .now(), repeating: .milliseconds(100))
            timer?.setEventHandler { [weak self] in self?.beat() }
            timer?.activate()
        }
        func beat() { lock.withLock { let now = DispatchTime.now(); longest = max(longest, Self.seconds(last, now)); last = now; beats += 1 } }
        func stop() { timer?.cancel() }
        var words: String { lock.withLock { String(format: "%@ longest gap %.1f s in %d beats", name, max(longest, Self.seconds(last, .now())), beats) } }
        private static func seconds(_ a: DispatchTime, _ b: DispatchTime) -> Double { Double(b.uptimeNanoseconds &- a.uptimeNanoseconds) / 1e9 }
    }

    /// Waits for the link, and says how long it took and how it stood meanwhile. One that isn't up in time says so with the link's own lines: a slow
    /// one is still at a step then, a dead one stands where it was.
    private func linkUp(_ what: String, _ client: any EngineClient, seconds: Double = 30) async throws {
        let begun = Date()
        var stood: [String] = [], last: LinkReach?
        func after() -> String { String(format: "%.1f s", Date().timeIntervalSince(begun)) }
        while Date().timeIntervalSince(begun) < seconds {
            if await client.connectionState() == .connected { print("IW \(what): after \(after()) (\(stood.joined(separator: ", ")))"); return }
            let now = await client.linkReach()
            if now != last { stood.append("\(now) at \(after())"); last = now }
            try await Task.sleep(for: .milliseconds(200))
        }
        let words = "\(what): not after \(after()) (\(stood.joined(separator: ", ")))"
        if let store = try? OSLogStore(scope: .currentProcessIdentifier),
           let lines = try? store.getEntries(at: store.position(date: begun.addingTimeInterval(-5)), matching: NSPredicate(format: "category == %@", "link")) {
            for case let line as OSLogEntryLog in lines.prefix(80) { print("IW link \(String(format: "%+.1f s", line.date.timeIntervalSince(begun))): \(line.composedMessage)") }
        }
        XCTFail(words)
        throw Harness.Failure(description: words)
    }

    /// Draw only the isolated harness conversation. Never capture the pairing or keychain screens.
    @MainActor
    private func receiptPicture(_ name: String, conversation: ConversationModel, cards: CardsModel) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: ConversationScreen(model: conversation, cards: cards))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(500))
        let view = try XCTUnwrap(host.view)
        view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: view.bounds.size, format: format).image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        let bytes = try XCTUnwrap(image.pngData())
        let encoded = bytes.base64EncodedString()
        print("IW receipt begin \(name) \(bytes.count)")
        for offset in stride(from: 0, to: encoded.count, by: 220) {
            print("IW receipt data \(encoded.dropFirst(offset).prefix(220))")
        }
        print("IW receipt end \(name)")
    }

    /// A side chat begun about an answer, on the real engine: it carries the answer's words over the question and is answered, and the session
    /// it stands beside has nothing of it. `cannot`: a session whose agent can't hold one. (The menu of a held answer is a finger's: the fake
    /// build's `SideChatUITests` presses it; this begins what it opens.)
    @MainActor
    private func asksBeside(in folder: String, on environment: String, cannot: String, client: any EngineClient) async throws {
        func row(_ id: String) async -> SessionRow? { try? await client.sessions().first { $0.id == id } }
        func said(_ id: String) async -> [ChatMessage] { ((try? await client.history(session: id, before: nil, limit: 60))?.messages ?? []).filter { $0.role == .user || $0.role == .agent } }
        func shown(_ id: String) async throws -> ConversationModel {
            let found = await row(id)
            let model = ConversationModel(source: .session(try XCTUnwrap(found)), client: client)
            model.opensSessions = true
            await model.load()
            await model.loadComposer()
            try await eventually("what the agent can do") { model.box != nil && model.agent != nil }
            return model
        }
        let id = try await client.startSession(StartRequest(backend: "moss-code", computer: environment, root: folder))
        try await client.send(session: id, text: "Which file first?", clientMessageId: UUID().uuidString, images: [], files: [])
        try await eventually("the answer to ask about", seconds: 60) {
            let there = await said(id), now = await row(id)
            return there.contains { $0.role == .agent } && now?.status == .idle
        }
        let session = try await shown(id)
        XCTAssertTrue(session.asksBeside)
        let answer = try XCTUnwrap(session.messages.last { $0.role == .agent })
        let before = await said(id)

        let ask = SideAsk(session: id, about: answer.text, client: client)
        ask.draft = "Why that one?"
        let begun = await ask.send()
        let chat = try XCTUnwrap(begun?.chat, ask.note ?? "")
        XCTAssertNil(begun?.unsent, "the question went")
        try await eventually("the side chat in the list") { await row(chat)?.sideOf == id }
        try await eventually("its answer", seconds: 60) {
            let there = await said(chat), now = await row(chat)
            return there.contains { $0.role == .agent } && now?.status == .idle
        }
        let inChat = await said(chat)
        XCTAssertEqual(inChat.map(\.role), [.user, .agent])
        XCTAssertEqual(inChat.first?.text, "\u{201c}\(answer.text)\u{201d}\n\nWhy that one?")
        XCTAssertEqual(inChat.last?.text, "Coding reply")
        let after = await said(id)
        XCTAssertEqual(after.map(\.id), before.map(\.id), "the session has nothing of it")
        let sessions = SessionsListModel(client: client)
        await sessions.load()
        XCTAssertEqual(sessions.beside.of(id).map(\.id), [chat])
        XCTAssertFalse(sessions.sessions.contains { $0.id == chat }, "it is its session's, never one of the list")
        print("IW side chat: begun about an answer, its words quoted, answered; the session has nothing of it")

        let other = try await shown(cannot)
        let name = try XCTUnwrap(other.agent?.name)
        XCTAssertFalse(other.asksBeside)
        XCTAssertEqual(other.commands.first { $0.name == "btw" }?.off, SideAsk.off(name))
        let refused = SideAsk(session: cannot, about: nil, client: client)
        refused.draft = "Why that one?"
        let none = await refused.send()
        XCTAssertNil(none)
        XCTAssertEqual(refused.note, "\(name) can't hold a side chat.", "the engine's own words")
        XCTAssertEqual(refused.draft, "Why that one?")
        await sessions.load()
        XCTAssertEqual(sessions.beside.of(cannot).count, 0)
        print("IW side chat: refused for an agent that can't hold one")
    }

    /// A chat on the real engine: a folder given and taken back, a message written anew beside what was said, and the chat moved to another
    /// environment, where it goes on.
    @MainActor
    private func chatGoesFurther(_ id: String, client: any EngineClient, harness: Harness) async throws {
        func row(_ id: String) async -> SessionRow? { try? await client.sessions().first { $0.id == id } }
        func said(_ id: String) async -> [ChatMessage] { ((try? await client.history(session: id, before: nil, limit: 60))?.messages ?? []).filter { $0.role == .user || $0.role == .agent } }
        func say(_ text: String, in id: String) async throws {
            let answers = await said(id).filter { $0.role == .agent }.count
            try await client.send(session: id, text: text, clientMessageId: UUID().uuidString, images: [], files: [])
            try await eventually("an answer to \(text)", seconds: 60) {
                let there = await said(id).filter { $0.role == .agent }.count, now = await row(id)
                return there > answers && now?.status == .idle
            }
        }
        try await say("First question", in: id)

        let folder = "home/Studio/project1"
        _ = try await client.act(session: id, .folder(folder, on: true))
        var box = try await client.messageBox(session: id)
        XCTAssertEqual(box.folders, [folder])
        _ = try await client.act(session: id, .folder(folder, on: false))
        box = try await client.messageBox(session: id)
        XCTAssertEqual(box.folders, [])
        do { _ = try await client.act(session: id, .folder("home/Studio/nowhere", on: true)); XCTFail("there is no such folder") } catch is EnvironmentRefused {}
        print("IW folders: given, taken back, and one that isn't there refused")

        try await say("Second question", in: id)
        let conversation = await said(id)
        let second = try XCTUnwrap(conversation.last { $0.role == .user })
        XCTAssertEqual(second.text, "Second question")
        let at = try XCTUnwrap(EarlierShown.seq(ofMessage: second.id))
        let made = try await client.act(session: id, .anew(at))
        let version = try XCTUnwrap(made)
        try await eventually("the version in the list") { await row(version)?.version?.from == id }
        let versionRow = await row(version)
        XCTAssertLessThanOrEqual(try XCTUnwrap(versionRow?.version?.at), at, "what both have ends before the message")
        XCTAssertEqual(versionRow?.chat, true)
        let before = await said(version).map(\.text)
        XCTAssertEqual(before.first, "First question")
        XCTAssertFalse(before.contains("Second question"), "it has the conversation up to that message")
        try await say("Second question, said better", in: version)
        let first = await said(id).map(\.text)
        XCTAssertTrue(first.contains("Second question") && !first.contains("Second question, said better"), "the chat it was written anew from stays as it was")
        print("IW anew: a version up to the message, answered; the first one stays")

        // A new session goes on from the first answer: it ends with it. What the agent can do is that environment's to say.
        let agent = try await client.backends(on: "Studio").first { $0.id == "moss-code" }
        XCTAssertEqual(agent?.branches, .answer)
        let answer = try XCTUnwrap(conversation.first { $0.role == .agent })
        let onward = try await client.act(session: id, .branch(XCTUnwrap(EarlierShown.seq(ofMessage: answer.id)), .folder))
        let branch = try XCTUnwrap(onward)
        try await eventually("the new session in the list") { await row(branch)?.branchOf == id }
        let kept = await said(branch)
        XCTAssertEqual(kept.map(\.text), ["First question", answer.text])
        // The same from an answer as it is heard, not read from the log: its place is the one the mark under it names.
        let found = await row(branch)
        let open = ConversationModel(source: .session(try XCTUnwrap(found)), client: client)
        open.start()
        try await eventually("the new session loaded") { open.offers != nil }
        open.draft = "On from there"
        let went = await open.send()
        XCTAssertTrue(went)
        try await eventually("its answer, live", seconds: 60) { !open.isRunning && open.messages.filter { $0.role == .agent }.count == 2 }
        let heard = try XCTUnwrap(open.messages.last { $0.role == .agent })
        try await eventually("at rest", seconds: 60) { await row(branch)?.status == .idle }
        let onceMore = try await client.act(session: branch, .branch(XCTUnwrap(EarlierShown.seq(ofMessage: heard.id)), .folder))
        open.stopListening()
        let third = await said(try XCTUnwrap(onceMore))
        XCTAssertEqual(third.map(\.text), ["First question", answer.text, "On from there", heard.text])
        print("IW branch: a new session from an earlier answer, answered, and one from an answer heard live")

        _ = try await harness.run("laptop")
        try await eventually("Laptop among the environments", seconds: 60) { (try? await client.environmentStates())?.contains { $0.name == "Laptop" && $0.state == "online" } == true }
        try await eventually("Laptop's agents", seconds: 60) { (try? await client.backends(on: "Laptop"))?.contains { $0.id == "moss-code" } == true }
        let there = try await client.startSession(StartRequest(backend: "moss-code", computer: "Laptop", root: "", chat: true))
        try await eventually("a chat begun on Laptop", seconds: 60) { await row(there)?.computer == "Laptop" }

        // A page of that chat's, on Laptop: watched here through Studio, which this phone is connected to; Studio's own list doesn't have it.
        let far = (try await harness.run("onLaptop", ["run": "openTab", "session": there]) as! [String: Any])["id"] as! String
        try await eventually("Laptop's page in its list") { (try? await client.watchableTabs(on: "Laptop"))?.contains { $0.id == far } == true }
        let own = try await client.watchableTabs(on: nil)
        XCTAssertFalse(own.contains { $0.id == far })
        let watch = try await client.watchTab(id: far, on: "Laptop")
        _ = try await harness.run("onLaptop", ["run": "feedTab", "tab": far, "from": 1, "count": 2])
        var seen: [Int64] = []
        while seen.count < 2, let piece = await watch.nextPiece() { if case .frame(_, let ts, _) = piece { seen.append(ts); watch.ack(timestamp: ts) } }
        XCTAssertEqual(seen, [1000, 2000])
        watch.stop()
        try await eventually("Laptop told its app to stop the encoder") { ((try? await harness.run("onLaptop", ["run": "tabStreams", "tab": far])) as? [String])?.last == "off" }
        do { _ = try await client.computerDisplays(on: "Nowhere"); XCTFail("there is no such environment") } catch is ScreenRefused {}
        print("IW another environment: its page watched through the one this phone is connected to")

        _ = try await client.move(session: version, .begin(to: "Laptop", asks: false))
        try await eventually("ready to move", seconds: 90) { (try? await client.moveStand(session: version))?.state == .ready }
        _ = try await client.move(session: version, .go(take: []))
        try await eventually("moved", seconds: 120) { (try? await client.moveStand(session: version))?.state == .done }
        try await eventually("the chat on Laptop", seconds: 60) { await row(version)?.computer == "Laptop" }
        let moved = await said(version).map(\.text)
        XCTAssertTrue(moved.contains("First question") && moved.contains("Second question, said better"), "\(moved)")
        try await say("And on Laptop", in: version)
        let far2 = try await client.act(session: version, .branch(nil, .folder))
        let onLaptop = try XCTUnwrap(far2)
        try await eventually("the new session, made on Laptop", seconds: 60) { await row(onLaptop)?.computer == "Laptop" }
        print("IW move: the chat went to Laptop with what was said, and goes on there")
        // The separate, disposable chat made on Laptop was listed here. Both ends must agree on deletion.
        _ = try await client.deleteCodingSession(there, confirmed: true)
        let fresh = try await client.sessions()
        XCTAssertFalse(fresh.contains { $0.id == there })
        XCTAssertTrue(fresh.contains { $0.id == onLaptop })
        let laptopList = try await harness.run("onLaptop", ["run": "sessions"]) as? [String: Any]
        let keptThere = try XCTUnwrap(laptopList?["sessions"] as? [[String: Any]])
        XCTAssertFalse(keptThere.contains { $0["id"] as? String == there })
        XCTAssertTrue(keptThere.contains { $0["id"] as? String == onLaptop })
        print("IW deletion: the linked environment and the session keeper both dropped the selected chat")
    }

    /// The MOSS folder of this very app, which the Files app shows whole: after a start it holds nothing at all; the engine puts a file in it and
    /// reads one the person put there.
    @MainActor
    private func mossFolder(_ harness: Harness) async throws {
        let files = FileManager.default, root = MossFolder.root
        func names() throws -> [String] { try files.contentsOfDirectory(atPath: root.path(percentEncoded: false)).sorted() }
        XCTAssertEqual(try names(), [], "nothing of the app's own is kept in the folder the person sees")
        let long = String(repeating: "A line of a long file.\n", count: 40_000)
        _ = try await harness.run("folderWrite", ["path": "Trip/plan.txt", "text": long])
        XCTAssertEqual(try String(contentsOf: root.appending(path: "Trip/plan.txt"), encoding: .utf8), long)
        try "Milk".write(to: root.appending(path: "Shopping.txt"), atomically: true, encoding: .utf8)
        let read = try await harness.run("folderRead", ["path": "Shopping.txt"]) as? String
        XCTAssertEqual(read, "Milk")
        let seen = try await harness.run("folderNames") as? [String]
        XCTAssertEqual(seen, ["Shopping.txt", "Trip"])
        XCTAssertEqual(try names(), ["Shopping.txt", "Trip"])
        let holds = await MossFolder.holds()
        XCTAssertEqual(holds, .init(files: 2, bytes: Int64(long.utf8.count + 4)))
        for name in try names() { try files.removeItem(at: root.appending(path: name)) }
        print("IW folder: empty after a start; a file of \(long.utf8.count) bytes came, and one of the person's was read")
    }

    /// A bot's screen on its page: the pictures it takes and what it does come here by themselves; taking over stops it, giving back lets it go on.
    @MainActor
    private func botOnScreen(_ bot: Bot, client: any EngineClient, harness: Harness) async throws {
        func acts() async throws -> (acted: Int, refused: Int) {
            let n = try await harness.run("screenActs") as? [String: Any]
            return (n?["acted"] as? Int ?? -1, n?["refused"] as? Int ?? -1)
        }
        _ = try await harness.run("worksOnScreen", ["bot": bot.id, "session": bot.mainSession])
        let page = BotScreenModel(bot: bot, client: client)
        let follows = Task { await page.follow() }
        defer { follows.cancel() }
        try await eventually("asked once") { page.read }
        XCTAssertNil(page.now, "it is on no screen yet")
        XCTAssertFalse(page.away)
        try await client.send(session: bot.mainSession, text: "work on the screen", clientMessageId: UUID().uuidString, images: [], files: [])
        try await eventually("what it does, its picture and its pointer") { page.title == "Writing in Notes" && page.image != nil && page.now?.pointer != nil }
        XCTAssertEqual(page.image?.size, CGSize(width: 256, height: 256))
        XCTAssertEqual(page.now?.pointer, CGPoint(x: 0.25, y: 0.5))
        let first = page.now?.number
        try await eventually("a newer picture by itself") { page.now?.number != first }

        // Taken over, as the page's own button does it: live, in this phone's hands, and the bot has stopped.
        let displays = page.takeOver()
        await displays.load()
        let watch = displays.watchModel(for: try XCTUnwrap(displays.displays.first))
        watch.start()
        try await eventually("the bot stopped") { (try? await acts())?.refused == 1 }
        await page.look()
        XCTAssertEqual(page.now?.taken, true)
        let stopped = try await acts()
        try await Task.sleep(for: .seconds(2))
        let still = try await acts()
        XCTAssertEqual(still.acted, stopped.acted, "it does nothing there while the person has it")

        watch.stop()
        await displays.giveBack()
        try await eventually("the bot goes on") { page.title == "Going on in Notes" && page.now?.taken == false }
        let on = try await acts()
        XCTAssertGreaterThan(on.acted, still.acted)
        try await eventually("it says so") { ((try? await client.history(session: bot.mainSession, before: nil, limit: 30))?.messages ?? []).contains { $0.text == "I went on." } }
        print("IW bot's screen: its picture, pointer and words arrived, Take over stopped it after \(still.acted) acts, Give back let it go on")
    }

    @MainActor
    func testEndToEndOnTheRunnersEngine() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let app = Self.app
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let items = KeychainItems(service: service)
        try items.deleteAll()

        // What each app shows: MOSS a bot and its conversation; MOSS Code a coding session.
        let bot = try await harness.run("makeBot", ["name": app == .moss ? "Alpha" : "Beta"]) as? [String: Any]
        var codingSession: String?
        if app == .code { codingSession = (try await harness.run("startCoding") as? [String: Any])?["session"] as? String }

        let browser = PhoneBrowserHost()
        let client = MossEngine.client(app: app, service: service, deviceName: "iPhone test", relays: false, phoneBrowser: browser.backend)

        // The code's link, as the phone's own Camera opens it: the phone asks nothing and shows the environment's words. Not
        // confirmed there nothing is paired, and stopped on the phone it is over on both sides.
        do {
            let phonesBefore = try await harness.run("phones") as? [String]
            let linked = try await harness.run("begin") as! [String: Any]
            let model = PairingModel(client: client, app: app)
            await model.opened("https://moss.waifucave.com/pair/\(app == .moss ? "moss" : "code")#\(linked["qr"] as! String)")
            guard case .confirming(let shown) = model.step else { return XCTFail("the link did not reach the words: \(model.step)") }
            XCTAssertEqual(shown.computer, "Studio")
            let shownThere = try await harness.run("words", ["pairingId": linked["pairingId"] as! String]) as? [String]
            XCTAssertEqual(shown.words, shownThere)
            let asking = Task { await model.confirm() }
            try await Task.sleep(for: .seconds(1))
            XCTAssertEqual(model.step, .confirming(shown))
            await model.cancel()
            await asking.value
            XCTAssertEqual(model.step, .scanning)
            let late = try await harness.run("confirm", ["pairingId": linked["pairingId"] as! String, "words": shown.words]) as? [String: Any]
            XCTAssertNotNil(late?["refused"], "a yes after it is refused")
            let phones = try await harness.run("phones") as? [String]
            XCTAssertEqual(phones, phonesBefore, "the environment has no new phone")
            let hosts = await client.hosts()
            XCTAssertEqual(hosts.count, 0)
        }

        // A card already waiting when the phone connects (it is neither a bot's nor a session's: both apps show it).
        let begun = try await harness.run("begin") as! [String: Any]
        let pairingId = begun["pairingId"] as! String
        let qr = begun["qr"] as! String
        let atConnect = (try await harness.run("raiseCard", ["title": "Waiting at connect \(app.rawValue)"]) as! [String: Any])["cardId"] as! String

        // Pairing: the four words the phone shows are the engine's own, then both sides confirm.
        let proposal = try await client.beginPairing(code: qr)
        let engineWords = try await harness.run("words", ["pairingId": pairingId]) as? [String]
        XCTAssertEqual(proposal.words, engineWords)
        async let confirmed = client.confirmPairing(proposal)
        _ = try await harness.run("confirm", ["pairingId": pairingId, "words": engineWords ?? []])
        let computer = try await confirmed
        XCTAssertEqual(computer.name, "Studio")
        XCTAssertGreaterThan(try items.count(), 0, "the core's keys are in the Keychain")
        try await linkUp("the link up", client)

        if app == .moss { try await mossFolder(harness) }

        // Separate private Keychain services model the two app sandboxes. Only the enrollment service is shared.
        let other: MossPhoneKit.PhoneApp = app == .moss ? .code : .moss
        let absent = MossEngine.client(app: other, service: service + ".empty", relays: false)
        let empty = PairingModel(client: absent, app: other)
        let unpaired = await empty.restore()
        XCTAssertNil(unpaired)
        XCTAssertEqual(empty.step, .scanning)
        await absent.unpair()
        let sibling = MossEngine.client(app: other, service: service + ".other", enrollmentService: service, relays: false)
        await sibling.unpair()
        let initialPhones = Set(try await harness.run("phones") as? [String] ?? [])
        let restored = await PairingModel(client: sibling, app: other).restore()
        XCTAssertEqual(restored?.name, "Studio")
        try await eventually("the other app connected without another code or approval") {
            guard await sibling.connectionState() == .connected else { return false }
            return (try? await sibling.bots()) != nil
        }
        let afterJoin = Set(try await harness.run("phones") as? [String] ?? [])
        XCTAssertEqual(afterJoin, initialPhones)
        // The other app set up anew on this phone, with nothing left of its pairing: it comes in again by this one's word, in the earlier one's place, and the
        // phone stays one.
        let anew = MossEngine.client(app: other, service: service + ".anew", enrollmentService: service, relays: false)
        await anew.unpair()
        try await eventually("the other app in again without another code or approval") { await PairingModel(client: anew, app: other).restore() != nil }
        try await eventually("it is connected") {
            guard await anew.connectionState() == .connected else { return false }
            return (try? await anew.bots()) != nil
        }
        try await eventually("the earlier one is out") { await sibling.connectionState() != .connected }
        let afterAnew = Set(try await harness.run("phones") as? [String] ?? [])
        XCTAssertEqual(afterAnew, initialPhones)
        let own = await client.connectionState()
        XCTAssertEqual(own, .connected, "the pairing of the app that gave its word stays as it was")
        await anew.unpair()
        await sibling.unpair()

        // Settings' own pages of this environment, read and changed through the engine's phone doors.
        let settings = HostSettingsModel(client: client, app: app)
        await settings.refresh()
        XCTAssertTrue(settings.offered, "the engine serves these pages to a paired phone")
        XCTAssertTrue(settings.devices.contains { $0.isSelf && $0.kind == .environment })
        XCTAssertTrue(settings.devices.contains { $0.kind == .phone })
        let phone = try XCTUnwrap(settings.devices.first { $0.kind == .phone })
        let renamed = await settings.rename(phone, to: "Renamed phone")
        XCTAssertTrue(renamed)
        XCTAssertEqual(settings.devices.first { $0.id == phone.id }?.name, "Renamed phone")
        _ = await settings.rename(settings.devices.first { $0.id == phone.id }!, to: phone.name)
        let kept = await settings.addPrivate("~/Phone private")
        XCTAssertTrue(kept)
        let rule = try XCTUnwrap(settings.rules.first { $0.place == "~/Phone private" })
        await settings.removePrivate(rule)
        XCTAssertFalse(settings.rules.contains(rule))
        await settings.loadTools()
        XCTAssertNotNil(settings.tools)
        if app == .moss {
            let saved = await settings.saveSecret(name: "phone-row", purpose: "A row of this test", value: UUID().uuidString)
            XCTAssertTrue(saved)
            XCTAssertEqual(settings.secrets?.first { $0.name == "phone-row" }?.purpose, "A row of this test")
            let gone = await settings.removeSecret("phone-row")
            XCTAssertTrue(gone)
            XCTAssertFalse(settings.secrets?.contains { $0.name == "phone-row" } ?? true)
        }

        if app == .moss {
            // A routine the bot wrote: read, changed and paused from the phone; what the phone didn't change stays in its file.
            let id = try XCTUnwrap(bot?["id"] as? String)
            _ = try await harness.run("makeRoutine", ["bot": id])
            let owner = try await client.bots().first { $0.id == id }
            let routines = RoutinesModel(bot: try XCTUnwrap(owner), client: client)
            await routines.load()
            let routine = try XCTUnwrap(routines.routines?.first { $0.id == "r_phone001" })
            XCTAssertEqual(routine.schedule, "0 9 * * 1-5")
            let edit = RoutineEditModel(routine, in: routines)
            await edit.load()
            XCTAssertEqual(edit.instructions, "Write five lines.")
            XCTAssertEqual(edit.schedule, .at(hour: 9, minute: 0, days: RoutineSchedule.weekdays))
            edit.form = .every; edit.count = 6; edit.unit = .hours
            let changed = await edit.save()
            XCTAssertTrue(changed, edit.why ?? "")
            await routines.pause(try XCTUnwrap(routines.routines?.first { $0.id == "r_phone001" }), true)
            XCTAssertFalse(routines.asks); XCTAssertNil(routines.notes["r_phone001"])
            XCTAssertEqual(routines.routines?.first { $0.id == "r_phone001" }?.state, "paused")
            let file = try await harness.run("routineFile", ["bot": id]) as? String ?? ""
            XCTAssertTrue(file.contains("every 6h") && !file.contains("level:") && file.contains("Write five lines."), file)
            XCTAssertNotNil(SettingsModel.bundleBuilt(), "the real app says when it was built")
        }

        // The screens' models, on the real client.
        let cards = CardsModel(client: client, app: app)
        await Task(priority: .userInitiated) { cards.start() }.value
        try await eventually("the card waiting at connect on screen") { cards.cards.contains { $0.id == atConnect } }
        let raised = try await harness.run("raiseCard", app == .moss
            ? ["title": "Raised after connect", "rich": true, "bot": bot?["id"] as? String ?? ""]
            : ["title": "Raised after connect", "rich": true, "session": codingSession ?? ""]) as! [String: Any]
        let afterConnect = raised["cardId"] as! String
        try await eventually("the card raised after connect on screen") { cards.cards.contains { $0.id == afterConnect } }
        // The rich card: every field drawn, the nine-item list and the long reason cut; nothing answers until both are open.
        let rich = try XCTUnwrap(cards.cards.first { $0.id == afterConnect })
        XCTAssertTrue(rich.drawnWhole)
        XCTAssertEqual(rich.cutFields, ["paths", "reason"])
        for f in ["what", "command", "reason", "source", "host", "paths", "detail"] { XCTAssertNotNil(rich.fields[f], "the engine's card carries \(f)") }
        try await eventually("the new card's wait over") { !cards.settling.contains(afterConnect) }
        XCTAssertFalse(cards.mayAnswer(rich), "refused by default before the view's report")
        cards.seenOnScreen(rich)
        XCTAssertFalse(cards.mayAnswer(rich))
        await cards.answer(rich, with: rich.options.first { $0.kind == .approve }!)
        XCTAssertTrue(cards.cards.contains { $0.id == afterConnect }, "nothing was answered while a part was cut")
        cards.open("paths", of: rich); cards.open("reason", of: rich)
        XCTAssertFalse(cards.mayAnswer(rich), "opened, not yet read to the end")
        cards.readOnScreen("paths", of: rich); cards.readOnScreen("reason", of: rich)
        for id in [atConnect, afterConnect] {
            let shown = cards.cards.first { $0.id == id }!
            let approve = shown.options.first { $0.kind == .approve }!
            cards.seenOnScreen(shown)
            try await eventually("\(id) answerable") { cards.mayAnswer(shown) }
            await cards.answer(shown, with: approve)
            XCTAssertNil(cards.notes[id], "the answer to \(id) was taken")
            let decision = try await harness.run("decision", ["cardId": id]) as? [String: Any]
            XCTAssertEqual(decision?["allowed"] as? Bool, true, "the engine took the phone's signed answer to \(id)")
        }

        // A card of fields, shapes and an answer this phone has never heard of: drawn whole, and each answer reaches the engine as itself.
        for id in ["book", "later", "no"] {
            let raised = try await harness.run("raiseCard", ["title": "Book the picnic?", "invented": true].merging(app == .moss ? ["bot": bot?["id"] as? String ?? ""] : ["session": codingSession ?? ""]) { a, _ in a }) as! [String: Any]
            let cardId = raised["cardId"] as! String
            try await eventually("the invented card on screen") { cards.cards.contains { $0.id == cardId } }
            let card = try XCTUnwrap(cards.cards.first { $0.id == cardId })
            XCTAssertNil(card.broken)
            XCTAssertEqual(card.fields["menu"], .list(["Focaccia", "Peaches"]))
            XCTAssertEqual(card.fields["spot"], .rows([.init(label: "Name", value: "The meadow"), .init(label: "Seats › Adults", value: "4"), .init(label: "Type", value: "place")]))
            let option = try XCTUnwrap(card.options.first { $0.id == id })
            cards.seenOnScreen(card)
            try await eventually("the invented card answerable") { cards.mayAnswer(card, with: option) }
            await cards.answer(card, with: option)
            XCTAssertNil(cards.notes[cardId])
            let decision = try await harness.run("decision", ["cardId": cardId]) as? [String: Any]
            XCTAssertEqual(decision?["optionId"] as? String, id, "the engine heard this answer")
            XCTAssertEqual(decision?["allowed"] as? Bool, id == "book")
        }

        // The conversation: a message out, the reply back, both through the link.
        let conversation: ConversationModel
        if app == .moss {
            let bots = try await client.bots()
            let alpha = try XCTUnwrap(bots.first { $0.name == "Alpha" })
            conversation = ConversationModel(source: .bot(alpha), client: client)
        } else {
            let rows = try await client.sessions()
            let row = try XCTUnwrap(rows.first { $0.id == codingSession })
            conversation = ConversationModel(source: .session(row), client: client)
        }
        await Task(priority: .userInitiated) { conversation.start() }.value
        try await eventually("the conversation loaded") { conversation.errorText == nil && conversation.offers != nil }
        // Subscribe before sending. Replay each actual transport event through the same reducer,
        // so an acknowledgement arriving in the same display frame cannot hide a missing transition.
        let receiptEvents = await client.events()
        let evidence = ConversationModel(source: conversation.source, client: client)
        let expected = app == .moss ? "Reply: Hello from the phone" : "Coding reply"
        conversation.draft = "Hello from the phone"
        let sent = await conversation.send()
        XCTAssertTrue(sent, conversation.errorText ?? "")
        try await eventually("the reply") { conversation.messages.contains { $0.text == expected } }
        XCTAssertTrue(conversation.messages.contains { $0.role == .user && $0.text == "Hello from the phone" })

        if app == .moss {
            let first = try XCTUnwrap(conversation.messages.last { $0.role == .user })
            try await eventually("first receipt on the newest message") { conversation.seenMessageID == first.id }
            try await receiptPicture("first", conversation: conversation, cards: cards)
            try await eventually("first turn finished") { !conversation.isRunning }
            conversation.draft = "A second message"
            let sentAgain = await conversation.send()
            XCTAssertTrue(sentAgain)
            try await eventually("second receipt replaces the first") {
                guard let last = conversation.messages.last(where: { $0.role == .user }) else { return false }
                return last.id != first.id && conversation.seenMessageID == last.id
                    && conversation.messages.contains { $0.text == "Reply: A second message" }
            }
            let second = try XCTUnwrap(conversation.seenMessageID)
            var transitions = [String]()
            // The real screen already saw the second acknowledgement, so these events are buffered.
            for await event in receiptEvents {
                let previous = evidence.seenMessageID
                evidence.apply(event)
                let current = evidence.seenMessageID
                if previous != current {
                    transitions.append(current == first.id ? "first" : current == second ? "second" : current == nil ? "none" : "other")
                }
                if current == second { break }
                if case .message(_, let m) = event, m.text == "Reply: A second message" { break }
            }
            print("IW receipt live transitions \(transitions)")
            XCTAssertEqual(transitions, ["first", "none", "second"])
            try await receiptPicture("second", conversation: conversation, cards: cards)
        } else {
            XCTAssertNil(conversation.seenMessageID)
        }

        if app == .code, let sid = codingSession {
            // An icon the person picks goes to the real engine and comes back on the session's row; clearing it leaves none,
            // and the phone draws its default pick for it.
            try await client.setSessionIcon(session: sid, icon: "rocket")
            var row = try await client.sessions().first { $0.id == sid }
            for _ in 0..<50 where row?.icon != "rocket" { try await Task.sleep(for: .milliseconds(100)); row = try await client.sessions().first { $0.id == sid } }
            XCTAssertEqual(row?.icon, "rocket", "the icon shows on the session's row")
            try await client.setSessionIcon(session: sid, icon: nil)
            row = try await client.sessions().first { $0.id == sid }
            for _ in 0..<50 where row?.icon != nil { try await Task.sleep(for: .milliseconds(100)); row = try await client.sessions().first { $0.id == sid } }
            XCTAssertNil(row?.icon, "cleared")
            XCTAssertEqual(SessionIcons.shown(icon: row?.icon, session: sid), SessionIcons.defaultID(for: sid))
            print("IW icon: set, read back on the row, cleared")

            // The session's own approval level goes to the real engine: "ask" is taken (at once or at the turn's end) and reads back on the
            // session's row; fully automatic is taken with the phone's one confirmation.
            let asked = try await client.setSessionLevel(session: sid, level: "ask", confirmed: false)
            print("IW level: ask taken, applies when the turn ends: \(asked.appliesWhenTurnEnds)")
            row = try await client.sessions().first { $0.id == sid }
            for _ in 0..<50 where row?.level != "ask" { try await Task.sleep(for: .milliseconds(100)); row = try await client.sessions().first { $0.id == sid } }
            XCTAssertEqual(row?.level, "ask", "the level shows on the session's row")
            _ = try await client.setSessionLevel(session: sid, level: "automatic", confirmed: true)
            print("IW level: automatic taken after the confirmation")

            // A real paired phone, through the generated bindings and the same desktop daemon.
            let folder = try XCTUnwrap(row?.root)
            let environment = try XCTUnwrap(row?.computer)
            let disposable = try await client.startSession(StartRequest(backend: "moss-code", computer: environment, root: "", chat: true))
            let deletion = SessionsListModel(client: client)
            await deletion.load()
            let target = try XCTUnwrap(deletion.sessions.first { $0.id == disposable })
            XCTAssertTrue(deletion.offersDeletion(target))
            do { _ = try await client.deleteCodingSession(disposable, confirmed: false); XCTFail("Missing confirmation") } catch {}
            let stillThere = try await client.sessions()
            XCTAssertTrue(stillThere.contains { $0.id == disposable })
            _ = try await deletion.delete(target, confirmed: true)
            let afterDeletion = try await client.sessions()
            XCTAssertFalse(afterDeletion.contains { $0.id == disposable })
            XCTAssertFalse(deletion.sessions.contains { $0.id == disposable })
            XCTAssertTrue(afterDeletion.contains { $0.id == sid })
            print("IW deletion: only the confirmed test session was removed")
            // A chat begun from the phone: the environment gives it a folder of its own.
            let chatID = try await client.startSession(StartRequest(backend: "moss-code", computer: environment, root: "", chat: true))
            let withChat = try await client.sessions()
            XCTAssertEqual(withChat.first { $0.id == chatID }?.chat, true)
            try await chatGoesFurther(chatID, client: client, harness: harness)
            try await asksBeside(in: folder, on: environment, cannot: sid, client: client)
            let agents = try await client.backends()
            XCTAssertTrue(agents.contains { $0.id == "fake-agent" && $0.canOrchestrate })
            let projectID = try await client.startSession(StartRequest(backend: "fake-agent", computer: environment,
                                                                        root: folder, projectName: "Store"))
            let startedRows = try await client.sessions()
            let lead = try XCTUnwrap(startedRows.first { $0.id == projectID })
            XCTAssertEqual(lead.codingProject, CodingProject(id: projectID, name: "Store"))
            XCTAssertTrue(lead.isProjectLead)
            let projectChat = ConversationModel(source: .session(lead), client: client)
            projectChat.start()
            try await eventually("the project conversation") { projectChat.offers != nil }
            projectChat.draft = "Check the store"
            let sentToLead = await projectChat.send()
            XCTAssertTrue(sentToLead)
            try await eventually("the lead's answer") {
                projectChat.messages.contains { $0.text == "Coding reply" } && !projectChat.isRunning
            }
            projectChat.stopListening()
            try await client.finishProject(session: projectID)
            let finalRows = try await client.sessions()
            let kept = try XCTUnwrap(finalRows.first { $0.id == projectID })
            XCTAssertNil(kept.codingProject)
            XCTAssertEqual(kept.status, .stopped)
            print("IW project: paired start, lead conversation, finish and retained session")
        }

        if app == .moss {
            // A reply with interface, through the real engine: the bot echoes an openui-lang block, the phone draws it
            // (a "Tuesday" button, not code), and a press of it is the person's next message, which the bot echoes.
            let pick = "Pick one\n\n```openui-lang\nroot = Card([Buttons([Button(\"Monday\"), Button(\"Tuesday\")])])\n```"
            conversation.draft = pick
            let asked = await conversation.send()
            XCTAssertTrue(asked, conversation.errorText ?? "")
            try await eventually("the echo with its block") { conversation.messages.contains { $0.role == .bot && $0.text.hasPrefix("Reply: Pick one") } }
            let echo = try XCTUnwrap(conversation.messages.last { $0.role == .bot && $0.text.hasPrefix("Reply: Pick one") })
            let drawn = VisualAnswers.drawnBlocks(in: echo.text)
            XCTAssertEqual(drawn.count, 1, "the echoed block is drawn, not shown as code: \(echo.text)")
            let labels = drawn.first.map(VisualAnswers.pressLabels(in:)) ?? []
            XCTAssertEqual(labels, ["Monday", "Tuesday"])
            print("VISUAL engine echo drawn: buttons \(labels)")
            try await eventually("the turn over") { conversation.canPress }
            let pressed = await conversation.sendPress("Tuesday")
            XCTAssertTrue(pressed, conversation.errorText ?? "")
            try await eventually("the press echoed") { conversation.messages.contains { $0.role == .bot && $0.text == "Reply: Tuesday" } }
            print("VISUAL engine press: 'Reply: Tuesday' came back")
        }

        // A file goes only where the composer offers one, and then rides the next message.
        let offers = try XCTUnwrap(conversation.offers)
        print("IW offers: pictures \(offers.pictures) files \(offers.files) limit \(offers.fileLimit ?? -1)")
        // The runner's engine offers files to a paired phone (a phone with an answer key, a session this computer runs).
        XCTAssertTrue(offers.files, "the engine's composer offers files here")
        // The session the composer is for (a bot's is its main session).
        let sid = app == .moss ? (try await client.bots().first { $0.name == "Alpha" }?.mainSession ?? "") : (codingSession ?? "")
        if offers.files {
            // The client's own call first, so a refusal says why (the model's line is the person's plain one).
            do { let f = try await client.stageFile(session: sid, name: "probe.txt", data: Data("probe\n".utf8)); print("IW staged \(f.path)") }
            catch { print("IW stageFile refused: \(error)"); XCTFail("stageFile: \(error)") }
            await conversation.stageFile(name: "notes.txt", size: 12, data: Data("hello, file\n".utf8))
            XCTAssertEqual(conversation.stagedFiles.count, 1, conversation.errorText ?? "")
            conversation.draft = "With a file"
            let withFile = await conversation.send()
            XCTAssertTrue(withFile, conversation.errorText ?? "")
            try await eventually("the message with its file") { conversation.messages.contains { $0.role == .user && $0.text.hasPrefix("With a file") && $0.files.first?.file != nil } }
            // Its card gets it back from the library, once.
            let sent = try XCTUnwrap(conversation.messages.last { $0.role == .user && !$0.files.isEmpty }), card = sent.files[0]
            XCTAssertEqual([sent.wordsAlone, card.name], ["With a file", "notes.txt"])
            let id = try XCTUnwrap(card.file)
            try await eventually("the library has it") { (try? await client.keptFiles([id]))?.first?.state == .ready }
            let kept = try await client.keptFiles([id]).first
            XCTAssertEqual(kept?.size, 12)
            let got = await conversation.fetchReplyFile(card, in: sent)
            XCTAssertEqual(got.flatMap { try? Data(contentsOf: $0) }, Data("hello, file\n".utf8), conversation.keptFiles.refused.values.first ?? "")
            let again = await conversation.fetchReplyFile(card, in: sent)
            XCTAssertEqual(again, got)
            print("IW a sent file came back from the library: it lies on \(kept?.on ?? "no named one")")
            // Every file of the person's in one list: found by its name, opened from there, deleted once for every device.
            var found: MossPhoneKit.LibraryItem?
            try await eventually("the library lists it") { found = (try? await client.library(LibraryAsk("notes"), cursor: nil))?.items.first { $0.kept.contains(id) }; return found != nil }
            let listed = try XCTUnwrap(found)
            XCTAssertEqual([listed.name, listed.on], ["notes.txt", "Studio"])
            let space = try await client.librarySpace()
            XCTAssertGreaterThan(space.bytes, 0)
            let piece = try await client.filePiece(.library(id: listed.id), offset: 7)
            XCTAssertEqual(piece, FilePiece(size: 12, bytes: Data("file\n".utf8), next: nil))
            try await client.removeFromLibrary(listed.kept)
            let gone = try await client.keptFiles([id]).first
            XCTAssertEqual(gone?.state, .deleted)
            print("IW library: listed by name, a piece of it read, deleted")
        } else {
            do { _ = try await client.stageFile(session: "none", name: "x", data: Data([1])); XCTFail("a file where none is offered") } catch is NotAvailableYet {}
        }
        if offers.pictures {
            // The smallest PNG there is: one pixel.
            let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!
            do { _ = try await client.stageImage(session: sid, data: png); print("IW picture staged") } catch { print("IW stageImage refused: \(error)") }
            await conversation.stage(png, thumbnail: png)
            XCTAssertEqual(conversation.staged.count, 1, conversation.errorText ?? "")
            conversation.draft = "With a picture"
            let withPicture = await conversation.send()
            XCTAssertTrue(withPicture, conversation.errorText ?? "")
        }
        if app == .moss {
            // A bot's open question (it doesn't wait): shown where the composer is, live; skipped once, answered once; each
            // drawn where it was asked with how it ended, and the person's answer drawn as the answer to it.
            for round in ["skip", "answer"] {
                conversation.draft = "ask me"
                let asking = await conversation.send()
                XCTAssertTrue(asking, conversation.errorText ?? "")
                try await eventually("the bot's question (\(round))") { conversation.question != nil }
                let q = try XCTUnwrap(conversation.question)
                print("IW question \(q.callId): \(q.text)")
                if round == "skip" {
                    let skipped = await conversation.skipQuestion(q)
                    XCTAssertTrue(skipped, conversation.errorText ?? "")
                    try await eventually("drawn as skipped") { conversation.messages.contains { $0.question?.callId == q.callId && $0.question?.state == .skipped } }
                } else {
                    let answered = await conversation.answerQuestion([q.text: "Green"], to: q)
                    XCTAssertTrue(answered, conversation.errorText ?? "")
                    try await eventually("drawn as answered") { conversation.messages.contains { $0.question?.callId == q.callId && $0.question?.state == .answered } }
                    try await eventually("the person's answer, naming its question") { conversation.messages.contains { $0.role == .user && $0.answersQuestion == q.callId } }
                }
                XCTAssertNil(conversation.question, "the composer is back")
                let open = try await client.pendingQuestion(session: sid)
                XCTAssertNil(open, "nothing is left open on the engine")
            }

            // A bot made from the phone (the engine's `bot.create` door): it is listed next.
            let made = try await client.createBot(name: "Gamma", model: nil, instructions: "Plan our meals.")
            let listed = try await client.bots()
            XCTAssertTrue(listed.contains { $0.id == made.id })
            // What it should do is its instructions, read and changed from the phone.
            let told = try await client.host(HostRequest.instructions(made.id))
            XCTAssertEqual(told, "Plan our meals.")
            let changed = try await client.host(HostRequest.setInstructions(made.id, "Plan our meals. No fish."))
            XCTAssertEqual(changed, .applied)
            let now = try await client.host(HostRequest.instructions(made.id))
            XCTAssertEqual(now, "Plan our meals. No fish.")
            try await botOnScreen(XCTUnwrap(listed.first { $0.id == made.id }), client: client, harness: harness)
        }

        // The tab the bot (or the coding session) has open on the computer: the Browser button is there for it, its stream
        // is watched (the engine's config, then each keyframe in order), every frame acknowledged, and leaving tells the
        // engine to stop the encoder.
        let tabOwner: [String: Any] = app == .moss ? ["bot": bot?["id"] as? String ?? ""] : ["session": codingSession ?? ""]
        let tabId = (try await harness.run("openTab", tabOwner) as! [String: Any])["id"] as! String
        try await eventually("the Browser button's tab") { await conversation.refreshBrowser(); return conversation.browserTab?.id == tabId }
        let watch = try await client.watchTab(id: tabId)
        final class Heard: @unchecked Sendable { let lock = NSLock(); var pieces: [TabPiece] = [] }
        let heard = Heard()
        let reader = Task {
            while let piece = await watch.nextPiece() {
                heard.lock.withLock { heard.pieces.append(piece) }
                if case .frame(_, let ts, _) = piece { watch.ack(timestamp: ts) }
            }
        }
        _ = try await harness.run("feedTab", ["tab": tabId, "from": 1, "count": 3])
        try await eventually("the config and three frames") { heard.lock.withLock { heard.pieces.count } >= 4 }
        _ = try await harness.run("feedTab", ["tab": tabId, "from": 4, "count": 1, "config": false])
        try await eventually("a fourth frame once the first were acknowledged") { heard.lock.withLock { heard.pieces.count } >= 5 }
        let got = heard.lock.withLock { heard.pieces }
        XCTAssertEqual(got.first, .config(codec: .jpeg, width: 640, height: 400, codecString: "jpeg"))
        let frames: [(Int64, Data)] = got.compactMap { if case .frame(_, let ts, let d) = $0 { return (ts, d) } else { return nil } }
        XCTAssertEqual(frames.map(\.0), [1000, 2000, 3000, 4000])
        XCTAssertEqual(frames.map(\.1), (1...4).map { Data([0xff, 0xd8, UInt8($0), 0xff, 0xd9]) })
        watch.stop()
        reader.cancel()
        try await eventually("the engine told the app to stop the encoder") { ((try? await harness.run("tabStreams", ["tab": tabId])) as? [String])?.last == "off" }

        let browserSession = try XCTUnwrap(codingSession ?? (bot?["mainSession"] as? String))
        if let issue = await phoneBrowserIssue({
            try await browserOnPhone(harness, client: client, host: browser, session: browserSession)
        }) {
            record(issue)
            return
        }

        // The engine restarts on the same home: the phone dials back, and the conversation keeps working.
        let before = conversation.messages.count
        _ = try await harness.run("restart")
        try await linkUp("the link up again", client, seconds: 90)
        conversation.draft = "After the restart"
        var again = false
        try await eventually("a send after the restart", seconds: 60) {
            if !again { again = await conversation.send() }
            return again
        }
        try await eventually("the reply after the restart", seconds: 60) { conversation.messages.count >= before + 2 && conversation.messages.last?.role != .user }

        // The system holds every one of Swift's shared threads: a message goes out and its reply comes, a card comes and is answered, and the phone
        // is unpaired. Each is begun as a button begins it. Unpairing leaves nothing of the pairing in the Keychain, the device's own keys included.
        DefaultsPinStore(defaults: .standard).pinned = ["alpha"]
        try await whileTheThreadsWait {
            let there = conversation.messages.count
            var sent: Bool?, answered = false, unpaired = false
            conversation.draft = "While the threads wait"
            Task(priority: .userInitiated) { sent = await conversation.send() }
            try await eventually("a message sent, no shared thread free") { sent != nil }
            XCTAssertEqual(sent, true, conversation.errorText ?? "")
            try await eventually("its reply, no shared thread free", seconds: 60) { conversation.messages.count >= there + 2 && conversation.messages.last?.role != .user }

            let id = (try await harness.run("raiseCard", ["title": "While the threads wait"]) as! [String: Any])["cardId"] as! String
            try await eventually("a card, no shared thread free") { cards.cards.contains { $0.id == id } }
            let shown = try XCTUnwrap(cards.cards.first { $0.id == id }), approve = try XCTUnwrap(shown.options.first { $0.kind == .approve })
            cards.seenOnScreen(shown)
            var checks = 0
            defer { print("IW card: \(checks) checks until it was answerable") }
            do { try await eventually("the card answerable, no shared thread free") { checks += 1; return cards.mayAnswer(shown) } } catch {
                let now = cards.cards.first { $0.id == id }
                print("IW card not answerable: \(cards.waitReason(shown) ?? "nothing it waits for"); there: \(now != nil), as it was: \(now == shown), note: \(String(describing: cards.note(for: shown))), the app in front: \(cards.appActive)")
                throw error
            }
            Task(priority: .userInitiated) { await cards.answer(shown, with: approve); answered = true }
            try await eventually("the card answered, no shared thread free") { answered }
            XCTAssertNil(cards.notes[id])
            let decision = try await harness.run("decision", ["cardId": id]) as? [String: Any]
            XCTAssertEqual(decision?["allowed"] as? Bool, true)

            cards.stopListening(); conversation.stopListening()
            Task(priority: .userInitiated) { await client.unpair(); unpaired = true }
            try await eventually("unpaired, no shared thread free") { unpaired }
            print("IW threads held: sent, answered by the bot, a card answered, unpaired")
        }
        XCTAssertEqual(try items.count(), 0, "every Keychain item is gone")
        XCTAssertNil(UserDefaults.standard.object(forKey: DefaultsPinStore.defaultKey), "nothing of the computer stays in the app's settings")

        // Pairing again makes a new device; the computer revoking it leaves the phone with nothing of the pairing.
        let phonesBefore = Set(try await harness.run("phones") as? [String] ?? [])
        let again2 = try await harness.run("begin") as! [String: Any]
        let p2 = try await client.beginPairing(code: again2["qr"] as! String)
        let w2 = try await harness.run("words", ["pairingId": again2["pairingId"] as! String]) as? [String]
        XCTAssertEqual(p2.words, w2)
        async let c2 = client.confirmPairing(p2)
        _ = try await harness.run("confirm", ["pairingId": again2["pairingId"] as! String, "words": w2 ?? []])
        _ = try await c2
        try await linkUp("the link up for the new device", client)
        let newPhones = Set(try await harness.run("phones") as? [String] ?? []).subtracting(phonesBefore)
        XCTAssertEqual(newPhones.count, 1, "the second pairing is a new device")
        _ = try await harness.run("revoke", ["device": newPhones.first ?? ""])
        try await eventually("the revoked phone keeps nothing", seconds: 60) { (try? items.count()) == 0 }
        let afterRevoke = await client.connectionState()
        XCTAssertNotEqual(afterRevoke, .connected)
    }
}

/// The view's steps in one: a settled surface, the report, a frame after it.
@MainActor extension CardsModel {
    func seenOnScreen(_ card: Card) { report { sighted(card, on: "engine-test") } }
    func readOnScreen(_ field: String, of card: Card) { report { readEnd(field, of: card, on: "engine-test") } }
    private func report(_ make: () -> Void) {
        let id = "engine-test"
        if !isPresented(id) {
            surface(id, inFront: true)
            layout(id, SurfaceLayout(contentSize: CGSize(width: 1, height: 1), visible: .init(x: 0, y: 0, width: 1, height: 1)), userScrolling: false)
            if let t = frameRequest[id] { framePresented(id, ticket: t) }
        }
        make()
        if let t = frameRequest[id] { framePresented(id, ticket: t) }
    }
}
