import Foundation
import UIKit

// Debug only: a Release build carries no fake and no sample data (see Roots.swift `Fake`).
#if DEBUG
/// Sample data shaped like the engine's payloads (`packages/protocol/generated/moss/fixtures`). Not real people, bots or paths.
public enum SampleData {
    /// A fixed "now" (2026-11-24 10:00 UTC) so pictures and tests never depend on the clock.
    public static let now: Int64 = 1_795_600_800_000
    static func ago(_ seconds: Int64) -> Int64 { now - seconds * 1000 }

    public static let computerName = "Studio"
    public static let phoneName = "Phone"

    /// Alpha's look; a test can ask for another (`-alphaLook color[,material[,shape]]`).
    static let alphaFace: BotFaceSpec = {
        let args = ProcessInfo.processInfo.arguments
        let own = args.firstIndex(of: "-alphaLook").flatMap { $0 + 1 < args.count ? args[$0 + 1].split(separator: ",").map(String.init) : nil } ?? []
        return BotFaceSpec(shape: own.count > 2 ? own[2] : "drop", color: own.first ?? "coral", eyes: "round", temper: "steady", seed: 777, material: own.count > 1 ? own[1] : nil)
    }()
    public static let bots: [Bot] = [
        Bot(id: "alpha", name: "Alpha", model: "fireworks/kimi-k3", effort: "medium", face: alphaFace, state: .idle, computer: computerName, mainSession: "s_alpha"),
        Bot(id: "luna", name: "Luna", model: "anthropic/claude-sonnet", face: nil, state: .thinking, computer: computerName, mainSession: "s_luna"),
        Bot(id: "juniper", name: "Juniper", model: "openai/gpt-5", face: nil, state: .idle, computer: computerName, mainSession: "s_juniper"),
        Bot(id: "pip", name: "Pip", face: BotFaceSpec(shape: "drop", color: "sky"), state: .idle, computer: computerName, mainSession: "s_pip"),
        Bot(id: "marlow", name: "Marlow", face: nil, state: .asleep, mainSession: "s_marlow"),
        Bot(id: "sorrel", name: "Sorrel", face: nil, state: .paused, computer: computerName, mainSession: "s_sorrel"),
        Bot(id: "tansy", name: "Tansy", face: nil, state: .idle, computer: computerName, mainSession: "s_tansy"),
        Bot(id: "ember", name: "Ember", face: nil, state: .idle, computer: computerName, mainSession: "s_ember"),
        Bot(id: "wren", name: "Wren", face: nil, state: .idle, computer: computerName, mainSession: "s_wren"),
        Bot(id: "fig", name: "Fig", face: nil, state: .idle, computer: computerName, mainSession: "s_fig"),
        Bot(id: "briar", name: "Briar", face: nil, state: .idle, computer: computerName, mainSession: "s_briar"),
    ]

    public static let summaries: [BotSummary] = [
        BotSummary(id: "alpha", last: .init(text: "The deploy finished. Nothing needed a retry.", from: .bot, at: ago(240)), unread: true),
        BotSummary(id: "luna", last: .init(text: "Looking through this week's receipts", from: .note, at: ago(30)), unread: false),
        BotSummary(id: "juniper", last: .init(text: "Thanks, that is the one I wanted.", from: .user, at: ago(3 * 3600)), unread: false),
        BotSummary(id: "pip", last: .init(text: "Your 3 pm is moved to Thursday.", from: .bot, at: ago(26 * 3600)), unread: true),
        BotSummary(id: "marlow", last: .init(text: "I will pick this up when Studio is on.", from: .bot, at: ago(3 * 86400)), unread: false),
        BotSummary(id: "sorrel", last: nil, unread: false),
        BotSummary(id: "tansy", last: .init(text: "Booked the table for four.", from: .bot, at: ago(5 * 86400)), unread: false),
        BotSummary(id: "ember", last: .init(text: "Outreach drafts queued for approval.", from: .bot, at: ago(2 * 3600)), unread: true),
        BotSummary(id: "wren", last: .init(text: "The weekly numbers are in the sheet.", from: .bot, at: ago(4 * 86400)), unread: false),
        BotSummary(id: "fig", last: .init(text: "I moved the invoices to the shared folder.", from: .bot, at: ago(6 * 86400)), unread: false),
        BotSummary(id: "briar", last: .init(text: "Nothing new in the inbox since Friday.", from: .bot, at: ago(9 * 86400)), unread: false),
    ]

    /// The bots the person pinned: the phone keeps this itself (the engine has no such field).
    public static let pinned: [String] = ["luna", "juniper", "tansy"]

    public static func conversation(for bot: String) -> [ChatMessage] {
        switch bot {
        case "wren":
            return [ChatMessage(id: "wren-1", role: .bot, text: """
                **Two updates** before the team meeting.

                - The release checks passed.
                - Three new issues need review.

                Read the [weekly report](https://example.com/report).
                """, at: ago(240))]
        case "alpha":
            return [
                ChatMessage(id: "m1", role: .user, text: "Can you ship the docs fix tonight?", at: ago(3900), device: nil),
                ChatMessage(id: "m2", role: .bot, text: "Yes. I will run the checks first and tell you when it is out.", at: ago(3880)),
                ChatMessage(id: "m4", role: .bot, text: "The deploy finished. Nothing needed a retry.", at: ago(240)),
                ChatMessage(id: "m5", role: .user, text: "Great. Anything waiting on me?", at: ago(200), device: "Laptop"),
                ChatMessage(id: "m6", role: .bot, text: "One approval is waiting: I would like to clear the old build folder.", at: ago(150)),
                ChatMessage(id: "m7", role: .bot, text: "The release notes are written up at https://example.com/notes", at: ago(140)),
                ChatMessage(id: "m8", role: .bot, text: "", at: ago(130), file: ChatFile(name: "Release notes.pdf", detail: "12 pages · 1.2 MB")),
                ChatMessage(id: "m8b", role: .bot, text: "I put Claude Code on the settings page.\n\n```moss-bot\n{\"type\":\"session\",\"id\":\"c2\",\"title\":\"Settings page\"}\n```", at: ago(128)),
                // What the bot alone is told: an agent's message while it works, then each way it ends. Not in the chat.
                AgentReport.message(id: "m9", backend: nil, text: "Tests pass; opening the PR next.", at: ago(125), agent: "s_agent_1")!,
                AgentReport.finished(id: "m10", backend: "codex", end: .finished, text: "Fixed the login bug; PR #12.\n\n- 3 files changed\n- the tests pass", at: ago(120), agent: "s_agent_1"),
                AgentReport.finished(id: "m11", backend: "claude-code", end: .finished, text: "", at: ago(115)),
                AgentReport.finished(id: "m12", backend: "opencode", end: AgentEnd(reason: "stopped"), text: "", at: ago(110)),
                AgentReport.finished(id: "m13", backend: "gemini", end: AgentEnd(reason: "sign-in"), text: "", at: ago(105)),
                AgentReport.finished(id: "m14", backend: "codex", end: AgentEnd(reason: "crashed"), text: "It ran out of memory while building.", at: ago(100)),
                AgentReport.finished(id: "m15", backend: "claude-code", end: AgentEnd(reason: "a-new-end"), text: "", at: ago(95)),
            ]
        case "ember":
            // Replies to older messages, a reaction of the bot's, a corrected message and one taken back.
            var all = [
                ChatMessage(id: "ember-1", role: .user, text: "Can you book us the train to the coast on Friday?", at: ago(5400)),
                ChatMessage(id: "ember-2", role: .bot, text: "Booked: the 9:40, coach 4, seats 31 and 32.", at: ago(5300)),
                ChatMessage(id: "ember-3", role: .bot, text: "Your dentist can also see you on Tuesday at 11.", at: ago(5200)),
                ChatMessage(id: "ember-4", role: .user, text: "Is one of the two by the window?", at: ago(5100)),
                ChatMessage(id: "ember-5", role: .bot, text: "Both are now: I changed them to seats 35 and 36.", at: ago(5000)),
                ChatMessage(id: "ember-6", role: .user, text: "Tuesday works, thanks!", at: ago(4900)),
                ChatMessage(id: "ember-7", role: .bot, text: "", at: ago(4800)),
                ChatMessage(id: "ember-8", role: .bot, text: "It's in your calendar.", at: ago(4700)),
                ChatMessage(id: "ember-9", role: .bot, text: "The 9:40 leaves from platform 3, not 5.", at: ago(4600)),
            ]
            for (i, to, first) in [(3, 1, 1), (4, 3, 1), (5, 2, 2), (8, 4, 1)] { all[i].answers(ReplyLink(id: all[to].id, thread: all[first].id, said: .init(mine: all[to].role == .user, text: all[to].text))) }
            all[5].reaction = "👍"; all[4].edited = true; all[6].takenBack = true
            return all
        case "luna":
            return [
                ChatMessage(id: "luna-1", role: .bot, text: """
                    ## This week's receipts

                    I sorted **14** receipts and found *two* that need you:

                    - The hotel invoice has no date
                    - A [parking receipt](https://example.com/parking) is unreadable

                    1. Send me a new photo
                    2. Or tell me the date

                    > Totals are in `receipts.csv`.

                    ```
                    total,date,place
                    182.40,2026-12-02,Hotel Marlow
                    ```
                    """, at: ago(90)),
            ]
        default:
            let name = bots.first { $0.id == bot }?.name ?? "Bot"
            return [
                ChatMessage(id: "\(bot)-1", role: .bot, text: "Hello, I am \(name). What would you like to do?", at: ago(86400)),
            ]
        }
    }

    // Sessions, shaped as `session.list` serves them; root is `home/<Computer>/<project>`.
    /// The approval level each sample session stores (`session.list`'s `level`).
    static let levels: [String: String] = ["c1": "accept-edits", "c2": "ask-risky", "c3": "ask", "c4": "read-only"]
    public static var sessions: [SessionRow] { baseSessions.map { var r = $0; r.level = levels[r.id]; return r } }
    /// The sessions with two of them put under another: "c3" under "c2", and "c4" under "c3".
    static var nested: [SessionRow] {
        sessions.map { row in
            var r = row
            r.needsYou = nil
            if let over = ["c3": "c2", "c4": "c3"][r.id] { r.placed = true; r.under = over }
            return r
        }
    }
    static let baseSessions: [SessionRow] = [
        SessionRow(id: "c1", computer: computerName, title: "Fix the flaky pairing test", status: .prompting, startedAt: ago(1800), updatedAt: ago(20),
                   backend: "claude-code", model: "claude-opus", root: "home/Studio/moss", branch: "lane/pairing", changes: 4),
        SessionRow(id: "c2", computer: computerName, title: "Move the settings page to the new form", status: .idle, startedAt: ago(9000), updatedAt: ago(600),
                   backend: "moss-code", model: "kimi-k3", root: "home/Studio/moss", branch: "settings-form", changes: 12, needsYou: NeedsYou(cards: 1, questions: 0)),
        SessionRow(id: "c3", computer: computerName, title: "Read the failing CI log", status: .idle, startedAt: ago(20000), updatedAt: ago(4000),
                   backend: "codex", model: "gpt-5-codex", root: "home/Studio/moss", waiting: SessionWaiting(tasks: 1, children: 0)),
        SessionRow(id: "c4", computer: computerName, title: "Which colour for the new tag?", status: .idle, startedAt: ago(30000), updatedAt: ago(7200),
                   backend: "claude-code", model: "claude-sonnet", root: "home/Studio/website", needsYou: NeedsYou(cards: 0, questions: 1)),
        SessionRow(id: "c5", computer: computerName, title: "Rebuild the landing page header", status: .idle, startedAt: ago(90000), updatedAt: ago(30000),
                   backend: "gemini", model: "gemini-pro", root: "home/Studio/website", branch: "header", changes: 0),
        SessionRow(id: "c6", computer: computerName, title: "Trim the install script", status: .stopped, startedAt: ago(200000), updatedAt: ago(100000),
                   backend: "opencode", model: "kimi-k3", root: "home/Studio/tools"),
        SessionRow(id: "c7", computer: computerName, title: "Notes from the review", status: .failed, startedAt: ago(300000), updatedAt: ago(250000),
                   backend: "cursor", model: "auto", root: "home/Studio/tools"),
    ]

