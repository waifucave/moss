import Foundation

/// Why something asked for from outside was not done, in words Siri says.
public enum DoorRefusal: Error, Equatable, Sendable, CustomLocalizedStringResourceConvertible {
    case noWords, notPaired, unreachable(String), forgotten(String), hostGone, botGone, noBots, notSent, notAgreed
    /// The bot's environment is paired, and this phone couldn't open it: why.
    case notOpened(String)

    public var words: String {
        switch self {
        case .noWords: "There was nothing to send."
        case .notPaired: "This phone isn't paired yet. Open MOSS to pair it."
        case .unreachable(let name): phoneText("Can't reach {0}. Is it on?", name)
        case .forgotten(let name): phoneText("{0} isn't paired with this phone any more. Open MOSS to pair it again.", name)
        case .hostGone: "That bot's environment isn't paired with this phone any more."
        case .notOpened(let why): why
        case .botGone: "That bot isn't there any more."
        case .noBots: "There are no bots yet. Open MOSS to make one."
        case .notSent: "Your message wasn't sent. Try it in MOSS."
        case .notAgreed: phoneText("Open the app once and agree where your messages go.")
        }
    }
    public var localizedStringResource: LocalizedStringResource { "\(phoneText(words))" }
}

/// Asks a bot from outside the app. The message goes the message box's own way (`ConversationModel.send`), over the app's own link. A
/// question or a permission card is never answered here: the person is sent to the app.
@MainActor public enum PhoneAsk {
    public enum Outcome: Equatable, Sendable {
        case answered(String)
        /// No answer in the time there is; it comes in the app.
        case working
        /// It asks the person something.
        case asks
        /// Its turn ended and it wrote nothing.
        case silent
        case notDelivered

        /// What is said, with the bot's name.
        public func words(_ bot: String) -> String {
            switch self {
            case .answered(let text): text
            case .working: phoneText("{0} is on it.", bot)
            case .asks: phoneText("{0} needs you. Open MOSS.", bot)
            case .silent: phoneText("{0} finished without an answer.", bot)
            case .notDelivered: phoneText("{0} didn't get your message. Try it in MOSS.", bot)
            }
        }
    }

    /// The system gives an intent about 30 seconds: the answer has to be in before.
    public nonisolated static let time: Duration = .seconds(22)
    /// Of them, for reaching the environment.
    public nonisolated static let reach: Duration = .seconds(8)
    static let spoken = 600

    /// The person has agreed to where messages go (`WhereMessagesGo`): the app asks as it is first opened with an environment.
    public static var agreed: Bool { WhereMessagesGo.agreed() }

    /// `bot`: none means MOSS, the bot that comes with the app. Says the bot's name with how it went.
    public static func ask(_ bot: DoorItem?, _ words: String, client: (any EngineClient)?, wake: Bool = false, agreed: Bool = true,
                           within time: Duration = PhoneAsk.time, reach: Duration = PhoneAsk.reach) async throws -> (bot: String, outcome: Outcome) {
        let end = ContinuousClock.now + time
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { throw DoorRefusal.noWords }
        guard agreed else { throw DoorRefusal.notAgreed }
        guard let client, var host = await paired(client) else { throw DoorRefusal.notPaired }
        if let bot, bot.host != host.id {
            do { host = try await client.selectHost(id: bot.host) } catch {
                guard await client.hosts().contains(where: { $0.id == bot.host }) else { throw DoorRefusal.hostGone }
                throw DoorRefusal.notOpened(await HostSwitch.words(for: error, to: bot.host, client, app: .moss))
            }
        }
        // The app slept: its link may be gone without having said so.
        if wake { await client.networkChanged() }
        try await reaches(host.name, client, within: reach)
        guard let bots = try? await client.bots() else { throw DoorRefusal.unreachable(host.name) }
        guard let asked = pick(bot?.subject, among: bots) else { throw bot == nil ? DoorRefusal.noBots : DoorRefusal.botGone }

        // Listened to before it is sent, so nothing falls between. Reading its page is what makes the environment tell of it.
        let events = await client.events()
        _ = try? await client.conversation(bot: asked.id, before: nil, limit: 60)
        let box = ConversationModel(source: .bot(asked), client: client)
        box.draft = words
        let ear = AnswerEar(bot: asked, words: words)
        let listening = Task { for await event in events where ear.hears(event) { break } }
        guard await box.send() else { listening.cancel(); throw DoorRefusal.notSent }
        let bell = Task {
            try? await Task.sleep(until: end, clock: .continuous)
            listening.cancel()
        }
        await listening.value
        bell.cancel()
        return (asked.name, ear.outcome)
    }

