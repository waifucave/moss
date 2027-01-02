import XCTest
@testable import MossPhoneKit

/// The ways in from outside: asking a bot from Siri or Shortcuts, the long press on the app's icon, and a file another app hands over.
@MainActor
final class OutsideDoorsTests: XCTestCase {
    private func item(_ id: String, host: String = "default", at: Int64 = 0) -> DoorItem {
        DoorItem(host: host, subject: id, name: id.capitalized, place: "Studio", at: at)
    }
    private func ask(_ bot: DoorItem?, _ words: String, _ client: FakeEngineClient?, within: Duration = .seconds(20)) async throws -> (bot: String, outcome: PhoneAsk.Outcome) {
        try await PhoneAsk.ask(bot, words, client: client, within: within, reach: .milliseconds(50))
    }
    private func refusal(_ bot: DoorItem?, _ words: String, _ client: FakeEngineClient?, line: UInt = #line) async -> DoorRefusal? {
        do { _ = try await ask(bot, words, client); XCTFail("it was sent", line: line); return nil } catch { return error as? DoorRefusal }
    }
    private func sent(_ client: FakeEngineClient, _ n: Int, line: UInt = #line) async {
        for _ in 0..<400 { if await client.sent.count >= n { return }; try? await Task.sleep(for: .milliseconds(10)) }
        XCTFail("not sent in time", line: line)
    }

    // MARK: Asking a bot