    /// Questions waiting in a conversation, by session id.
    /// The switch scenario's two questions: four options, then two (a choice of the 4th must never survive the switch).
    public static let fourOptionQuestion = AskQuestion(callId: "ask_four", header: "Release", text: "Which day should the release go out?",
                                                       options: [.init(label: "Monday"), .init(label: "Tuesday"), .init(label: "Wednesday"), .init(label: "Thursday")])
    public static let switchedQuestion = AskQuestion(callId: "ask_two", header: "Notes", text: "Should the notes be public?",
                                                     options: [.init(label: "Yes"), .init(label: "No")])
    public static let questions: [String: AskQuestion] = [
        // A tall question with a long preview: the options and Submit stay on screen (the reviewer's rule for computer text).
        "c5": AskQuestion(callId: "ask_3", header: "Header", text: (1...10).map { "Line \($0) of a question that runs on and on, as an environment may send it." }.joined(separator: "\n"),
                          options: [.init(label: "Keep the old header", detail: "Nothing changes", preview: (1...40).map { "- old line \($0)\n+ new line \($0)" }.joined(separator: "\n")),
                                    .init(label: "Use the new header")]),
        "c4": AskQuestion(callId: "ask_1", header: "Tag colour", text: "Which colour should the new tag have?",
                          options: [.init(label: "Green", detail: "Matches the success states"), .init(label: "Amber", detail: "Stands out on the white page"), .init(label: "Grey", detail: "Quiet, like the other tags")], canSkip: true),
        "s_luna": AskQuestion(callId: "ask_2", header: "Receipts", text: "Which folder should I keep this week's receipts in?",
                              options: [.init(label: "Receipts 2026"), .init(label: "Taxes"), .init(label: "A new folder")]),
        "side1": AskQuestion(callId: "ask_side", header: "Runs", text: "Which runs do you mean?", options: [.init(label: "The fifty that go on now"), .init(label: "The ones on the runner")]),
        // A call of two questions, answered together: Submit waits until both have an answer.
        "s_juniper": SampleData.twoQuestions,
    ]
    public static let twoQuestions = AskQuestion(callId: "ask_pair", questions: [
        .init(header: "Trip", text: "Which day should I book the train for?", options: [.init(label: "Friday"), .init(label: "Saturday")]),
        .init(header: "Seat", text: "Which seats do you want?", options: [.init(label: "Window"), .init(label: "Aisle"), .init(label: "Table")], multiSelect: true),
    ])

    // MARK: Replies with interface (`-scenario visualReply`)

    /// The desktop gallery's programs (plugins/moss/plugins/conversation/gallery/fixtures.ts), word for word.
    static let visualTrip = """
        root = Card([header, table, chart, choose])
        header = CardHeader("Three weekends in May", "Forecast and prices for two")
        table = Table(["Weekend", "Sun", "Rain", "Price"], [["May 3", "6 h", "10%", 420], ["May 10", "4 h", "35%", 380], ["May 17", "7 h", "5%", 455]])
        chart = BarChart(["May 3", "May 10", "May 17"], [Series("Sun (h)", [6, 4, 7]), Series("Rain (%)", [10, 35, 5])], "Sun and rain")
        choose = Buttons([Button("Book May 3"), Button("Book May 17"), Button("Show more dates")])
        """
    static let visualForm = """
        root = Card([title, form])
        title = CardHeader("Your booking")
        form = Form("booking", [name, guests, room, extras, nights], Buttons([Button("Book", null, "primary")]))
        name = FormControl("Name", Input("name", "Your name"))
        guests = FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two"), Option("3", "Three")], "How many?"))
        room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))
        extras = FormControl("Extras", CheckBoxGroup("extras", [Option("bfast", "Breakfast"), Option("park", "Parking")]))
        nights = FormControl("Nights", Slider("nights", 1, 7, 1))
        """
    static let visualTip = """
        $bill = 84
        $tip = 15
        root = Card([bill, tip, total, trend])
        bill = FormControl("Bill", Input("bill", "0", "number", $bill))
        tip = FormControl("Tip %", Slider("tip", 0, 30, 1, $tip))
        total = Stat("Each of two pays", @Round($bill * (1 + $tip / 100) / 2, 2))
        trend = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Lunch", [12, 14, 11, 16, 15]), Series("Dinner", [28, 31, 25, 36, 40])], "This week")
        """
    static let visualFallback = """
        root = Card([map])
        map = CoastMap("Brittany", 12)
        """
    /// The phone's own reply: a list, buttons (one opens a link) and a short form.
    static let visualChoice = """
        root = Card([header, days, choose, form])
        header = CardHeader("Three weekends in May", "Forecast and prices for two")
        days = List([ListItem("May 3", "6 h sun, 10% rain"), ListItem("May 10", "4 h sun, 35% rain"), ListItem("May 17", "7 h sun, 5% rain")])
        choose = Buttons([Button("Book May 3"), Button("Book May 17"), Button("Docs", @OpenUrl("https://example.com/coast"))])
        form = Form("booking", [name, guests, room], Buttons([Button("Book", null, "primary")]))
        name = FormControl("Name", Input("name", "Your name"))
        guests = FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two")], "How many?"))
        room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))
        """

    static func fenced(_ program: String) -> String { "```openui-lang\n\(program)\n```" }

    // MARK: Replies whose cards wear colour (`-scenario cardColours`)

    /// A chart of three people's week, drawn in the bot's colours.
    static let colourLines = """
        root = Card([header, chart])
        header = CardHeader("Steps this week", "Three people, one week")
        chart = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Ana", [4200, 6100, 5300, 7000, 6400]), Series("Ben", [3100, 3600, 4800, 4400, 5200]), Series("Caro", [2500, 2900, 3300, 3000, 3900])], "Steps")
        """
    /// The same chart in colours an agent picked, with a figure and two buttons that name theirs.
    static let colourPicked = """
        root = Card([header, chart, best, choose])
        header = CardHeader("Steps this week", "Colours picked by the agent")
        chart = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Ana", [4200, 6100, 5300, 7000, 6400], "ember"), Series("Ben", [3100, 3600, 4800, 4400, 5200], "violet"), Series("Caro", [2500, 2900, 3300, 3000, 3900], "lagoon")], "Steps")
        best = Stat("Best day", 7000, "ember")
        choose = Buttons([Button("Show Ben", null, "primary", "violet"), Button("Show Caro", null, "secondary", "lagoon")])
        """
    /// A text card with bold, italic, code and links.
    static let colourText = """
        root = Card([header, notes, heads, rows])
        header = CardHeader("Release notes", "Version 2.4")
        notes = TextContent("Fixed **three crashes**, made *search* faster and renamed the `--fast` flag. Read the [changelog](https://example.com/changelog) for the rest.")
        heads = Callout("Heads up", "Run `moss update` once, then restart.", "warning")
        rows = List([ListItem("**Search** is faster", "now under *50 ms* on a cold start"), ListItem("A [new theme](https://example.com/theme)", "set in `Settings`")])
        """

    /// A conversation of the card-colours pictures: the trip card, and one more reply (`extra`) with its own id.
    public static func cardColoursConversation(role: MessageRole, extra: (id: String, said: String, program: String)? = nil) -> [ChatMessage] {
        var out = [
            ChatMessage(id: "t1", role: .user, text: "Which weekend in May is best for the coast?", at: ago(900)),
            ChatMessage(id: "t2", role: role, text: "Here are the three May weekends side by side:\n\n\(fenced(visualTrip))", at: ago(880)),
        ]
        if let extra { out.append(ChatMessage(id: extra.id, role: role, text: "\(extra.said)\n\n\(fenced(extra.program))", at: ago(400))) }
        return out
    }

    /// A conversation whose replies draw interface: the desktop's gallery replies (a table and a bar chart, a form, a
    /// calculator with a line chart, a block that can't be drawn), and last the phone's own choice. `role` is the
    /// replies' (a bot's or a coding agent's).
    /// Engine notices as the desktop would list them: one from a plugin, one said 3 times, one with "and 2 more", newest first.
    public static let notices: [EngineNotice] = [
        EngineNotice(id: "n3", text: "This reply couldn't be spoken. The voice service needs a working key or sign-in. Check Voice in Settings.", first: ago(600), at: ago(120)),
        EngineNotice(id: "n2", text: "Two relays are on, so MOSS keeps no mail for your environments that are off. Turn one off.", first: ago(7200), at: ago(1800), count: 3),
        EngineNotice(id: "n1", text: "Your theme and text size were changed on two of your environments at about the same time; the ones from the environment shown are kept.", names: "\"Laptop\"", more: 2, first: ago(86400), at: ago(5400), seen: true),
    ]
    /// The plain one of them as an engine sends it, with its key.
    static var keyedNotice: EngineNotice {
        var n = notices[notices.count - 1]
        n.told = Told(key: "said.yourWereChangedOnTwoOf", names: ["a": "theme and text size"])
        return n
    }

    /// What a bot or a coding session said before it went to the computer.
    static func usesComputer(role: MessageRole) -> [ChatMessage] {
        let bot = role == .bot
        return [ChatMessage(id: "u1", role: .user, text: bot ? "Book me the 9:40 to the coast on Friday, two seats together, and put it in my notes." : "Open the booking page and check that two seats can be picked.", at: ago(60)),
                ChatMessage(id: "u2", role: role, text: bot ? "On it. I'll use the browser for the seats." : "I'll open it in the browser and go through it like a visitor would.", at: ago(40))]
    }

    /// A conversation with a message waiting for the next turn, one dropped with the engine's reason, and one the person's Stop dropped.
    public static func deliveryConversation(role: MessageRole) -> [ChatMessage] {
        [
            ChatMessage(id: "d1", role: .user, text: "Can you ship the docs fix tonight?", at: ago(900)),
            ChatMessage(id: "d2", role: role, text: "Yes. I will run the checks first and tell you when it is out.", at: ago(880)),
            ChatMessage(id: "d3", role: .user, text: "Also bump the version after that.", at: ago(300), delivery: .queued),
            ChatMessage(id: "d4", role: .user, text: "And post the notes in the team channel.", at: ago(240), delivery: .notDelivered(why: "its turn failed")),
            ChatMessage(id: "d5", role: .user, text: "Then archive the old branch.", at: ago(120), delivery: .notDelivered(why: DeliveryWords.stoppedBeforeRunWhy)),
            ChatMessage.interrupted(id: "d6", at: ago(100)),
            ChatMessage(id: "d7", role: .note, text: DeliveryWords.agentNotStarted(backend: "Codex", reason: "The tool was refused: the person declined it."), at: ago(60)),
        ]
    }

    /// Each target starts at the top of the reading area. The following lines carry
    /// the chart or outgoing bubble across the composer on the picture runner.
    static func bottomEdgeConversation(role: MessageRole) -> [ChatMessage] {
        func entries(_ count: Int) -> String {
            (1...count).map { "Day \($0)  ·  Lunch and dinner" }.joined(separator: "\n")
        }
        let notes = String(repeating: "We took the coastal path to the harbour and stopped for lunch by the water. ", count: 28)
        return [
            ChatMessage(id: "intro", role: .user, text: "Can you check my notes?", at: ago(700)),
            ChatMessage(id: "edge-long", role: role, text: notes, at: ago(600)),
            ChatMessage(id: "edge-card", role: .user, text: entries(13), at: ago(500)),
            ChatMessage(id: "bill", role: role, text: fenced(visualTip), at: ago(400)),
            ChatMessage(id: "edge-user", role: .user, text: entries(19), at: ago(300)),
            ChatMessage(id: "outgoing", role: .user, text: "Please include these stops as well.\n" + entries(16), at: ago(200)),
            ChatMessage(id: "tail", role: role, text: notes, at: ago(100))
        ]
    }

    public static func visualConversation(role: MessageRole) -> [ChatMessage] {
        [
            ChatMessage(id: "v1", role: .user, text: "Which weekend in May is best for the coast? Then help me book it.", at: ago(900)),
            ChatMessage(id: "v2", role: role, text: ["Here are the three May weekends side by side:", "", fenced(visualTrip), "",
                                                     "May 17 has the most sun and the least rain. When you've picked, fill this in:", "",
                                                     fenced(visualForm)].joined(separator: "\n"), at: ago(880)),
            ChatMessage(id: "v3", role: .user, text: "And split the dinner bill?", at: ago(700)),
            ChatMessage(id: "v4", role: role, text: ["Move the tip and it adds up as you go:", "", fenced(visualTip)].joined(separator: "\n"), at: ago(690)),
            ChatMessage(id: "v5", role: .user, text: "Show me a map of the coast.", at: ago(500)),
            ChatMessage(id: "v6", role: role, text: ["I can't draw a map here, so here is the program as written:", "", fenced(visualFallback), "",
                                                     "The towns, north to south: Saint-Malo, Dinard, Erquy."].joined(separator: "\n"), at: ago(490)),
            ChatMessage(id: "v7", role: .user, text: "Which one should I book?", at: ago(120)),
            ChatMessage(id: "v8", role: role, text: ["Pick a weekend, or fill in the booking:", "", fenced(visualChoice)].joined(separator: "\n"), at: ago(110)),
        ]
    }