    private static func paired(_ client: any EngineClient) async -> PairedComputer? {
        if let host = await client.pairedComputer { return host }
        // The other app may have paired since: one pairing serves both.
        await client.joinSharedEnvironments()
        return await client.pairedComputer
    }

    private static func reaches(_ name: String, _ client: any EngineClient, within time: Duration) async throws {
        let end = ContinuousClock.now + time
        while true {
            switch await client.linkReach() {
            case .up: return
            case .notPaired: throw DoorRefusal.forgotten(name)
            case .trying, .cantReach, .cantOpen: if ContinuousClock.now >= end { throw DoorRefusal.unreachable(name) }
            }
            try await Task.sleep(for: .milliseconds(200))
        }
    }

    static func pick(_ id: String?, among bots: [Bot]) -> Bot? {
        if let id { return bots.first { $0.id == id } }
        return bots.first { $0.name.caseInsensitiveCompare("MOSS") == .orderedSame } ?? bots.first
    }

    /// An answer as it is said: its words without Markdown's marks, and only the beginning of a long one.
    static func said(_ text: String) -> String {
        let prose = Markdown.segments(Markdown.cachedBlocks(text)).flatMap { part -> [MarkdownBlock] in if case .prose(let blocks) = part { blocks } else { [] } }
        let plain = Markdown.plainText(prose).trimmingCharacters(in: .whitespacesAndNewlines)
        // Only something drawn: it is looked at, not said.
        guard !plain.isEmpty else { return "The answer is in MOSS." }
        guard plain.count > spoken else { return plain }
        let start = plain.prefix(spoken)
        return (start.lastIndex(where: \.isWhitespace).map { start[..<$0] } ?? start) + "… The rest is in MOSS."
    }
}

/// Listens for the answer to one message. What the bot still says to an earlier message is not it.
@MainActor final class AnswerEar {
    private let bot: Bot
    private let words: String
    private var mine: String?
    /// The bot has the message: what it says from now on is the answer.
    private var taken = false
    private var running = false
    private var said: [String] = []
    private var ended: PhoneAsk.Outcome?

    init(bot: Bot, words: String) { self.bot = bot; self.words = words }

    var outcome: PhoneAsk.Outcome {
        if let ended { return ended }
        return said.isEmpty ? .working : .answered(PhoneAsk.said(said.joined(separator: "\n\n")))
    }

    /// True once there is nothing more to wait for.
    func hears(_ event: EngineEvent) -> Bool {
        switch event {
        case .message(let subject, let m) where subject == bot.mainSession:
            switch m.role {
            case .user where mine == nil && m.device == nil && m.text.hasPrefix(words):
                mine = m.id
                taken = m.delivery != .queued
            case .bot where taken && !m.text.isEmpty: said.append(m.text)
            case .question where taken: ended = .asks
            default: break
            }
        case .delivered(let subject, let id, let mark) where subject == bot.mainSession && id == mine:
            switch mark {
            // (It waits no longer: its turn is the one that runs now, whether its request went out yet or not.)
            case .taken, nil: taken = true
            case .notDelivered, .takenBack: ended = .notDelivered
            case .queued: break
            }
        case .cardRequested(let card) where taken && (card.bot == bot.id || card.session == bot.mainSession): ended = .asks
        case .statusLine(let subject, let line) where subject == bot.mainSession:
            if line != nil { running = true; break }
            defer { running = false }
            guard taken, running || !said.isEmpty else { break }
            if said.isEmpty { ended = .silent }
            return true
        default: break
        }
        return ended != nil
    }
}