    func testAskingSendsTheWordsAsAMessageAndSaysTheAnswer() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        async let asked = ask(item("juniper"), "  What is on today?\n", client)
        await sent(client, 1)
        await client.finishTurn(session: "s_juniper", reply: "Two things: **lunch** at one, and the dentist.")
        let (bot, outcome) = try await asked
        let messages = await client.sent
        XCTAssertEqual(messages.map(\.session), ["s_juniper"])
        XCTAssertEqual(messages.map(\.text), ["What is on today?"])
        XCTAssertEqual(outcome, .answered("Two things: lunch at one, and the dentist."))
        XCTAssertEqual(outcome.words(bot), "Two things: lunch at one, and the dentist.")
    }

    func testAnAnswerThatTakesLongerComesInTheApp() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let (bot, outcome) = try await ask(item("juniper"), "Plan my week", client, within: .milliseconds(300))
        XCTAssertEqual(outcome.words(bot), "Juniper is on it.")
        let messages = await client.sent
        XCTAssertEqual(messages.count, 1)
    }

    func testNoBotNamedMeansMOSS() {
        let others = SampleData.bots, moss = Bot(id: "m", name: "MOSS", mainSession: "s_m")
        XCTAssertEqual(PhoneAsk.pick(nil, among: others + [moss])?.id, "m")
        XCTAssertEqual(PhoneAsk.pick(nil, among: others)?.id, others.first?.id)
        XCTAssertEqual(PhoneAsk.pick("pip", among: others + [moss])?.id, "pip")
        XCTAssertNil(PhoneAsk.pick("gone", among: others))
        XCTAssertNil(PhoneAsk.pick(nil, among: []))
    }

    func testLongWordsAreSentWhole() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let words = String(repeating: "one more word ", count: 4000).trimmingCharacters(in: .whitespaces)
        _ = try await ask(item("juniper"), words, client, within: .milliseconds(200))
        let messages = await client.sent
        XCTAssertEqual(messages.first?.text, words)
    }

    func testNotPairedOffAndGoneAreSaidPlainlyAndNothingIsSent() async {
        let unpaired = FakeEngineClient(scenario: .unpaired), off = FakeEngineClient(scenario: .unreachable), paired = FakeEngineClient(scenario: .quiet)
        let noClient = await refusal(nil, "Hello", nil), notPaired = await refusal(nil, "Hello", unpaired)
        let isOff = await refusal(item("juniper"), "Hello", off)
        let noBot = await refusal(item("nobody"), "Hello", paired), noHost = await refusal(item("juniper", host: "elsewhere"), "Hello", paired)
        let noWords = await refusal(item("juniper"), " \n ", paired)
        XCTAssertEqual(noClient, .notPaired); XCTAssertEqual(notPaired, .notPaired)
        XCTAssertEqual(isOff, .unreachable(SampleData.computerName))
        XCTAssertEqual(isOff?.words, "Can't reach Studio. Is it on?")
        XCTAssertEqual(noBot, .botGone); XCTAssertEqual(noHost, .hostGone); XCTAssertEqual(noWords, .noWords)
        for client in [unpaired, off, paired] { let messages = await client.sent; XCTAssertTrue(messages.isEmpty) }
    }

    func testABotOnAnotherEnvironmentIsAskedThere() async throws {
        let client = FakeEngineClient(scenario: .multiHost)
        let hosts = await client.hosts()
        let other = try XCTUnwrap(hosts.first { !$0.isActive })
        _ = try await ask(item("cedar", host: other.id), "Hello", client, within: .milliseconds(200))
        let active = await client.pairedComputer?.id, messages = await client.sent
        XCTAssertEqual(active, other.id)
        XCTAssertEqual(messages.count, 1)
    }

    // MARK: What counts as the answer

    private let bot = Bot(id: "j", name: "Juniper", mainSession: "s")
    private func mine(_ mark: Delivery?) -> EngineEvent { .message(subject: "s", ChatMessage(id: "s#5", role: .user, text: "Hello", at: 1, delivery: mark)) }
    private func says(_ text: String, _ session: String = "s") -> EngineEvent { .message(subject: session, ChatMessage(id: UUID().uuidString, role: .bot, text: text, at: 2)) }

    func testAnAnswerToAnEarlierMessageIsNotThisOnes() {
        let ear = AnswerEar(bot: bot, words: "Hello")
        for event: EngineEvent in [.statusLine(subject: "s", line: "Juniper is thinking"), mine(.queued), says("About the other thing"), .statusLine(subject: "s", line: nil),
                                   .statusLine(subject: "s", line: "Juniper is thinking"), .delivered(subject: "s", id: "s#5", mark: .taken), says("Elsewhere", "t")] {
            XCTAssertFalse(ear.hears(event))
        }
        XCTAssertEqual(ear.outcome, .working)
        XCTAssertFalse(ear.hears(says("Hello to you")))
        XCTAssertFalse(ear.hears(says("Anything else?")))
        XCTAssertTrue(ear.hears(.statusLine(subject: "s", line: nil)))
        XCTAssertEqual(ear.outcome, .answered("Hello to you\nAnything else?"))
    }

    func testAMessageThatWaitsNoLongerIsAnsweredByTheTurnThatRuns() {
        let ear = AnswerEar(bot: bot, words: "Hello")
        for event: EngineEvent in [mine(.queued), .delivered(subject: "s", id: "s#5", mark: nil), .statusLine(subject: "s", line: "Juniper is thinking"),
                                   .delivered(subject: "s", id: "s#5", mark: .taken), says("Hello to you")] { XCTAssertFalse(ear.hears(event)) }
        XCTAssertTrue(ear.hears(.statusLine(subject: "s", line: nil)))
        XCTAssertEqual(ear.outcome, .answered("Hello to you"))
    }

    func testAQuestionOrACardSendsThePersonToTheApp() throws {
        let asks = AnswerEar(bot: bot, words: "Hello")
        XCTAssertFalse(asks.hears(mine(nil)))
        XCTAssertTrue(asks.hears(.message(subject: "s", ChatMessage(id: "q", role: .question, text: "Which one?", at: 3))))
        XCTAssertEqual(asks.outcome.words("Juniper"), "Juniper needs you. Open MOSS.")

        var card = try XCTUnwrap(SampleData.cards.first)
        card.bot = "j"
        let waits = AnswerEar(bot: bot, words: "Hello")
        XCTAssertFalse(waits.hears(.cardRequested(card)), "one that waited before is not about this message")
        XCTAssertFalse(waits.hears(mine(nil)))
        XCTAssertTrue(waits.hears(.cardRequested(card)))
        XCTAssertEqual(waits.outcome, .asks)
    }

    func testATurnWithoutWordsAndAMessageThatDidNotArriveAreSaid() {
        let silent = AnswerEar(bot: bot, words: "Hello")
        _ = silent.hears(mine(nil)); _ = silent.hears(.statusLine(subject: "s", line: "Juniper is thinking"))
        XCTAssertTrue(silent.hears(.statusLine(subject: "s", line: nil)))
        XCTAssertEqual(silent.outcome, .silent)
        let lost = AnswerEar(bot: bot, words: "Hello")
        _ = lost.hears(mine(.queued))
        XCTAssertTrue(lost.hears(.delivered(subject: "s", id: "s#5", mark: .notDelivered(why: nil))))
        XCTAssertEqual(lost.outcome, .notDelivered)
    }

    func testALongAnswerIsCutAtAWordAndPointsToTheApp() {
        let said = PhoneAsk.said(String(repeating: "word ", count: 400))
        XCTAssertLessThan(said.count, 640)
        XCTAssertTrue(said.hasSuffix("word… The rest is in MOSS."), String(said.suffix(40)))
        XCTAssertEqual(PhoneAsk.said("Short."), "Short.")
    }

    // MARK: The doors

    func testAPlaceReplacesAnEarlierOneAndComesBeforeTheFiles() throws {
        let doors = PhoneDoors(), file = IncomingFile(named: "a.txt")
        doors.open(.file(file))
        doors.open(.bot("alpha", host: nil))
        doors.open(.newMessage)
        XCTAssertEqual(doors.asked?.door, .newMessage)
        doors.finish(try XCTUnwrap(doors.asked))
        XCTAssertEqual(doors.asked?.door, .file(file))
        doors.finish(try XCTUnwrap(doors.asked))
        XCTAssertNil(doors.asked)
    }

    func testTheIconOffersSomethingNewAndTheLastThree() {
        let list = [item("alpha", at: 1), item("luna", at: 9), item("pip", at: 5), item("fig", at: 7)]
        let moss = QuickActions.items(list, app: .moss), code = QuickActions.items(list, app: .code)
        XCTAssertEqual(moss.map(\.localizedTitle), ["New message", "Luna", "Fig", "Pip"])
        XCTAssertEqual(code.map(\.localizedTitle), ["New session", "Luna", "Fig", "Pip"])
        XCTAssertEqual(moss.compactMap { QuickActions.door($0) }, [.newMessage, .bot("luna", host: "default"), .bot("fig", host: "default"), .bot("pip", host: "default")])
        XCTAssertEqual(code.compactMap { QuickActions.door($0) }.prefix(2), [.newSession(words: ""), .session("luna", host: "default")])
        XCTAssertTrue(QuickActions.items([], app: .moss).isEmpty)
    }

    func testTheNamesOfAnEnvironmentGoWithItsPairing() throws {
        let name = "outside-doors-tests", store = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { store.removePersistentDomain(forName: name) }
        DoorList.keep([item("alpha"), item("luna")], host: "default", store)
        DoorList.keep([item("cedar", host: "two")], host: "two", store)
        XCTAssertEqual(DoorList.all(store).map(\.subject), ["cedar", "alpha", "luna"])
        DoorList.keep([item("luna")], host: "default", store)
        XCTAssertEqual(DoorList.all(store).map(\.subject), ["luna", "cedar"])
        XCTAssertEqual(DoorList.matching("CED", store).map(\.id), ["two::cedar"])
        DefaultsPinStore.clear(hostID: "two", defaults: store)
        XCTAssertEqual(DoorList.all(store).map(\.subject), ["luna"])
        DefaultsPinStore.clear(defaults: store)
        XCTAssertTrue(DoorList.all(store).isEmpty)
    }

    func testSessionsAreReadOnceTheLinkIsUpWhenTheAppStartedBeforeIt() async {
        let client = FakeEngineClient(scenario: .unreachable), sessions = SessionsListModel(client: client)
        let bar = TabBarModel(client: client, sessions: sessions, store: MemoryBarStore(), computer: "Studio")
        await bar.start()
        XCTAssertTrue(sessions.loadFailed)
        await client.setConnection(.connected)
        for _ in 0..<400 where sessions.loadFailed { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(sessions.loadFailed)
        XCTAssertFalse(sessions.sessions.isEmpty)
        bar.stop()
    }

    // MARK: Files

    private lazy var doors = PhoneDoors()
    /// A folder of the test's own; it goes afterwards.
    private func folder(_ name: String) throws -> URL {
        let whole = FileManager.default.temporaryDirectory.appending(path: "outside-doors-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: whole) }
        let folder = whole.appending(path: name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }
    /// What the app is told of a file: the door it opened.
    private func handed(_ url: URL, inbox: URL = FileFetch.inbox) throws -> IncomingFile {
        doors.take(url, inbox: inbox)
        let asked = try XCTUnwrap(doors.asked)
        doors.finish(asked)
        guard case .file(let file) = asked.door else { throw CocoaError(.fileNoSuchFile) }
        addTeardownBlock { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
        XCTAssertEqual(file.name, url.lastPathComponent)
        return file
    }
    private func file(_ name: String, _ data: Data) async throws -> IncomingFile {
        let inbox = try folder("Inbox"), url = inbox.appending(path: name)
        try data.write(to: url)
        let file = try handed(url, inbox: inbox)
        let came = await doors.came(file)
        XCTAssertTrue(came)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path), "the system's copy for this app is not left behind")
        XCTAssertFalse(FileManager.default.fileExists(atPath: inbox.path), "nor an empty Inbox, which would show in the MOSS folder")
        return file
    }
    /// A file another app handed over is fetched with none of Swift's shared threads free.
    func testAFileHandedOverComesWhileTheSystemHoldsEveryOneOfSwiftsThreads() throws {
        let inbox = try folder("Inbox"), url = inbox.appending(path: "plan.txt")
        try Data("plan".utf8).write(to: url)
        var file: IncomingFile?, came: Bool?
        ThreadsWaiting().during {
            // At the app's own priority: a test's main thread has a lower one, whose work the held threads don't stop.
            Task(priority: .userInitiated) {
                file = try? handed(url, inbox: inbox)
                if let file { came = await doors.came(file) }
            }
            XCTAssertTrue(ThreadsWaiting.main(10) { came != nil })
        }
        XCTAssertEqual(came, true)
        XCTAssertEqual(try file.map { try Data(contentsOf: $0.url) }, Data("plan".utf8))
    }
    private func box(_ client: FakeEngineClient, _ id: String) async -> ConversationModel {
        let model = ConversationModel(source: .bot(SampleData.bots.first { $0.id == id }!), client: client)
        await model.load()
        return model
    }

    func testAFileLandsInTheBoxUnsentAndCanGoToAnotherOne() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let juniper = await box(client, "juniper"), pip = await box(client, "pip")
        let notes = try await file("Notes.txt", Data("Milk".utf8))
        juniper.draft = "Words that stay"
        await juniper.land([notes], from: doors)
        XCTAssertNil(juniper.errorText)
        XCTAssertEqual(juniper.stagedFiles.map(\.name), ["Notes.txt"])
        XCTAssertEqual(juniper.handed, [notes])
        var sent = await client.sent
        XCTAssertTrue(sent.isEmpty)

        doors.moving = .init(files: juniper.handed, from: juniper.subject, bots: true) { juniper.letGo([notes]) }
        doors.moved(to: "pip")
        XCTAssertTrue(juniper.stagedFiles.isEmpty); XCTAssertTrue(juniper.handed.isEmpty)
        XCTAssertEqual(juniper.draft, "Words that stay")
        XCTAssertEqual(doors.landing(in: "juniper"), 0)
        XCTAssertEqual(doors.landing(in: "pip"), 1)
        for one in doors.takeLandings(in: "pip") { await pip.land([one], from: doors) }
        XCTAssertEqual(doors.landing(in: "pip"), 0)
        XCTAssertEqual(pip.handed, [notes])

        // Once it is sent there is nothing left to move.
        pip.draft = "Read this"
        let done = await pip.send()
        XCTAssertTrue(done); XCTAssertTrue(pip.handed.isEmpty)
        sent = await client.sent
        XCTAssertEqual(sent.map(\.session), ["s_pip"])
    }

    func testTheSamePlaceChosenAgainChangesNothing() async throws {
        let client = FakeEngineClient(scenario: .quiet)
        let juniper = await box(client, "juniper"), notes = try await file("Notes.txt", Data("Milk".utf8))
        await juniper.land([notes], from: doors)
        doors.moving = .init(files: [notes], from: "juniper", bots: true) { juniper.letGo([notes]) }
        doors.moved(to: "juniper")
        XCTAssertNil(doors.moving)
        XCTAssertEqual(juniper.handed, [notes]); XCTAssertEqual(doors.landing(in: "juniper"), 0)
    }

    func testAFileTooLargeIsRefusedWithItsLimit() async throws {
        let client = FakeEngineClient(scenario: .quiet), model = await box(client, "juniper")
        let big = try await file("Film.mov", Data())
        // As large as it says, with nothing written: no 50 MB on the runner's disk.
        let handle = try FileHandle(forWritingTo: big.url)
        try handle.truncate(atOffset: UInt64(FakeEngineClient.fileLimit) + 1)
        try handle.close()
        await model.land([big], from: doors)
        XCTAssertTrue(model.stagedFiles.isEmpty); XCTAssertTrue(model.handed.isEmpty)
        XCTAssertTrue(model.errorText?.hasPrefix("That file is too big. The limit is ") == true, model.errorText ?? "nothing said")
    }

    func testAPictureLandsAsAPicture() async throws {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { $0.fill(CGRect(x: 0, y: 0, width: 20, height: 20)) }
        let client = FakeEngineClient(scenario: .quiet), model = await box(client, "juniper")
        let shot = try await file("Shot.png", try XCTUnwrap(image.pngData()))
        await model.land([shot], from: doors)
        XCTAssertEqual(model.staged.count, 1); XCTAssertTrue(model.stagedFiles.isEmpty)
        XCTAssertEqual(model.handed, [shot])
        // A name that says picture on something else is a file like any other.
        await model.land([try await file("Not one.png", Data("words".utf8))], from: doors)
        XCTAssertEqual(model.stagedFiles.map(\.name), ["Not one.png"])
        // One more than a message carries is refused in words.
        for _ in 0..<7 { await model.stage(Data([1]), thumbnail: Data()) }
        await model.land([try await file("Ninth.png", try XCTUnwrap(image.pngData()))], from: doors)
        XCTAssertEqual(model.staged.count, 8); XCTAssertEqual(model.stagedFiles.count, 1)
        XCTAssertEqual(model.errorText, "A message can carry 8 pictures.")
    }

    func testTheOriginalIsUnchangedAfterSending() async throws {
        // A folder of theirs may be called Inbox too.
        let url = try folder("Inbox").appending(path: "Notes.txt")
        try Data("Milk".utf8).write(to: url)
        let written = Date(timeIntervalSince1970: 1_700_000_000)
        try FileManager.default.setAttributes([.modificationDate: written], ofItemAtPath: url.path)
        let client = FakeEngineClient(scenario: .quiet), model = await box(client, "juniper"), notes = try handed(url)
        await model.land([notes], from: doors)
        XCTAssertEqual(model.handed, [notes])
        model.draft = "Read this"
        let done = await model.send(), staged = await client.stagedFiles
        XCTAssertTrue(done)
        XCTAssertEqual(staged.count, 1)
        XCTAssertEqual(try Data(contentsOf: url), Data("Milk".utf8))
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: url.path)[.modificationDate] as? Date, written)
    }

    /// Holds a file as an app that is still writing it does, until `free` is called: whoever reads it waits.
    private func held(_ url: URL) async -> DispatchSemaphore {
        let free = DispatchSemaphore(value: 0)
        await withCheckedContinuation { holding in
            DispatchQueue.global().async {
                NSFileCoordinator().coordinate(writingItemAt: url, error: nil) { _ in holding.resume(); free.wait() }
            }
        }
        return free
    }
    private func until(_ line: UInt = #line, _ done: () -> Bool) async {
        for _ in 0..<400 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(done(), "not in time", line: line)
    }

    func testAFileOnItsWayIsShownAndNothingIsSentWithoutIt() async throws {
        let url = try folder("Cloud").appending(path: "Notes.txt")
        try Data("Milk".utf8).write(to: url)
        let model = await box(FakeEngineClient(scenario: .quiet), "juniper"), free = await held(url), notes = try handed(url)
        model.draft = "Read this"
        let landing = Task { await model.land([notes], from: doors) }
        await until { model.coming == [notes] }
        XCTAssertFalse(model.canSend); XCTAssertEqual(model.handed, [notes])
        free.signal()
        await landing.value
        XCTAssertTrue(model.coming.isEmpty); XCTAssertTrue(model.canSend)
        XCTAssertEqual(model.stagedFiles.map(\.name), ["Notes.txt"])
    }

    func testAFileOnItsWayCanBeStopped() async throws {
        let url = try folder("Cloud").appending(path: "Notes.txt")
        try Data("Milk".utf8).write(to: url)
        let model = await box(FakeEngineClient(scenario: .quiet), "juniper"), free = await held(url), notes = try handed(url)
        model.draft = "Never mind"
        let landing = Task { await model.land([notes], from: doors) }
        await until { model.coming == [notes] }
        model.stopComing(notes, doors: doors)
        XCTAssertTrue(model.coming.isEmpty); XCTAssertTrue(model.canSend)
        // Its wait ends though the file is still held.
        await landing.value
        free.signal()
        XCTAssertTrue(model.stagedFiles.isEmpty); XCTAssertNil(model.errorText)
    }

    func testTheLineSaysWhoseItIsAndThatAQuestionComesFirst() {
        XCTAssertEqual(HandedLine.words(["Notes.txt"], title: "Luna", behindQuestion: false), "For Luna")
        XCTAssertEqual(HandedLine.words(["Notes.txt"], title: "Luna", behindQuestion: true), "Notes.txt is kept until you answer")
        XCTAssertEqual(HandedLine.words(["a", "b"], title: "Luna", behindQuestion: true), "2 files are kept until you answer")
    }

    func testAFileThatDoesNotComeSaysSoInOneLine() async throws {
        let model = await box(FakeEngineClient(scenario: .quiet), "juniper"), place = try folder("Cloud")
        await model.land([try handed(place.appending(path: "Gone.pdf"))], from: doors)
        XCTAssertEqual(model.errorText, "Gone.pdf didn't come. Try to open it again.")
        XCTAssertTrue(model.coming.isEmpty); XCTAssertTrue(model.stagedFiles.isEmpty)
        // A folder is no file.
        await model.land([try handed(place)], from: doors)
        XCTAssertEqual(model.errorText, "Cloud didn't come. Try to open it again.")
    }
}