    // MARK: Warnings (`-scenario warnings`)

    /// Every warning there is, in the engine's words.
    public static func warningConversation() -> [ChatMessage] {
        [
            ChatMessage(id: "w1", role: .bot, text: "The 9:40 leaves from platform 3.", at: ago(900)),
            ChatMessage(id: "w2", role: .user, text: "Is it still on time?", at: ago(600)),
            .warning(.modelEnded, id: "w3", text: "Claude Opus 5 has ended. Claude Opus 5.6 answers from now on.", at: ago(590)),
            .warning(.localModel, id: "w4", text: "No internet: answered by Gemma on this environment. Your own model is back when the connection is.", at: ago(580)),
            .warning(.plan, id: "w5", text: "95 % of your Claude plan is used, so the routines your bots made by themselves wait until it is new (Fri, 1 Jan 2027, 18:00). Everything else goes on.", at: ago(400)),
            .warning(.allowance, id: "w6", text: "MOSS Cloud is used up for today. This waits until tomorrow at 01:00, or goes on now with another model: the local model, an API key or a sign-in, in Settings.", at: ago(200)),
            .warning(.internet, id: "w7", text: "No internet. This is sent when the connection is back.", at: ago(100)),
        ]
    }

    /// The same behind the bell, one of each for all the bots.
    public static let warningNotices: [EngineNotice] = [
        .warning(.internet, id: "nw1", title: "No internet", said: "What you write is sent when the connection is back.", at: ago(100)),
        .warning(.allowance, id: "nw2", title: "MOSS Cloud is used up for today", said: "Your messages wait until tomorrow at 01:00, or go on now with another model: the local model, an API key or a sign-in, in Settings.", at: ago(200)),
        .warning(.plan, id: "nw3", title: "95 % of your Claude plan is used", said: "The routines your bots made by themselves wait until it is new (Fri, 1 Jan 2027, 18:00). Everything else goes on.", at: ago(400)),
        .warning(.localModel, id: "nw4", title: "The local model answers", said: "No internet: Gemma answers on this environment. Your own model is back when the connection is.", at: ago(580)),
        .warning(.modelEnded, id: "nw5", title: "Claude Opus 5 has ended", said: "Claude Opus 5.6 answers from now on.", at: ago(590)),
    ]

    // MARK: Commands that waited for the person (`-scenario approvals`)

    /// Four "Command approval" notes as the engine's log has them (the structured `approval`; the label and words are the
    /// ones written for the bot, which the phone doesn't show): allowed, finished with exit 0, finished with exit 2, declined.
    public static func approvalConversation() -> [ChatMessage] {
        func note(_ id: String, _ at: Int64, _ approval: CommandApproval) -> ChatMessage {
            ChatMessage(id: id, role: .note, text: "Command approval: Approved: run it now; this approval is for exactly this command.", at: at, approval: approval)
        }
        return [
            ChatMessage(id: "a1", role: .user, text: "Install ffmpeg, then build the site and push it.", at: ago(900)),
            ChatMessage(id: "a2", role: .bot, text: "I need your OK to install ffmpeg first.", at: ago(890)),
            note("a3", ago(850), CommandApproval(outcome: .allowed, command: "brew install ffmpeg")),
            note("a4", ago(700), CommandApproval(outcome: .finished, exitCode: 0, command: "brew install ffmpeg")),
            ChatMessage(id: "a5", role: .bot, text: "ffmpeg is in. Building the site now.", at: ago(690)),
            note("a6", ago(500), CommandApproval(outcome: .finished, exitCode: 2,
                command: "npm run build -- --config ./site/config.production.json --out ./dist --clean --minify --sourcemap --report ./reports/build-report.html")),
            ChatMessage(id: "a7", role: .bot, text: "The build failed. I would like to push what is there anyway.", at: ago(480)),
            note("a8", ago(300), CommandApproval(outcome: .declined, command: "git push --force origin main")),
            ChatMessage(id: "a9", role: .bot, text: "Understood, I will leave it unpushed.", at: ago(290)),
        ]
    }

    /// A coding session's reasoning rows (`-scenario thinking`): one titled by the provider's action and done, one done with
    /// no title, one the provider kept hidden, and one still running with a title longer than its row.
    public static func thinkingConversation() -> [ChatMessage] {
        func row(_ id: String, _ at: Int64, _ block: ThinkingBlock) -> ChatMessage {
            ChatMessage(id: ThinkingBlock.messageID(session: "c1", block: id), role: .thinking, text: "", at: at, thinking: block)
        }
        return [
            ChatMessage(id: "t1", role: .user, text: "The pairing test fails about one run in five. Find out why.", at: ago(1790)),
            row("th1", ago(1700), ThinkingBlock(blockId: "th1", live: false, title: "Reading the pairing test and its fixtures",
                                                text: "The test sends the pairing words and then waits 200 ms before it checks them.\n\nOn a busy runner the words can arrive later than that, which would explain one failure in five.",
                                                durationMs: 6_200)),
            ChatMessage(id: "t2", role: .agent, text: "The test waits a fixed 200 ms for the words to arrive. On a busy runner they come later. I will wait for the event instead.", at: ago(1500)),
            row("th2", ago(1000), ThinkingBlock(blockId: "th2", live: false, hidden: true, durationMs: 3_000)),
            ChatMessage(id: "t3", role: .note, text: "Edited pairing.test.ts", at: ago(900)),
            row("th3", ago(300), ThinkingBlock(blockId: "th3", live: false, text: "Fifty runs should be enough to see a one-in-five failure if it is still there.", durationMs: 41_000)),
            ChatMessage(id: "t4", role: .agent, text: "Fixed in the test; running it fifty times now.", at: ago(120)),
            row("th4", ago(60), ThinkingBlock(blockId: "th4", live: true, title: "Checking that all fifty runs pass before the timeout and the retry budget run out")),
        ]
    }

    /// A coding session that wrote to other agents (`-sentMessages`): one with a summary, one with none, and one that didn't arrive.
    static let sentMessages: [ChatMessage] = {
        func row(_ n: Int, _ step: WorkStep) -> ChatMessage { var m = ChatMessage(id: "c3#\(n)", role: .note, text: "", at: ago(Int64(40 - n))); m.step = step; return m }
        func said(_ n: Int, _ role: MessageRole, _ text: String) -> ChatMessage { ChatMessage(id: "c3#\(n)", role: role, text: text, at: ago(Int64(40 - n))) }
        return [
            said(1, .user, "Ask the others how far they are."),
            row(2, WorkStep(call: "one", name: "mcp__moss__SendMessage", sends: true, summary: "Ask how many crates of spring pears are still in the shed")),
            row(3, WorkStep(call: "one", name: nil, failed: false)),
            said(4, .agent, "The shed is asked."),
            row(5, WorkStep(call: "two", name: "SendMessage", sends: true)),
            row(6, WorkStep(call: "two", name: nil, failed: false)),
            said(7, .agent, "And the harvest team."),
            row(8, WorkStep(call: "three", name: "SendMessage", sends: true, summary: "Ask for the labels")),
            row(9, WorkStep(call: "three", name: nil, failed: true)),
        ]
    }()
    /// A coding session's quiet lines (`-scenario quietLines`), as a session's log tells them.
    static let quietLines: [ChatMessage] = [
        ChatMessage(id: "c1#1", role: .user, text: "Check the orchard packing lists", at: ago(900)),
        .quiet(.began, id: "c1#2", at: ago(899)),
        ChatMessage(id: "c1#3", role: .agent, text: "The three checks have started.", at: ago(880)),
        .quiet(.compacted(tokens: 317_842), id: "c1#4", at: ago(400)),
        ChatMessage(id: "c1#5", role: .user, text: "Read the harvest notes", at: ago(16)),
        .quiet(.began, id: "c1#6", at: ago(15)),
        .quiet(.connection, id: "c1#7", at: ago(12)),
        .quiet(.ended(FinishedTask(title: "Check the labels on the spring pear harvest", end: .failed), task: "labels"), id: "c1#8", at: ago(10)),
        .quiet(.ended(FinishedTask(title: "Count the empty crates", end: .completed), task: "crates"), id: "c1#9", at: ago(9)),
        .quiet(.ended(FinishedTask(title: "Weigh the pear baskets", end: .completed), task: "baskets"), id: "c1#10", at: ago(8)),
        { var note = ChatMessage(id: "c1#11", role: .note, text: "Two labels were missing from crate 4.", at: ago(7)); note.reportOf = "labels"; return note }(),
    ]

    static let codeReview = [
        ChatMessage(id: "review-request", role: .user, text: "What should I check on the phone?", at: ago(640)),
        ChatMessage(id: "review-response", role: .agent, text: """
        Start with the **folder picker**. Open a folder you used yesterday, then return to the session list.

        1. **Check the title.** A long name should fade before the buttons.
        2. **Change environments.** Only projects in the chosen environment should appear.
        3. **Open a session.** Check the folder name under the title.

        **Before sending**

        - Open the keyboard and type a few lines.
        - Switch tabs and come back to the same draft.
        - Close the keyboard to see the last answer.

        **Your draft should still be there.** You can repeat these checks with larger text.

        [Review notes](https://example.com/review)
        """, at: ago(120))
    ]

    /// Commands, paths and links inside sentences (Android's `codeWords`).
    static let codeWords = [
        ChatMessage(id: "cw1", role: .user, text: "Did the tests pass?", at: ago(600)),
        ChatMessage(id: "cw2", role: .agent, text: """
        I ran `bun test` in `packages/core` and all of it passed.

        The [review notes](https://example.com/review) say why, and `docs/pairing.md` has the steps.

        - Run `pnpm install` once.
        - Then open [the guide](https://example.com/guide) before you change `settings.json`.
        """, at: ago(560)),
    ]

    public static func sessionMessages(for id: String) -> [ChatMessage] {
        switch id {
        case "c1":
            return [
                ChatMessage(id: "c1-1", role: .user, text: "The pairing test fails about one run in five. Find out why.", at: ago(1790)),
                ChatMessage(id: "c1-2", role: .agent, text: "The test waits a fixed 200 ms for the words to arrive. On a busy runner they come later. I will wait for the event instead.", at: ago(1500)),
                ChatMessage(id: "c1-3", role: .note, text: "Edited pairing.test.ts", at: ago(900)),
                ChatMessage(id: "c1-4", role: .agent, text: "Fixed in the test; running it fifty times now.", at: ago(120)),
            ]
        case "c2":
            return [
                ChatMessage(id: "c2-a", role: .user, text: "Which settings pages still use the old form?", at: ago(20000)),
                ChatMessage(id: "c2-b", role: .agent, text: "Four of them: profile, billing, notifications and the API keys page.", at: ago(19500)),
                ChatMessage(id: "c2-c", role: .user, text: "Move them one by one and run the tests after each.", at: ago(19000)),
                ChatMessage(id: "c2-d", role: .agent, text: "Starting with profile. I will keep the old component until all four are done.", at: ago(18500)),
                ChatMessage(id: "c2-1", role: .user, text: "Move the settings page to the new form component.", at: ago(8900)),
                ChatMessage(id: "c2-2", role: .agent, text: "Done in 12 files. I want to delete the old form folder, which needs your approval.", at: ago(700)),
            ]
        default:
            return [ChatMessage(id: "\(id)-1", role: .agent, text: "Ready when you are.", at: ago(5000))]
        }
    }

    /// The provider-consent card (core/src/bots/provider-consent.ts): the provider whose stored key is used is in `host` only.
    /// A plugin OK with three checkboxes, one of them unticked by the engine: Allow covers the ticked ones.
    public static let pluginOKCard = Card(id: "card_plug0001", kind: "change", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(40), expiresAt: now + 560_000, hash: String(repeating: "d", count: 64),
             fields: ["title": .text("Turn on the Office plugin?"), "what": .text("Alpha asks for the Office plugin and what comes with it.")],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")],
             children: [Card.Child(id: "office", label: "Office", checked: true),
                        Card.Child(id: "office-sheets", label: "Office: spreadsheets", checked: true),
                        Card.Child(id: "office-mail", label: "Office: sends mail", checked: false)])
    /// A plugin OK with twelve checkboxes: cut at eight, opened and read to its end before Allow.
    public static let manyChildrenCard = Card(id: "card_plug0002", kind: "change", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(30), expiresAt: now + 570_000, hash: String(repeating: "e", count: 64),
             fields: ["title": .text("Turn on the Studio pack?")],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")],
             children: (1...12).map { Card.Child(id: "studio-\($0)", label: $0 == 12 ? "Studio: reads your mail" : "Studio part \($0)", checked: true) })

    public static let providerConsentCard = Card(id: "card_prov0001", kind: "change", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(60), expiresAt: now + 540_000, hash: String(repeating: "c", count: 64),
             fields: [
                "title": .text("Use your stored key for Alpha?"),
                "what": .text("This bot's plugin, not you, chose a model whose provider uses your stored key. A yes lets this bot use that provider with your key, and no other bot or provider."),
                "reason": .text("You can choose the model yourself in the bot's settings instead: then nothing asks."),
                "source": .code("alpha", language: nil),
                "host": .code("fireworks", language: nil),
                "command": .code("fireworks/kimi-k3", language: nil),
             ],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")])

    /// The card with no internet, as the engine makes it (core/src/local-model/card.ts): its title, one sentence, Wait and Allow.
    public static let looseCard = Card(id: "card_loose0001", kind: "plugin-ok", computer: computerName, origin: "user",
             issuedAt: ago(20), expiresAt: Int64.max, hash: String(repeating: "e", count: 64),
             fields: ["title": .text("Allow the plugin Harbour?"), "source": .code("~/plugins/harbour", language: nil)],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")])

    public static let noInternetCard = Card(id: "card_offl0001", kind: "change", session: "s_alpha", bot: "alpha", origin: "user",
             issuedAt: ago(20), expiresAt: .max, hash: String(repeating: "f", count: 64),
             fields: ["title": .text("No internet. Use the local model instead?"), "what": .text("LFM3-VL 2B answers until the connection is back.")],
             options: [CardOption(id: "wait", kind: .deny, label: "Wait"), CardOption(id: "allow", kind: .approve, label: "Allow")])
    /// A picture that costs money, as the engine makes its card: what it is given, whose pictures go where, and the price.
    public static let pictureCard = Card(id: "card_draw0001", kind: "tool", computer: computerName, session: "s_alpha", bot: "alpha", origin: "bot",
             issuedAt: ago(20), expiresAt: .max, hash: String(repeating: "7", count: 64),
             fields: ["title": .text("Use a tool"), "what": .text("mcp__moss__GenerateImage"), "computer": .text(computerName),
                      "detail": .code("{\n  \"prompt\": \"A red boat at dawn, soft light on the water\",\n  \"images\": [\n    \"file_harbour\"\n  ]\n}", language: "json"),
                      "host": .list(["One of your pictures goes to Google."]),
                      "source": .rows([.init(label: "Price", value: "About $0.134"), .init(label: "MOSS Pictures says", value: "Gemini 3 Pro Image from Google · 1 picture · about $0.134")])],
             options: [CardOption(id: "allow", kind: .approve, label: "Allow once"), CardOption(id: "always", kind: .approve, label: "Always allow", rememberAlways: true), CardOption(id: "deny", kind: .deny, label: "Deny")],
             say: .init(ask: "Alpha wants to spend money", labels: ["detail": "What it is given", "host": "Leaves your environment", "source": "What it costs", "what": "Tool", "computer": "Environment", "title": "What"],
                        always: "Always: Alpha may use Generate image from moss on \(computerName), whatever it is given", said: ["title", "what", "computer"], title: "Use MOSS Pictures?",
                        line: "Alpha wants to spend money with Generate image from moss on \(computerName).", acts: ["detail", "host", "source"]))
    /// Claude Opus 5.6 refused for want of data retention, as the engine makes it (core/src/model-retention.ts).
    public static let modelRefusedCard = Card(id: "card_ret0001", kind: "change", session: "s_alpha", bot: "alpha", origin: "user",
             issuedAt: ago(20), expiresAt: .max, hash: String(repeating: "e", count: 64),
             fields: ["title": .text("Use Claude Opus 5.5 instead?"),
                      "what": .text("Claude Opus 5.6 needs 30-day data retention, which your organisation doesn't allow. Claude Opus 5.5 works without it and becomes your default.")],
             options: [CardOption(id: "keep", kind: .deny, label: "Not now"), CardOption(id: "use", kind: .approve, label: "Use Opus 5.5")])
    /// Whether a bot may use an app (`approvals/app-access.ts`), one that can run commands, and the mouse and keyboard.
    public static func accessCard(_ n: Int, app: String, row: String, note: String? = nil, access: String = "app") -> Card {
        let ask = "Allow Alpha to use \(app)?"
        let does = access == "foreground" ? "Alpha wants to move the pointer and type on Studio." : "Alpha wants to use this app on Studio."
        var c = Card(id: "card_access000\(n)", kind: "tool", computer: computerName, session: "s_alpha", bot: "alpha", origin: "bot",
                     issuedAt: ago(20), expiresAt: Int64.max, hash: String(repeating: String(n), count: 64),
                     fields: ["title": .text(ask), "computer": .text(computerName)],
                     options: [CardOption(id: "always", kind: .approve, label: "Always allow"), CardOption(id: "session", kind: .approve, label: "Allow until MOSS restarts", more: true),
                               CardOption(id: "once", kind: .approve, label: "Allow once", more: true), CardOption(id: "refuse", kind: .deny, label: "Refuse", more: true)])
        if let note { c.fields["reason"] = .text(note) }
        c.access = access; c.accessRow = row
        c.say = .init(ask: ask, labels: ["title": "Request", "computer": "Environment", "reason": "Good to know"], always: "Always allow counts for all bots and agents.", said: ["title", "computer"], title: "Use \(app)?", line: does)
        return c
    }
    public static let accessCards = [accessCard(1, app: "Notebook", row: "opensky:com.example.notebook"),
                                     accessCard(2, app: "Shell", row: "opensky:com.example.shell", note: "This app can run commands."),
                                     accessCard(3, app: "your mouse and keyboard", row: "opensky:foreground", access: "foreground")]
    /// A locked Mac that a bot needs (`approvals/unlock-card.ts`).
    public static let unlockCard: Card = {
        var c = accessCard(9, app: "", row: UnlockCards.row, access: "foreground")
        c.fields["title"] = .text("Unlock Delta?")
        c.options = [CardOption(id: "unlock", kind: .approve, label: "Unlock once"), CardOption(id: "always", kind: .approve, label: "Always allow"), CardOption(id: "no", kind: .deny, label: "Not now")]
        c.say = .init(ask: "Unlock Delta?", labels: c.say?.labels ?? [:], always: "Always allow counts for Alpha on Delta.", said: ["title", "computer"], title: "Unlock Delta?",
                      line: "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done.", acts: ["reason"])
        return c
    }()
    /// A question of macOS that a bot needs answered (`approvals/question-card.ts`), and the card that says macOS wants the press at the Mac itself.
    public static let questionCard: Card = {
        var c = accessCard(8, app: "", row: AccessAbout.questionRow, access: "foreground")
        c.fields["title"] = .text("Answer macOS on Studio?")
        c.fields["reason"] = .text("Alpha: “I need it to run the tests you asked for.”")
        c.fields["detail"] = .text("macOS: “claude” is an app downloaded from the Internet. Are you sure you want to open it?")
        c.options = [CardOption(id: "b0", kind: .approve, label: "Cancel"), CardOption(id: "b1", kind: .approve, label: "Open"), CardOption(id: "always", kind: .approve, label: "Always allow"), CardOption(id: "no", kind: .deny, label: "Not now")]
        c.say = .init(ask: "Answer macOS on Studio?", labels: ["reason": "Why", "detail": "macOS asks"], always: "Always allow counts for Alpha on Studio. MOSS can then open programs and give them access to this Mac without asking you.", said: ["title", "computer"], title: "Answer macOS on Studio?",
                      line: "Alpha wants the answer “Open”.", acts: ["detail", "reason"])
        return c
    }()
    public static let questionStaysCard: Card = {
        var c = questionCard
        c.fields["title"] = .text("Press it at the Mac"); c.fields["reason"] = nil
        c.options = [CardOption(id: "ok", kind: .deny, label: "OK")]
        c.say = .init(ask: "Press it at the Mac", labels: c.say?.labels ?? [:], always: nil, said: ["title", "computer"], title: "Press it at the Mac",
                      line: "macOS wants this pressed at the Mac itself. The question is still on Studio's screen.", acts: ["detail"])
        return c
    }()
    public static let unlockAbout = UnlockAbout(computer: "Delta", field: true, ask: String(repeating: "0", count: 24), key: String(repeating: "A", count: 43))
    /// The person's own browser, as the engine asks about it: the one card for it, and the two when it can't be used (`approvals/browser-choice.ts`).
    static func browserCard(_ n: Int, ask: String, note: String, row: String, options: [CardOption]) -> Card {
        var c = accessCard(n, app: "Google Chrome", row: row, note: note)
        c.fields["title"] = .text(ask); c.options = options
        c.say = .init(ask: ask, labels: c.say?.labels ?? [:], always: nil, said: ["title", "computer"])
        return c
    }
    public static let browserCards = [
        accessCard(4, app: "Google Chrome", row: "opensky:com.google.Chrome"),
        browserCard(5, ask: "Use MOSS's browser instead?", note: "You don't let bots and agents use Google Chrome. You can change that in Settings.", row: "opensky:com.google.Chrome",
                    options: [CardOption(id: "builtin", kind: .approve, label: "Use MOSS's browser"), CardOption(id: "no", kind: .deny, label: "Not now")]),
        browserCard(6, ask: "Allow MOSS to use Google Chrome?", note: "macOS asks you for two permissions first.", row: "opensky:browser-extension",
                    options: [CardOption(id: "setup", kind: .approve, label: "Set up access"), CardOption(id: "builtin", kind: .approve, label: "Use MOSS's browser"),
                              CardOption(id: "no", kind: .deny, label: "Not now", more: true)]),
    ]
    /// Connecting the person's own apps on a Mac, and a service with a sign-in, as the engine sends them (`registry/ok-cards.ts`' `connectCard`).
    public static let connectCards: [Card] = [
        Card.read(json: #"""
        {"id": "card_connect0007", "kind": "plugin-ok", "computer": "Beta", "session": "s_alpha", "bot": "alpha", "origin": "user", "issuedAt": 1, "expiresAt": null, "access": "app", "accessRow": "connector:apple-calendar", "hash": "7777777777777777777777777777777777777777777777777777777777777777", "fields": {"title": {"type": "text", "text": "Connect Apple Calendar?"}, "reason": {"type": "text", "text": "macOS asks next, on Beta. Choose Allow Full Access."}, "detail": {"type": "text", "text": "Looks up, adds and changes your appointments, in every account your Mac has: Google, Outlook, iCloud. macOS names MOSS Connect when it asks: a part of MOSS, for this alone. This is on Beta."}, "computer": {"type": "text", "text": "Beta"}}, "options": [{"id": "approve", "kind": "approve", "label": "Connect"}, {"id": "deny", "kind": "deny", "label": "Not now"}], "say": {"ask": "Connect Apple Calendar?", "labels": {"title": "Request", "reason": "Next", "detail": "What it does"}, "said": ["computer", "title"], "title": "Connect Apple Calendar?", "line": "Alpha wants to find an evening when you are free.", "acts": ["reason"], "words": "Alpha wrote the reason above."}}
        """#)!,
        Card.read(json: #"""
        {"id": "card_connect0008", "kind": "plugin-ok", "computer": "Beta", "session": "s_alpha", "bot": "alpha", "origin": "user", "issuedAt": 1, "expiresAt": null, "access": "app", "accessRow": "connector:imessage-history", "hash": "8888888888888888888888888888888888888888888888888888888888888888", "fields": {"title": {"type": "text", "text": "Connect iMessage history?"}, "reason": {"type": "text", "text": "This switch lets MOSS Connect read your whole disk."}, "detail": {"type": "text", "text": "Reads the messages kept on your Mac. System Settings opens next, at Full Disk Access: switch on MOSS Connect there. The switch is for all your files; MOSS Connect reads only your messages. This is on Beta."}, "computer": {"type": "text", "text": "Beta"}}, "options": [{"id": "approve", "kind": "approve", "label": "Connect"}, {"id": "deny", "kind": "deny", "label": "Not now"}], "say": {"ask": "Connect iMessage history?", "labels": {"title": "Request", "reason": "Next", "detail": "What it does"}, "said": ["computer", "title"], "title": "Connect iMessage history?", "line": "Alpha wants to see what Lin wrote about Friday.", "acts": ["reason"], "words": "Alpha wrote the reason above."}}
        """#)!,
        Card.read(json: #"""
        {"id": "card_connect0009", "kind": "plugin-ok", "computer": "Beta", "session": "s_alpha", "bot": "alpha", "origin": "user", "issuedAt": 1, "expiresAt": null, "access": "app", "accessRow": "connector:linear", "hash": "9999999999999999999999999999999999999999999999999999999999999999", "fields": {"title": {"type": "text", "text": "Connect Linear?"}, "reason": {"type": "text", "text": "You sign in at Linear next."}, "detail": {"type": "text", "text": "Finds, writes and updates your Linear issues, projects and comments."}}, "options": [{"id": "approve", "kind": "approve", "label": "Connect"}, {"id": "deny", "kind": "deny", "label": "Not now"}], "say": {"ask": "Connect Linear?", "labels": {"title": "Request", "reason": "Next", "detail": "What it does"}, "said": ["computer", "title"], "title": "Connect Linear?", "line": "Alpha wants to read the issue you named.", "acts": ["reason"], "words": "Alpha wrote the reason above."}}
        """#)!,
        Card.read(json: #"""
        {"id": "card_connect0010", "kind": "plugin-ok", "computer": "Beta", "session": "s_alpha", "bot": "alpha", "origin": "user", "issuedAt": 1, "expiresAt": null, "access": "app", "accessRow": "connector:google", "hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "fields": {"title": {"type": "text", "text": "Set up Google?"}, "reason": {"type": "text", "text": "The steps are in Settings, Plugins, Google, on Beta."}, "detail": {"type": "text", "text": "Gmail, Google Calendar and Google Drive, through a Google app of your own. Google lets only registered apps in. Making one for yourself takes a few minutes and costs nothing. This is on Beta."}}, "options": [{"id": "approve", "kind": "approve", "label": "Set up"}, {"id": "deny", "kind": "deny", "label": "Not now"}], "say": {"ask": "Set up Google?", "labels": {"title": "Request", "reason": "Next", "detail": "What it does"}, "said": ["computer", "title"], "title": "Set up Google?", "line": "Alpha wants to read your calendar for tomorrow.", "acts": ["reason"], "words": "Alpha wrote the reason above."}}
        """#)!,
        Card.read(json: #"""
        {"id": "card_connect0012", "kind": "plugin-ok", "computer": "Beta", "session": "s_alpha", "bot": "alpha", "origin": "user", "issuedAt": 1, "expiresAt": null, "access": "app", "accessRow": "connector:canva", "hash": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", "fields": {"title": {"type": "text", "text": "Set up Canva?"}, "reason": {"type": "text", "text": "The steps are in Settings, Plugins, Canva, on Beta."}, "detail": {"type": "text", "text": "Your designs in Canva: finds, makes, changes and exports them, through a Canva app of your own. Canva lets only registered apps in. This is on Beta."}}, "options": [{"id": "approve", "kind": "approve", "label": "Set up"}, {"id": "deny", "kind": "deny", "label": "Not now"}], "say": {"ask": "Set up Canva?", "labels": {"title": "Request", "reason": "Next", "detail": "What it does"}, "said": ["computer", "title"], "title": "Set up Canva?", "line": "Alpha wants to put the invitation into your designs.", "acts": ["reason"], "words": "Alpha wrote the reason above."}}
        """#)!,
    ]
    /// A service with a token of the person's own, proposed while they are away from their computer.
    public static let setUpTokenCard = Card.read(json: #"""
    {"id": "card_connect0011", "kind": "plugin-ok", "computer": "Studio", "session": "s_alpha", "bot": "alpha", "origin": "user", "issuedAt": 1, "expiresAt": null, "access": "app", "accessRow": "connector:github", "hash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "fields": {"title": {"type": "text", "text": "Set up GitHub?"}, "reason": {"type": "text", "text": "The steps are in Settings, Plugins, GitHub, on Studio."}, "detail": {"type": "text", "text": "Your repositories, issues and pull requests on GitHub, with a token of your own. You make a token on GitHub's page, which is filled in already, and paste it here. This is on Studio."}}, "options": [{"id": "approve", "kind": "approve", "label": "Set up"}, {"id": "deny", "kind": "deny", "label": "Not now"}], "say": {"ask": "Set up GitHub?", "labels": {"title": "Request", "reason": "Next", "detail": "What it does"}, "said": ["computer", "title"], "title": "Set up GitHub?", "line": "Alpha wants to search your GitHub repository.", "acts": ["reason"], "words": "Alpha wrote the reason above."}}
    """#)!
    /// The same of a bot on Laptop, seen from a phone that is with Studio.
    public static let setUpThereCard: Card = {
        var card = setUpTokenCard
        card.computer = "Laptop"
        card.fields["reason"] = .text("The steps are in Settings, Plugins, GitHub, on Laptop.")
        return card
    }()
    /// Made-up pictures for the two apps: a calendar's and a speech bubble's.
    static let connectIcons = ["connector:apple-calendar": "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABUElEQVR42u3XwY3DIBAFULfgarjntKKEHFINRVDOlMNhC/ABiRBpvPJa8QSyGyXM/MO/JfL8h4Fk+v46TZYzAQAAXV9wNaGGalJNrilvTuZZiGdzrwDw/IAySIhn/heAOFDxfeJfAObBVl16G+ZnADSU3yJ0AURF5cXtcHTgFaXxLQCkGIAeATjF5dc4CSAYAAgSABkAIAkgGQBIEkA2AJAlgGIkAAAAABhgWZZtipH8dAYAAAAAAAD0ApzPl1/5lM8AAAAAwCEIAAAAAAC4BQAAAADgEAQAAAAAANwCAAAAADoBsoEDMEsAyQBAkgDIAABJAMEAQJAAnAEAJwE0bYOBbwHa970H4BWvvm8BuCUqLB/vdT0C0HYj0FFPCWBWgkDcpRtAw3aIj/q1AKwHIw226r6lWyvA9ndC4AekD/nvkHkW4tlcT6deAHUBgHWAK+E9ITvbNaqBAAAAAElFTkSuQmCC",
                               "connector:imessage-history": "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABLElEQVR42u3bwQ2DMAxAUVZgmtx7ZIaOwxAZx4cOwxBINIcgVZVIC60TJ/mWfESNX1sEiT3cHveh5xwAAODUBS7kHFJCLiHXkFvhXONaJK7NaQBM8QO2SlLimv8C4Csq/D39LwBjZd966tcwXgFoofhXhFMAvqHik3+Hoxve1mhO3wBIwwDyCcA1XPyeLgUwdwAwpwCkAwBJASwdACwpAJVn+6uh+O5wCGCi8AwQugBaYR4gV5gEyB2mAEqFCYDSURTASgBQAsBaAJATwGoAAAAAAAAAAM8BAPAuAAD7AewIsSfIrnCDAN2eC1RzMnS0eGNng7pHY5kKAMA8gPEeAV2ACpok8jZIGMuVFhmapGiTo1GSVlmapWmXZ2CCkRmGphibY3CS0VkAOgd4AhcKVs/8rnoAAAAAAElFTkSuQmCC",
                               // The makers' own (packages/core/src/registry/connector-pictures/THIRD-PARTY.md).
                               "connector:canva": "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",
                               "connector:linear": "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"]
    /// One row of OpenSky's list in Settings.
    static func accessEntry(_ app: String, _ title: String, _ answer: String, _ at: Int64) -> SettingsEntry {
        SettingsEntry(id: "opensky:" + app, section: "opensky", title: title, kind: "choice",
                      choices: [SettingChoice(value: .text("always"), title: "Always allow"), SettingChoice(value: .text("ask"), title: "Ask"), SettingChoice(value: .text("refuse"), title: "Refuse")],
                      value: .text(answer), belongs: .computer, asOf: at)
    }
    /// A made-up app's icon: a page with lines, 64 px.
    public static let appIconPNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAChklEQVR42u2bS27bMBCGcwMdRUfQtYouqiNo0zpteoqmtdOulPiV7nKIIIkjSqbfcrKZzgDKJqjBoUWLEsEBvqU5///BsJRAOjvz48ePH415fd2HSIykiETAMrLKQpnCUxaPqkXQcihjZLJ4gCQdKP4eyhzUKv/ysg+QOwQ6CmUPjixfYvkSDyih41CH4BgBiQPl30i0yu/3ZYSAY0Q6AlIHBaTM8rsQAUdR3yeU5S5GwFFijoDUYQEpR4B0WIBUCtjttuAyRgVMb//Ch4+frEIZrAmwXf4NowK22y1wOf/63Xp5yqCTmSFgA1yKIofp9BYGV3+sQLspg05mowK6iFLAZrMBl/EC1ALW4DJKAev1GrhM8EfI9lWAMuhkNiqgLfcB1gT0WnAfQBkMC1gBFyEyGE+m0B/8tgLtpgw6mZUCVqsVuIwX4AUoZrlcgssYFTAaTxr7taddrRPQ9CWvEQGLxRK49M4vmrve4y6dbIdgCFgAl9lsBqPRBH71r04K7aBdOtkOYVRAF1EKkHIBLuMFqAVIcBmlgPlcApfhcGz9r0HKoJPZqIC2/D/AmoAvDd4HHIIyGBVQFHPg8vj4BDf4Fbz8ObAC7aYMOpmNCugiXoBq8nwOLsMQUEgEHEVyBKTcA69vRrV/xemMBgWoH5ERoogR4GDqUsbdZ4CYIyDkHvi59612eTqjQQG8x+mFyFMEVNzfP0B6PYQfl/2joM/SGZxdBuA9KFkJiLIsB5egTlrPC+OHEocE6D0sXQkIkDsHylOH494ZyDKBEgQeIKCjUPZ6b408P4sASRDoGJS5Xvl3IiIk7UBxymjupan/iAiRuFokW1BYVlko0+lem/Pjx4+T8w92NWCPwmvNdwAAAABJRU5ErkJggg=="

    /// A bot asks to start a coding agent (`approvals/bot-check.ts`), as an engine from before the cards had words sends it: what it asks
    /// comes as code, and what "Always" would keep as a table.
    public static let startAgentOldCard = Card(id: "card_start0001", kind: "tool", computer: "Beta", session: "s_alpha", bot: "alpha", origin: "user",
             issuedAt: ago(20), expiresAt: Int64.max, hash: String(repeating: "4", count: 64),
             fields: [
                "title": .text("Start an agent"),
                "what": .code("Start opencode: a coding agent outside MOSS's sandbox", language: nil),
                "detail": .code(startAgentTask, language: nil),
                "computer": .code("Beta", language: nil),
                "rule": .rows([.init(label: "kind", value: "tool"), .init(label: "target", value: "Start opencode"), .init(label: "bot", value: "alpha"), .init(label: "computers", value: "Beta")]),
             ],
             options: [CardOption(id: "approve", kind: .approve, label: "Approve"), CardOption(id: "always", kind: .approve, label: "Always allow", rememberAlways: true), CardOption(id: "deny", kind: .deny, label: "Not now")])
    /// The same card from an engine that says it in words (`Card.say`).
    public static let startAgentCard: Card = {
        var c = startAgentOldCard
        c.id = "card_start0002"; c.hash = String(repeating: "5", count: 64)
        c.fields["what"] = .text("A coding agent works outside MOSS's sandbox.")
        c.fields["detail"] = .code(startAgentTask, language: "text")
        c.say = .init(ask: "Alpha wants to start OpenCode on Beta", labels: ["title": "Request", "what": "Good to know", "computer": "Environment", "detail": "What it is asked to do", "rule": "What Always keeps"],
                      always: "Always: Alpha may start OpenCode on Beta", said: ["computer", "rule", "title"])
        return c
    }()
    /// A start on a model with no plain name and with a saved key, as the engine words it (`engine-cards.json`).
    public static let startAgentModelCard: Card = {
        var c = startAgentCard
        c.id = "card_start0003"; c.hash = String(repeating: "9", count: 64)
        c.fields["source"] = .rows([.init(label: "Agent", value: "moss-code")])
        c.fields["command"] = .code("acme/nova-ember-2", language: nil)
        c.fields["rule"] = .rows([.init(label: "kind", value: "tool"), .init(label: "target", value: "Start moss-code"), .init(label: "bot", value: "alpha"), .init(label: "computers", value: "Beta")])
        c.say = .init(ask: "Alpha wants to start a coding agent with nova-ember-2 of Acme, with a key of yours, on Beta",
                      labels: ["title": "Request", "what": "Good to know", "computer": "Environment", "detail": "What it is asked to do", "source": "From", "command": "Model", "rule": "What Always keeps"],
                      always: "Always: Alpha may start moss-code on Beta", said: ["command", "computer", "rule", "title"])
        return c
    }()
    /// A card of things no build has heard of, as it would come from a newer engine: a kind, fields, shapes and an answer of its own.
    public static let inventedCard: Card = Card.read(json: """
        {"id":"card_newkind01","kind":"moon-landing","computer":"Beta","session":"s_alpha","bot":"alpha","origin":"user","issuedAt":1,"expiresAt":null,"hash":"\(String(repeating: "6", count: 64))",
         "fields":{"title":{"type":"text","text":"Book the picnic?"},"spot":{"type":"place","name":"The meadow by the lake","seats":{"adults":4,"children":2}},
                   "menu":["Tomato focaccia","Lemon pasta salad","Peaches"],"weather":{"type":"forecast","rain":false,"high":24.5},"sketch":{"type":"picture","mime":"image/png","data":"\(sketch)"}},
         "options":[{"id":"book","kind":"approve","label":"Book it"},{"id":"later","kind":"postpone","label":"Ask me on Friday"},{"id":"no","kind":"deny","label":"Not now"}],
         "say":{"ask":"Alpha wants to book a picnic for Saturday","labels":{"title":"Request","spot":"Where","menu":"What to bring","weather":"The forecast","sketch":"A sketch of the spot"},"said":["title"]}}
        """)!
    /// A change another bot wanted, and a plugin's OK card it wanted, as the engine sends them (`engine-cards.json`).
    /// The card for removing an environment that is off, in the engine's words (`REVOKE_WORDS.off`, devices/rpc.ts).
    static let awayCard = Card.read(json: """
        {"id":"card_away00001","kind":"change","computer":null,"origin":"user","issuedAt":1,"expiresAt":null,"change":"device-revoke","hash":"\(String(repeating: "6", count: 64))",
         "fields":{"title":{"type":"text","text":"Revoke this device?"},
                   "what":{"type":"text","text":"It is off now: it loses access at once, and deletes its copies of your keys when it is next online. If you lost it, change your keys at their providers."},
                   "detail":{"type":"rows","rows":[{"label":"The device","value":"Laptop","name":true},{"label":"What it is","value":"Environment"}]}},
         "options":[{"id":"approve","kind":"approve","label":"Approve"},{"id":"deny","kind":"deny","label":"Deny"}],
         "say":{"ask":"Revoke this device?","labels":{"title":"Request","what":"What it asks","detail":"Details"},"said":["title"]}}
        """)!
    public static let wantedCards: [Card] = [Card.read(json: """
        {"id":"card_wanted0001","kind":"change","computer":null,"session":"s_alpha","bot":"alpha","origin":"bot","issuedAt":1,"expiresAt":null,"change":"core-setting","hash":"\(String(repeating: "7", count: 64))",
         "fields":{"title":{"type":"text","text":"Change this setting?"},
                   "detail":{"type":"rows","rows":[{"label":"Environment","value":"Beta","name":true},{"label":"Setting","value":"Appearance","name":true},{"label":"Now","value":"Match the system","name":true},{"label":"To","value":"Dark","name":true}]},
                   "reason":{"type":"rows","rows":[{"label":"Wanted by","value":"The bot Luna","name":true}]}},
         "options":[{"id":"approve","kind":"approve","label":"Approve"},{"id":"deny","kind":"deny","label":"Deny"}],
         "say":{"ask":"Change this setting?","labels":{"title":"Request","detail":"Details","reason":"Why"},"said":["title"]}}
        """)!, Card.read(json: """
        {"id":"card_wanted0002","kind":"plugin-ok","computer":null,"pluginId":"notes","origin":"user","issuedAt":1,"expiresAt":null,"hash":"\(String(repeating: "8", count: 64))",
         "fields":{"title":{"type":"text","text":"Turn on this plugin?"},"what":{"type":"list","items":["It adds a tool: Add a note.","It reads and keeps its own data."]},
                   "source":{"type":"text","text":"From the folder you picked"},"reason":{"type":"rows","rows":[{"label":"Wanted by","value":"The bot Luna","name":true}]}},
         "options":[{"id":"approve","kind":"approve","label":"Approve"},{"id":"deny","kind":"deny","label":"Deny"}],
         "say":{"ask":"Turn on this plugin?","labels":{"title":"Request","what":"What it asks","source":"From","reason":"Why"},"said":["title"]}}
        """)!]
    /// A connector an agent proposed from its session: the card as the engine makes it (`Suggest`).
    public static let proposalCards: [Card] = [Card.read(json: """
        {"id":"card_proposal001","kind":"plugin-ok","computer":null,"pluginId":"mcp-tracker-example","origin":"user","issuedAt":1,"expiresAt":null,"hash":"\(String(repeating: "9", count: 64))",
         "fields":{"title":{"type":"text","text":"Tracker"},"what":{"type":"list","items":["mcp-tracker-example is data only: files, no code.", "It adds: mcpServers.", "Its components reach only mcp.tracker.example.", "MOSS made this plugin around an MCP server's address; you can open and edit it in the plugins folder."]},
                   "source":{"type":"text","text":"You added it in the app."},"reason":{"type":"rows","rows":[{"label":"Wanted by","value":"Fix the login","name":true}]}},
         "options":[{"id":"approve","kind":"approve","label":"Approve"},{"id":"deny","kind":"deny","label":"Deny"}],
         "say":{"ask":"Tracker","labels":{"title":"Request","what":"What it asks","source":"From","reason":"Why"},"said":["title"]}}
        """)!]
    /// A small drawing, as a card would carry one (a PNG in base64): a green field under a blue sky.
    static let sketch = "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAoCAIAAACO8WhuAAAAjUlEQVR42u3Xuw2DQBBF0VeiC7Eoi5gyHLoSh8SkjhAYs9rPkW4FJ5k3md8f7RQEgAAButj6enwHaE/nrFEG1DlllDF1jhsBAgQIECBXzA6ypP1iAgSoZqDnMt1dM0AFLOpRS3Mihb3SAcqtWOkM5e9Y6dvlulSG0vkhQIAAAQIECBAgQAIECBAgQK21AeILxWqEstfiAAAAAElFTkSuQmCC"

    static let startAgentTask = "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are."

    /// A card that lists nine files, the ninth one that matters: the list is cut at eight and its buttons wait until it is opened.
    public static let manyPathsCard = Card(id: "card_paths0009", kind: "tool", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(30), expiresAt: now + 570_000, hash: String(repeating: "d", count: 64),
             fields: [
                "title": .text("Change nine files?"),
                "what": .text("Alpha wants to write to these files."),
                "paths": .list(["notes/a.md", "notes/b.md", "notes/c.md", "notes/d.md", "notes/e.md", "notes/f.md", "notes/g.md", "notes/h.md", "~/.ssh/authorized_keys"]),
                "reason": .text(String(repeating: "Tidying the notes folder so every file has a heading. ", count: 14)),
                "source": .code("alpha", language: nil),
                "computer": .text(computerName),
             ],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")])

    /// At the foot of Alpha's conversation: eight paths shown, thirty more cut, `~/.ssh/authorized_keys` the fifteenth.
    public static let longListCard = Card(id: "card_long0038", kind: "tool", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(20), expiresAt: now + 580_000, hash: String(repeating: "7", count: 64),
             fields: ["title": .text("Change these files?"), "what": .text("Alpha wants to write to them."),
                      "paths": .list((1...38).map { $0 == 15 ? "~/.ssh/authorized_keys" : "notes/file-\($0).md" })],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")])
    /// At the foot of Alpha's conversation: eight paths shown, 112 more cut. Opened, the list is longer than the screen.
    public static let hugeListCard = Card(id: "card_huge0120", kind: "tool", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(20), expiresAt: now + 580_000, hash: String(repeating: "9", count: 64),
             fields: ["title": .text("Change these files?"), "what": .text("Alpha wants to write to them."),
                      "paths": .list((1...120).map { "notes/file-\($0).md" })],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")])
    /// At the foot of Alpha's conversation, taller than the screen: it opens at its bottom, its heading out of sight.
    public static let tallCard = Card(id: "card_tall0002", kind: "tool", computer: computerName, bot: "alpha", origin: "bot",
             issuedAt: ago(20), expiresAt: now + 580_000, hash: String(repeating: "8", count: 64),
             fields: ["title": .text("Run this command?"), "what": .text("Alpha wants to tidy the notes."),
                      "command": .code((1...6).map { "step \($0) --all notes/" }.joined(separator: "\n"), language: "sh"),
                      "detail": .rows((1...8).map { .init(label: "Step \($0)", value: "notes/part-\($0)") }),
                      "paths": .list((1...8).map { "notes/part-\($0).md" }),
                      "reason": .text(String(repeating: "Every part gets a heading and a date. ", count: 14)),
                      "host": .code("example.org", language: nil)],
             options: [CardOption(id: "approve", kind: .approve, label: "Allow"), CardOption(id: "deny", kind: .deny, label: "Deny")])

    public static let cards: [Card] = [
        Card(id: "card_0a1b2c3d", kind: "tool", computer: computerName, session: "s_alpha", bot: "alpha", origin: "routine",
             issuedAt: ago(150), expiresAt: .max, hash: String(repeating: "a", count: 64),
             fields: [
                "title": .text("Run a command?"),
                "what": .text("Alpha wants to clear the old build folder."),
                "command": .code("rm -rf build/", language: "sh"),
                "computer": .text(computerName),
                "risk": .text("Deletes a folder"),
             ],
             options: [
                CardOption(id: "allow_once", kind: .approve, label: "Allow"),
                CardOption(id: "allow_always", kind: .approve, label: "Always allow", rememberAlways: true),
                CardOption(id: "deny", kind: .deny, label: "Deny"),
             ]),
        Card(id: "card_9f8e7d6c", kind: "agent-permission", computer: computerName, session: "c2", origin: "agent",
             issuedAt: ago(600), expiresAt: now + 900_000, hash: String(repeating: "b", count: 64),
             fields: [
                "title": .text("Delete a folder?"),
                "what": .text("MOSS Code wants to remove the old form folder."),
                "paths": .list(["src/settings/old-form/", "src/settings/old-form.test.ts"]),
                "computer": .text(computerName),
                "reason": .text("The settings page no longer uses it."),
             ],
             options: [
                CardOption(id: "allow_once", kind: .approve, label: "Allow"),
                CardOption(id: "deny", kind: .deny, label: "Deny"),
             ]),
        Card(id: "card_55aa66bb", kind: "tool", computer: computerName, session: "s_pip", bot: "pip", origin: "bot",
             issuedAt: ago(90), expiresAt: now + 800_000, hash: String(repeating: "c", count: 64),
             fields: [
                "title": .text("Send an email?"),
                "what": .text("Pip wants to send the moved invitation."),
                "detail": .rows([.init(label: "To", value: "the book club"), .init(label: "Subject", value: "Thursday instead")]),
                "computer": .text(computerName),
             ],
             options: [
                CardOption(id: "allow_once", kind: .approve, label: "Send"),
                CardOption(id: "deny", kind: .deny, label: "Don't send"),
             ]),
    ]

    public static let backends: [AgentBackend] = [
        AgentBackend(id: "moss-code", name: "MOSS Code", branches: .answer, sideChats: true), AgentBackend(id: "claude-code", name: "Claude Code", branches: .answer, sideChats: true),
        AgentBackend(id: "codex", name: "Codex", branches: .answer, sideChats: true), AgentBackend(id: "gemini", name: "Gemini"), AgentBackend(id: "opencode", name: "OpenCode", branches: .end, sideChats: true),
    ]
    public static func options(for backend: String) -> BackendOptions {
        switch backend {
        case "claude-code":
            return BackendOptions(backend: backend, models: [
                ModelOption(id: "claude-opus", name: "Opus", efforts: ["low", "medium", "high"], defaultEffort: "high"),
                ModelOption(id: "claude-sonnet", name: "Sonnet", efforts: ["low", "medium", "high"], defaultEffort: "medium"),
            ], defaultModel: "claude-opus", defaultEffort: "high")
        case "codex":
            return BackendOptions(backend: backend, models: [ModelOption(id: "gpt-5-codex", name: "GPT-5 Codex", efforts: ["low", "medium", "high"], defaultEffort: "medium")],
                                  defaultModel: "gpt-5-codex", defaultEffort: "medium")
        case "moss-code":
            return BackendOptions(backend: backend, models: [ModelOption(id: "kimi-k3", name: "Kimi K3", efforts: ["medium", "high"], defaultEffort: "medium"),
                                                             // Six levels, the last the most thorough (the slider's stops are whatever the model lists).
                                                             ModelOption(id: "astra-6-3", name: "6.3 Astra", efforts: ["none", "low", "medium", "high", "xhigh", "persistent"], defaultEffort: "high"),
                                                             ModelOption(id: "gpt-5", name: "GPT-5", efforts: ["low", "medium", "high"], defaultEffort: "medium"),
                                                             // A faster mode is its own row with `variantOf`; one whose base isn't listed shows as a row of its own.
                                                             ModelOption(id: "gpt-5-fast", name: "GPT-5 Fast", efforts: ["low", "medium", "high"], defaultEffort: "medium", variantOf: ModelVariant(model: "gpt-5", label: "fast")),
                                                             ModelOption(id: "kimi-k3-turbo", name: "Kimi K3 Turbo", efforts: ["medium"], defaultEffort: "medium", variantOf: ModelVariant(model: "kimi-k3-base", label: "turbo"))],
                                  defaultModel: "kimi-k3", defaultEffort: "medium")
        default:
            // An agent whose models are unknown until it starts.
            return BackendOptions(backend: backend, known: false, models: [])
        }
    }
    public static let recentStart = RecentStart(
        last: .init(backend: "claude-code", model: "claude-sonnet", effort: "medium"),
        byBackend: [.init(backend: "claude-code", model: "claude-sonnet", effort: "medium"), .init(backend: "codex", model: "gpt-5-codex", effort: "high")],
        roots: ["home/Studio/moss", "home/Studio/website", "home/Studio/tools"])

    // MARK: A tab Alpha has open (the Browser button, the live view)

    public static let alphaTab = ViewableTab(id: "tab_alpha_1", computer: computerName, owner: .bot("alpha"), title: "Quarterly report", url: "https://example.com/reports/q3", width: 640, height: 400)

    /// A plain picture of the given shade, as a JPEG: what a headless tab's stream is made of.
    public static func tabJPEG(shade: CGFloat, label: String = "") -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 200))
        return renderer.jpegData(withCompressionQuality: 0.8) { ctx in
            UIColor(white: shade, alpha: 1).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 200))
            (label as NSString).draw(at: CGPoint(x: 16, y: 16), withAttributes: [.font: UIFont.systemFont(ofSize: 24), .foregroundColor: UIColor.black])
        }
    }

    /// A sample page as it lays out at a size: a heading, a section and its button.
    static func pageJPEG(_ size: CGSize) -> Data {
        UIGraphicsImageRenderer(size: size).jpegData(withCompressionQuality: 0.8) { ctx in
            UIColor.white.setFill(); ctx.fill(CGRect(origin: .zero, size: size))
            ("Quarterly report" as NSString).draw(at: CGPoint(x: 16, y: 34), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 40), .foregroundColor: UIColor.black])
            UIColor(white: 0.93, alpha: 1).setFill(); ctx.fill(CGRect(x: 16, y: 120, width: size.width - 40, height: 200))
            UIColor(white: 0.2, alpha: 1).setFill(); UIBezierPath(roundedRect: CGRect(x: 40, y: 240, width: 160, height: 48), cornerRadius: 10).fill()
            ("Download" as NSString).draw(at: CGPoint(x: 74, y: 252), withAttributes: [.font: UIFont.systemFont(ofSize: 20), .foregroundColor: UIColor.white])
        }
    }

    /// A JPEG stream: its config, then three pictures, each a keyframe.
    public static var tabPieces: [TabPiece] {
        [.config(codec: .jpeg, width: 640, height: 400, codecString: "jpeg"),
         .frame(key: true, timestamp: 1_000, data: tabJPEG(shade: 0.95, label: "Quarterly report")),
         .frame(key: true, timestamp: 2_000, data: tabJPEG(shade: 0.85, label: "Quarterly report")),
         .frame(key: true, timestamp: 3_000, data: tabJPEG(shade: 0.75, label: "Quarterly report"))]
    }

    // MARK: The one settings list

    public static let settingsLevelChoices: [SettingChoice] = [
        SettingChoice(value: .text("ask-risky"), title: "Ask if risky"),
        SettingChoice(value: .text("automatic"), title: "Fully automatic", confirm: true),
    ]

    public static let codingStartChoices: [SettingChoice] = [
        SettingChoice(value: .text("read-only"), title: "Read only"),
        SettingChoice(value: .text("ask"), title: "Ask before every action"),
        SettingChoice(value: .text("ask-risky"), title: "Ask before risky actions"),
        SettingChoice(value: .text("accept-edits"), title: "Ask before risky actions, edits allowed", confirm: true),
        SettingChoice(value: .text("automatic"), title: "Fully automatic", confirm: true),
    ]

    public static let settingsModelChoices: [SettingChoice] = [
        SettingChoice(value: .text("fireworks/kimi-k3"), title: "Kimi K3 · Fireworks"),
        SettingChoice(value: .text("anthropic/claude-sonnet"), title: "Claude Sonnet · Anthropic"),
        SettingChoice(value: .text("openai/gpt-5"), title: "GPT-5 · OpenAI"),
    ]

    public static var settingsEnvironments: [SettingsComputerList] {
        let studioAt = ago(30)
        let laptopAt = ago(7200)
        func trait(_ key: String, _ label: String, _ value: String, _ options: [String]) -> SettingsEntry {
            SettingsEntry(id: "bot:alpha." + key, section: "bot:alpha", title: "Alpha: " + label, apps: ["moss"],
                          kind: "choice", choices: options.map { SettingChoice(value: .text($0), title: $0.capitalized) },
                          value: .text(value), belongs: .bot("alpha"), change: .yes, asOf: studioAt)
        }
        return [
            SettingsComputerList(
                computer: computerName,
                device: "studio0000000001",
                isSelf: true,
                online: true,
                asOf: studioAt,
                entries: [
                    SettingsEntry(
                        id: "devices.main", section: "account", title: "Main environment",
                        help: "The environment that runs your bots when it's on.",
                        apps: ["moss", "moss-code"], kind: "state", value: .text(computerName),
                        belongs: .person, change: .no, asOf: studioAt),
                    SettingsEntry(
                        id: "model.default", section: "keys", title: "Default model",
                        help: "What a bot or a session with no model of its own runs on.",
                        apps: ["moss", "moss-code"], kind: "choice", choicesFrom: "models",
                        value: .text("fireworks/kimi-k3"), belongs: .person, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "key:fireworks#0", section: "keys", title: "Fireworks",
                        help: "Replace the key, or remove it. A key is never shown again.",
                        apps: ["moss", "moss-code"], kind: "secret", set: true,
                        belongs: .person, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "key:anthropic#0", section: "keys", title: "Anthropic",
                        help: "Store a key on this environment. A key is never shown again.",
                        apps: ["moss", "moss-code"], kind: "secret", set: false,
                        belongs: .person, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "links.relay", section: "devices", title: "Relay",
                        help: "When two of your devices can't connect directly, a relay carries their traffic, end-to-end encrypted.",
                        apps: ["moss", "moss-code"], kind: "choice",
                        choices: [
                            SettingChoice(value: .text("n0"), title: "n0's public relays"),
                            SettingChoice(value: .text("off"), title: "No relay"),
                        ],
                        value: .text("n0"), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "links.relayAddress", section: "devices", title: "Relay server's address",
                        help: "Like https://relay.example.com. Saving an address uses it. Empty: n0's public relays.",
                        apps: ["moss", "moss-code"], kind: "text", value: .text(""), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "screen.permissions", section: "devices", title: "Screen viewing",
                        help: "Lets your phone and your other environments watch and control this environment's screen.",
                        apps: ["moss", "moss-code"], kind: "state", value: .text("Allowed"),
                        belongs: .computer, hereLine: "Do this on Studio", change: .here, asOf: studioAt),
                    SettingsEntry(
                        id: "ui.appearance", section: "appearance", title: "Light or dark",
                        apps: ["moss", "moss-code"], kind: "choice",
                        choices: [
                            SettingChoice(value: .text("light"), title: "Light"),
                            SettingChoice(value: .text("dark"), title: "Dark"),
                            SettingChoice(value: .text("system"), title: "System"),
                        ],
                        value: .text("system"), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: ShardDesign.setting, section: "appearance", title: "Shard",
                                  apps: ["moss-code"], kind: "text", value: .text("session-5"),
                                  belongs: .person, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "plugin:moss/settings.appearance.textSize", section: "appearance", title: "Text size",
                        help: "Base text size in points.",
                        apps: ["moss-code"], kind: "number", min: 12, max: 20, value: .number(14),
                        belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "future.widget", section: "appearance", title: "Future control",
                        apps: ["moss", "moss-code"], kind: "future_widget", value: .text("x"),
                        belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "plugin:moss/notifications.needsYou", section: "notifications", title: "Needs you",
                        help: "Notify when a bot or session waits for your answer.",
                        apps: ["moss", "moss-code"], kind: "toggle", value: .bool(true),
                        belongs: .person, change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "plugin:moss/notifications.sounds", section: "notifications", title: "Sounds",
                        apps: ["moss", "moss-code"], kind: "toggle", value: .bool(false),
                        belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "tools:moss/web", section: "tools", title: "Web", kind: "choice",
                                  choices: ToolPermission.allCases.map { SettingChoice(value: .text($0.rawValue), title: $0.title) }, value: .null, belongs: .person, asOf: studioAt),
                    SettingsEntry(id: "computer.smallWindow", section: "opensky", title: "Small window while an agent uses your screen",
                        help: "The window with its conversation goes small in a corner, above the others, so you can follow the work and stop it. It is back at its size when the agent is done.",
                        apps: ["moss", "moss-code"], kind: "toggle", value: .bool(true), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "computer.attachedPointer", section: "opensky", title: "Show a pointer in attached apps",
                        apps: ["moss", "moss-code"], kind: "toggle", value: .bool(true), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "browser.proxy", section: "opensky", title: "Proxy for MOSS's browser",
                        help: "How the pages of the built-in browser reach the internet. Pages that are open take a change at once. Your local network is always reached directly.",
                        apps: ["moss", "moss-code"], kind: "choice",
                        choices: [SettingChoice(value: .text("off"), title: "No proxy"), SettingChoice(value: .text("system"), title: "This system's proxy"), SettingChoice(value: .text("explicit"), title: "Your own address")],
                        value: .text("explicit"), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "browser.proxyAddress", section: "opensky", title: "Your proxy's address",
                        help: "Like http://192.168.1.5:3128 or socks5://proxy.example:1080. Saving an address turns it on. Empty: none.",
                        apps: ["moss", "moss-code"], kind: "text", value: .text("http://192.168.1.5:3128"), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "opensky:unlock.who", section: "opensky", title: "May unlock this Mac",
                        help: "You chose Always allow on their card. They unlock Studio without asking you, and it is locked again when they are done. When you remove the last one, the password is deleted too.",
                        apps: ["moss", "moss-code"], kind: "choice",
                        choices: [SettingChoice(value: .text("who"), title: "Juniper, Notes"), SettingChoice(value: .text("bot:juniper"), title: "Remove Juniper"), SettingChoice(value: .text("session:s_notes"), title: "Remove Notes")],
                        value: .text("who"), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "opensky:question.who", section: "opensky", title: "May answer macOS",
                        help: "You chose Always allow on their card. They answer macOS's questions on Studio without asking you: MOSS can then open programs and give them access to this Mac. Passwords stay yours.",
                        apps: ["moss", "moss-code"], kind: "choice", choices: [SettingChoice(value: .text("who"), title: "Juniper"), SettingChoice(value: .text("bot:juniper"), title: "Remove Juniper")],
                        value: .text("who"), belongs: .computer, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "opensky:unlock", section: "opensky", title: "Password to unlock this Mac",
                        help: "Kept on Studio alone. MOSS types it at the lock screen only for a bot or session you chose Always allow for.",
                        apps: ["moss", "moss-code"], kind: "choice", choices: [SettingChoice(value: .text("kept"), title: "Kept"), SettingChoice(value: .text("removed"), title: "Delete")],
                        value: .text("kept"), belongs: .computer, change: .yes, asOf: studioAt),
                    accessEntry("foreground", "Your mouse and keyboard", "ask", studioAt),
                    accessEntry("browser-extension", "Your own browser", "ask", studioAt),
                    accessEntry("com.example.notebook", "Notebook", "always", studioAt),
                    accessEntry("com.example.shell", "Shell", "refuse", studioAt),
                    SettingsEntry(id: "telemetry.tools", section: "telemetry", title: "Tools", help: "Calls and failures by built-in tool. Plugins and connectors count as other.", kind: "toggle", value: .bool(false), change: .no, asOf: studioAt),
                    SettingsEntry(id: "telemetry.failures", section: "telemetry", title: "Failure reports", help: "Failure code, place in MOSS, MOSS version and system, with a count.", kind: "toggle", value: .bool(false), change: .no, asOf: studioAt),
                    SettingsEntry(id: "telemetry.startup", section: "telemetry", title: "Startup time", help: "How often the engine starts in each time range.", kind: "toggle", value: .bool(false), change: .no, asOf: studioAt),
                    SettingsEntry(id: "telemetry.preview", section: "telemetry", title: "Show what would be sent", kind: "state", choicesFrom: "telemetry.preview", value: .text("Reporting is unavailable. Nothing is sent."), change: .no, asOf: studioAt),
                    SettingsEntry(
                        id: "computer.level", section: "levels", title: "Studio's level",
                        help: "What bots and agents on this environment may do without asking you.",
                        apps: ["moss", "moss-code"], kind: "choice", choices: settingsLevelChoices,
                        value: .text("automatic"), belongs: .computer, change: .confirm, asOf: studioAt),
                    SettingsEntry(
                        id: "coding.startLevel", section: "levels", title: "New coding sessions start at",
                        help: "Applies to new coding sessions on this environment. Existing sessions keep their own level.",
                        apps: ["moss-code"], kind: "choice", choices: codingStartChoices,
                        value: .text("ask-risky"), belongs: .computer, change: .confirm, asOf: studioAt),
                    SettingsEntry(
                        id: "computers.mode", section: "levels", title: "Where agents run",
                        help: "Attached: an agent works on one environment at a time. By folder: each command runs on the environment whose folder it names.",
                        apps: ["moss-code"], kind: "choice",
                        choices: [
                            SettingChoice(value: .text("attached"), title: "One environment at a time"),
                            SettingChoice(value: .text("by-folder"), title: "By folder"),
                        ],
                        value: .text("attached"), belongs: .person, change: .yes, asOf: studioAt),
                    SettingsEntry(id: "plugin:weather.units", section: "plugin:weather", title: "Units", kind: "choice",
                                  choices: [SettingChoice(value: .text("metric"), title: "Metric"), SettingChoice(value: .text("imperial"), title: "Imperial")],
                                  value: .text("metric"), belongs: .person, asOf: studioAt),
                    SettingsEntry(id: "plugin:weather.homeTown", section: "plugin:weather", title: "homeTown", kind: "text", value: .text("Lisbon"), belongs: .person, asOf: studioAt),
                    // It decides what the plugin reaches: the engine asks on its card.
                    SettingsEntry(id: "plugin:weather.severeOnly", section: "plugin:weather", title: "Severe weather only", help: "Asks the weather service for warnings alone.",
                                  kind: "toggle", value: .bool(false), belongs: .person, change: .no, asOf: studioAt),
                    SettingsEntry(id: "plugin:moss/voice.speakReplies", section: "plugin:moss/voice", title: "Speak replies", kind: "toggle", value: .bool(false), belongs: .person, asOf: studioAt),
                    SettingsEntry(
                        id: "bot:alpha.name", section: "bot:alpha", title: "Alpha: name",
                        apps: ["moss"], kind: "text", value: .text("Alpha"),
                        belongs: .bot("alpha"), change: .yes, asOf: studioAt),
                    trait("shape", "shape", "drop", ["ball", "drop", "dome", "bowl", "pill", "loaf", "tile", "peak", "gem", "cup"]),
                    trait("color", "colour", "coral", ["gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris", "ink"]),
                    trait("eyes", "eyes", "round", ["round", "tall", "dot", "calm", "capsule"]),
                    trait("temper", "temper", "steady", ["steady", "restless", "slow", "bright"]),
                    trait("speed", "speed", "standard", ["standard", "fast"]),
                    trait("effort", "effort", "default", ["default", "low", "high"]),
                    trait("material", "material", "flat", ["flat", "glow", "clay", "glass", "fold"]),
                    SettingsEntry(
                        id: "bot:alpha.visualAnswers", section: "bot:alpha", title: "Alpha: visual answers",
                        help: "Buttons, charts and forms in its replies.",
                        apps: ["moss"], kind: "toggle", value: .bool(true),
                        belongs: .bot("alpha"), change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "bot:alpha.ownWork", section: "bot:alpha", title: "Alpha: sets routines by itself",
                        help: "It sets a routine without being asked, for what is worth watching or doing again. Off: it sets one only when you ask, and those it made with no message from you wait.",
                        apps: ["moss"], kind: "toggle", value: .bool(true),
                        belongs: .bot("alpha"), change: .yes, asOf: studioAt),
                    SettingsEntry(
                        id: "bot:alpha.lan", section: "bot:alpha", title: "Alpha: local network",
                        help: "Its pages may open what is on your network, like a router or a printer, and this environment at its network address.",
                        apps: ["moss"], kind: "toggle", value: .bool(false),
                        belongs: .bot("alpha"), change: .yes, asOf: studioAt),
                ]
            ),
            SettingsComputerList(
                computer: "Laptop",
                device: "laptop0000000002",
                isSelf: false,
                online: false,
                asOf: laptopAt,
                entries: [
                    SettingsEntry(
                        id: "ui.appearance", section: "appearance", title: "Light or dark",
                        apps: ["moss", "moss-code"], kind: "choice",
                        choices: [
                            SettingChoice(value: .text("light"), title: "Light"),
                            SettingChoice(value: .text("dark"), title: "Dark"),
                            SettingChoice(value: .text("system"), title: "System"),
                        ],
                        value: .text("dark"), belongs: .computer, change: .yes, asOf: laptopAt),
                    SettingsEntry(
                        id: "computer.level", section: "levels", title: "Laptop's level",
                        help: "What bots and agents on this environment may do without asking you.",
                        apps: ["moss", "moss-code"], kind: "choice", choices: settingsLevelChoices,
                        value: .text("ask-risky"), belongs: .computer, change: .confirm, asOf: laptopAt),
                ]
            ),
        ]
    }

    // MARK: Second paired host (`-scenario multiHost`)

    public static let secondHostID = "workstation"
    public static let secondHostName = "Workstation"

    public static let secondHostBots: [Bot] = [
        Bot(id: "cedar", name: "Cedar", model: "anthropic/claude-sonnet", face: BotFaceSpec(color: "sage"), state: .idle, computer: secondHostName, mainSession: "s_cedar"),
        Bot(id: "rowan", name: "Rowan", model: "openai/gpt-5", face: nil, state: .idle, computer: secondHostName, mainSession: "s_rowan"),
    ]

    public static let secondHostSummaries: [BotSummary] = [
        BotSummary(id: "cedar", last: .init(text: "The nightly index finished on Workstation.", from: .bot, at: ago(180)), unread: true),
        BotSummary(id: "rowan", last: .init(text: "Ready on Workstation.", from: .bot, at: ago(4200)), unread: false),
    ]

    public static func secondHostConversation(for bot: String) -> [ChatMessage] {
        switch bot {
        case "cedar":
            return [
                ChatMessage(id: "cedar-1", role: .user, text: "How did the nightly index go?", at: ago(240)),
                ChatMessage(id: "cedar-2", role: .bot, text: "The nightly index finished on Workstation.", at: ago(180)),
            ]
        default:
            return [
                ChatMessage(id: "\(bot)-1", role: .bot, text: "Ready on Workstation.", at: ago(4200)),
            ]
        }
    }

    public static let secondHostSessions: [SessionRow] = [
        SessionRow(id: "w1", computer: secondHostName, title: "Bench the new index", status: .idle, startedAt: ago(3600), updatedAt: ago(120),
                   backend: "claude-code", model: "claude-sonnet", root: "home/Workstation/search", branch: "bench-index", changes: 2, level: "ask-risky"),
        SessionRow(id: "w2", computer: secondHostName, title: "Audit key rotation", status: .idle, startedAt: ago(14400), updatedAt: ago(1800),
                   backend: "codex", model: "gpt-5-codex", root: "home/Workstation/vault", level: "ask"),
    ]

    public static let secondHostNotices: [EngineNotice] = [
        EngineNotice(id: "wn1", text: "Workstation refreshed its relay list.", first: ago(900), at: ago(300)),
    ]

    public static let secondHostCards: [Card] = [
        Card(id: "card_work0001", kind: "tool", computer: secondHostName, session: "s_cedar", bot: "cedar", origin: "bot",
             issuedAt: ago(100), expiresAt: now + 500_000, hash: String(repeating: "f", count: 64),
             fields: [
                "title": .text("Restart the index on Workstation?"),
                "what": .text("Cedar wants to restart the search index service."),
                "computer": .text(secondHostName),
             ],
             options: [
                CardOption(id: "allow_once", kind: .approve, label: "Allow"),
                CardOption(id: "deny", kind: .deny, label: "Deny"),
             ]),
    ]

    public static var secondHostSettingsEnvironments: [SettingsComputerList] {
        let wsAt = ago(45)
        return [
            SettingsComputerList(
                computer: secondHostName,
                device: "workstation00001",
                isSelf: true,
                online: true,
                asOf: wsAt,
                entries: [
                    SettingsEntry(
                        id: "devices.main", section: "account", title: "Main environment",
                        help: "The environment that runs your bots when it's on.",
                        apps: ["moss", "moss-code"], kind: "state", value: .text(secondHostName),
                        belongs: .person, change: .no, asOf: wsAt),
                    SettingsEntry(
                        id: "model.default", section: "keys", title: "Default model",
                        help: "What a bot or a session with no model of its own runs on.",
                        apps: ["moss", "moss-code"], kind: "choice", choicesFrom: "models",
                        value: .text("anthropic/claude-sonnet"), belongs: .person, change: .yes, asOf: wsAt),
                    SettingsEntry(
                        id: "ui.appearance", section: "appearance", title: "Light or dark",
                        apps: ["moss", "moss-code"], kind: "choice",
                        choices: [
                            SettingChoice(value: .text("light"), title: "Light"),
                            SettingChoice(value: .text("dark"), title: "Dark"),
                            SettingChoice(value: .text("system"), title: "System"),
                        ],
                        value: .text("dark"), belongs: .computer, change: .yes, asOf: wsAt),
                    SettingsEntry(
                        id: "computer.level", section: "levels", title: "Workstation's level",
                        help: "What bots and agents on this environment may do without asking you.",
                        apps: ["moss", "moss-code"], kind: "choice", choices: settingsLevelChoices,
                        value: .text("ask-risky"), belongs: .computer, change: .confirm, asOf: wsAt),
                    SettingsEntry(
                        id: "bot:cedar.name", section: "bot:cedar", title: "Cedar: name",
                        apps: ["moss"], kind: "text", value: .text("Cedar"),
                        belongs: .bot("cedar"), change: .yes, asOf: wsAt),
                ]
            ),
        ]
    }
}
#endif
