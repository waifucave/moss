import Foundation
import OpenUI
import OpenUILang
import XCTest
@testable import MossPhoneKit

/// The desktop's programs (gallery/fixtures.ts and test/openui.test.tsx), word for word.
enum VisualFixtures {
    static let trip = """
    root = Card([header, table, chart, choose])
    header = CardHeader("Three weekends in May", "Forecast and prices for two")
    table = Table(["Weekend", "Sun", "Rain", "Price"], [["May 3", "6 h", "10%", 420], ["May 10", "4 h", "35%", 380], ["May 17", "7 h", "5%", 455]])
    chart = BarChart(["May 3", "May 10", "May 17"], [Series("Sun (h)", [6, 4, 7]), Series("Rain (%)", [10, 35, 5])], "Sun and rain")
    choose = Buttons([Button("Book May 3"), Button("Book May 17"), Button("Show more dates")])
    """

    static let form = """
    root = Card([title, form])
    title = CardHeader("Your booking")
    form = Form("booking", [name, guests, room, extras, nights], Buttons([Button("Book", null, "primary")]))
    name = FormControl("Name", Input("name", "Your name"))
    guests = FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two"), Option("3", "Three")], "How many?"))
    room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))
    extras = FormControl("Extras", CheckBoxGroup("extras", [Option("bfast", "Breakfast"), Option("park", "Parking")]))
    nights = FormControl("Nights", Slider("nights", 1, 7, 1))
    """

    static let tip = """
    $bill = 84
    $tip = 15
    root = Card([bill, tip, total, trend])
    bill = FormControl("Bill", Input("bill", "0", "number", $bill))
    tip = FormControl("Tip %", Slider("tip", 0, 30, 1, $tip))
    total = Stat("Each of two pays", @Round($bill * (1 + $tip / 100) / 2, 2))
    trend = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Lunch", [12, 14, 11, 16, 15]), Series("Dinner", [28, 31, 25, 36, 40])], "This week")
    """

    /// What the desktop shows as code.
    static let fallbacks = [
        #"root = Card([Map("Brittany")])"#,
        "just some words, no statements",
        "x = 1",
    ]
}

/// A reply's interface, the parts that need no drawing: how values become words, which blocks are drawn and which
/// stay code (judged as the desktop judges them, over the desktop's own spec), and the fence as Apple's parser hands it.
final class VisualAnswersTests: XCTestCase {
    func testWordsAreTheDesktops() {
        XCTAssertEqual(VisualWords.of(.string("Ann Lee")), "Ann Lee")
        XCTAssertEqual(VisualWords.of(.number(3)), "3")
        XCTAssertEqual(VisualWords.of(.number(48.3)), "48.3")
        XCTAssertEqual(VisualWords.of(.number(0.1 + 0.2)), "0.3")
        XCTAssertEqual(VisualWords.of(.number(1.0 / 3.0)), "0.333333333333")
        XCTAssertEqual(VisualWords.of(.number(-0.0)), "0")
        XCTAssertEqual(VisualWords.of(.number(.infinity)), "")
        XCTAssertEqual(VisualWords.of(.bool(true)), "true")
        XCTAssertEqual(VisualWords.of(.null), "")
        XCTAssertEqual(VisualWords.of(nil), "")
        XCTAssertEqual(VisualStrings.chart(.bar, title: "Q1", series: ["Sales", "Costs"], labels: ["Jan", "Feb"]),
                       "Bar chart: Q1. Series: Sales, Costs; labels Jan, Feb.")
        XCTAssertEqual(VisualStrings.chart(.line, title: nil, series: ["Steps"], labels: ["Mon"]),
                       "Line chart. Series Steps; labels Mon.")
    }

    /// The desktop's three programs that show as code, and its three gallery programs that draw, parsed over the
    /// desktop's spec with the verdict the phone uses. Each prints its root and error codes.
    @MainActor func testTheDesktopsProgramsAreJudgedAsTheDesktopJudgesThem() throws {
        let desktop = try OpenUILang.Library(json: LangText(VisualSpecTests.desktopSpecText()))
        func report(_ name: String, _ code: String) -> Bool {
            let result = desktop.parse(LangText(code))
            let verdict = VisualLibrary.verdict(result)
            print("VISUAL verdict \(name): root \(result.root?.typeName ?? "nil"), expression \(result.rootExpression == nil ? "nil" : "set"), errors \(result.meta.errors.map(\.code.rawValue)), drawn \(verdict)")
            return verdict
        }
        for (i, program) in VisualFixtures.fallbacks.enumerated() { XCTAssertFalse(report("fallback \(i + 1)", program), program) }
        XCTAssertTrue(report("TRIP", VisualFixtures.trip))
        XCTAssertTrue(report("FORM", VisualFixtures.form))
        XCTAssertTrue(report("TIP", VisualFixtures.tip))
    }

    @MainActor func testTheSizeBound() {
        func sized(_ n: Int) -> String {
            let head = #"root = Card([TextContent(""#, tail = #"")])"#
            return head + String(repeating: "x", count: n - head.utf16.count - tail.utf16.count) + tail
        }
        XCTAssertTrue(VisualLibrary.drawable(sized(VisualLibrary.maxBlock)))
        XCTAssertFalse(VisualLibrary.drawable(sized(VisualLibrary.maxBlock + 1)))
        XCTAssertFalse(VisualLibrary.drawable(#"root = Card([Map("Brittany")])"#))
        print("VISUAL bound: \(VisualLibrary.maxBlock) draws, \(VisualLibrary.maxBlock + 1) is code")
    }

    /// Apple's Markdown parser hands an `openui-lang` fence over with its exact tag and its newlines intact.
    func testTheFenceSurvivesAppleParser() throws {
        let reply = "Pick one:\n\n```openui-lang\n" + VisualFixtures.trip + "\n```\n\nThat's all."
        let blocks = Markdown.blocks(reply)
        let code = try XCTUnwrap(blocks.first { if case .code = $0.style { return true }; return false })
        XCTAssertEqual(code.style, .code(language: "openui-lang"))
        XCTAssertEqual(String(code.text.characters), VisualFixtures.trip)
        print("VISUAL fence: tag \(code.style), \(String(code.text.characters).split(separator: "\n").count) lines intact")
    }

    // MARK: Links, the gate and form lines (no drawing; the drawn presses are VisualAnswersUITests)

    private func plan(_ steps: [ActionStep]) -> OpenUIActionPlan { OpenUIActionPlan(ActionPlan(steps: steps)) {} }
    private func open(_ url: String) -> ActionStep { .openURL(LangText(url)) }
    private func say(_ text: String) -> ActionStep { .continueConversation(message: LangText(text), context: nil) }

    /// The desktop's safeLink, case by case: web links with a host and mail links open; nothing else does.
    func testWebLinksWithAHostAndMailLinksMayOpen() {
        XCTAssertEqual(VisualLinks.safe("https://example.com/docs")?.absoluteString, "https://example.com/docs")
        XCTAssertEqual(VisualLinks.safe(" http://example.com ")?.absoluteString, "http://example.com")
        XCTAssertEqual(VisualLinks.safe("mailto:ann@example.com")?.absoluteString, "mailto:ann@example.com")
        for bad in ["javascript:alert(1)", "file:///etc/hosts", "/relative", "relative/page", "//host/x", "https://", "https:///",
                    "data:text/html,x", "ftp://example.com/x", ""] {
            XCTAssertNil(VisualLinks.safe(bad), bad)
        }
    }

    func testAMailLinkOpensAndShowsItsAddress() {
        let to = VisualLinks.destination(plan([open("mailto:ann@example.com?subject=Booking")]), shown: "Write to us")
        XCTAssertEqual(to?.url.absoluteString, "mailto:ann@example.com?subject=Booking")
        XCTAssertEqual(to?.host, "ann@example.com")
        XCTAssertNil(VisualLinks.destination(plan([open("mailto:ann@example.com")]), shown: "ann@example.com")?.host, "the words already say it")
        XCTAssertEqual(VisualLinks.target(of: URL(string: "http://example.com:8080/x")!), "example.com:8080")
        print("VISUAL mail link: opens \(to?.url.absoluteString ?? "nil"), shows \(to?.host ?? "nil")")
    }

    @MainActor func testAJavascriptARelativeAndAHostlessLinkAreRefused() {
        for bad in ["javascript:alert(1)", "/coast", "https:"] {
            XCTAssertNil(VisualLinks.destination(plan([open(bad)]), shown: "Go"), bad)
        }
        let gate = VisualPressGate()
        var opened: [String] = []
        gate.open = { opened.append($0.absoluteString) }
        gate.press("Go") { gate.handle(.open(URL(string: "ftp://example.com/x")!)) }
        XCTAssertEqual(opened, [])
        gate.press("Mail") { gate.handle(.open(URL(string: "mailto:ann@example.com")!)) }
        XCTAssertEqual(opened, ["mailto:ann@example.com"], "a mail link opens")
    }

    /// Markdown's links keep the same rule.
    func testMarkdownLinksKeepTheSameRule() {
        XCTAssertTrue(Markdown.isOpenable(URL(string: "mailto:ann@example.com")!))
        XCTAssertTrue(Markdown.isOpenable(URL(string: "https://example.com/x")!))
        XCTAssertFalse(Markdown.isOpenable(URL(string: "javascript:alert(1)")!))
        XCTAssertFalse(Markdown.isOpenable(URL(string: "ftp://example.com/x")!))
        XCTAssertFalse(Markdown.isOpenable(URL(string: "/coast")!))
        XCTAssertEqual(Markdown.host(of: URL(string: "mailto:ann@example.com?subject=x")!), "ann@example.com")
        XCTAssertEqual(Markdown.host(of: URL(string: "https://user@Example.com:8443/x")!), "example.com:8443")
    }

    /// The desktop's host rows: Docs shows its host, example.org already says it, a bad link shows none, a row shows its own.
    func testAControlShowsTheHostItGoesTo() {
        XCTAssertEqual(VisualLinks.destination(plan([open("https://docs.example.com/start")]), shown: "Docs")?.host, "docs.example.com")
        XCTAssertEqual(VisualLinks.destination(plan([open("https://docs.example.com/start")]), shown: "Docs")?.url.absoluteString, "https://docs.example.com/start")
        let said = VisualLinks.destination(plan([open("https://example.org/")]), shown: "example.org")
        XCTAssertNotNil(said)
        XCTAssertNil(said?.host)
        XCTAssertNil(VisualLinks.destination(plan([open("javascript:alert(1)")]), shown: "Bad"))
        XCTAssertEqual(VisualLinks.destination(plan([open("https://guide.example.net/a")]), shown: "Guide")?.host, "guide.example.net")
        // The first link that may open is the one shown: a bad first is skipped for the next good one.
        XCTAssertEqual(VisualLinks.destination(plan([open("javascript:1"), open("https://d.example.com/"), open("https://e.example.com/")]), shown: "Skip bad")?.url.absoluteString, "https://d.example.com/")
        let unicode = VisualLinks.destination(plan([open("https://bücher.example/")]), shown: "Books")
        print("VISUAL unicode host: \(unicode?.host ?? "nil") (desktop: xn--bcher-kva.example)")
    }

    func testWhichPressesSend() {
        XCTAssertTrue(VisualLinks.sends(nil))
        XCTAssertTrue(VisualLinks.sends(plan([say("x")])))
        XCTAssertFalse(VisualLinks.sends(plan([open("https://a.example.com/")])))
        XCTAssertTrue(VisualLinks.opens(plan([open("https://a.example.com/"), say("x")])))
    }

    /// One press sends its armed words once, opens at most its first allowed link, and nothing acts outside a press.
    @MainActor func testTheGate() async {
        let gate = VisualPressGate()
        var sent: [String] = [], opened: [String] = []
        gate.send = { text in sent.append(text); return true }
        gate.open = { opened.append($0.absoluteString) }

        gate.handle(.send)                                   // no press: nothing
        gate.press("Both") {
            gate.handle(.open(URL(string: "https://f.example.com/")!))
            gate.handle(.send)
            gate.handle(.send)                               // the same press's second step: nothing more
            gate.handle(.open(URL(string: "https://g.example.com/")!))
        }
        await Task.yield(); await Task.yield()
        XCTAssertEqual(sent, ["Both"])
        XCTAssertEqual(opened, ["https://f.example.com/"])
        XCTAssertTrue(gate.sent)

        gate.press("Again") { gate.handle(.send) }           // waits: a send went
        await Task.yield()
        XCTAssertEqual(sent, ["Both"])
        gate.turnChanged()
        gate.press("Tuesday") { gate.handle(.send) }
        await Task.yield(); await Task.yield()
        XCTAssertEqual(sent, ["Both", "Tuesday"])

        let other = VisualPressGate()
        var got: [String] = []
        other.open = { got.append($0.absoluteString) }
        other.press("Bad") {
            other.handle(.open(URL(string: "javascript:alert(1)")!))
            other.handle(.open(URL(string: "file:///etc/hosts")!))
        }
        XCTAssertEqual(got, [])
        print("VISUAL gate: sent \(sent), opened \(opened)")
    }

    @MainActor func testARefusedSendLetsThePersonPressAgain() async {
        let gate = VisualPressGate()
        var tries = 0
        gate.send = { _ in tries += 1; return false }
        gate.press("Monday") { gate.handle(.send) }
        for _ in 0..<5 { await Task.yield() }
        XCTAssertFalse(gate.sent)
        gate.press("Monday") { gate.handle(.send) }
        for _ in 0..<5 { await Task.yield() }
        XCTAssertEqual(tries, 2)
    }

    /// The desktop's form messages: the filled form, and two buttons led by the pressed label with empty fields left out.
    @MainActor func testFormLines() {
        let form = VisualFormLines()
        form.buttons = 1
        form.set(2, label: "Room", words: "Sea view")
        form.set(0, label: "Name", words: "Ann Lee")
        form.set(1, label: "Guests", words: "Two")
        form.set(3, label: "Extras", words: "Breakfast, Parking")
        form.set(4, label: "Nights", words: "3")
        XCTAssertEqual(visualMessage(label: "Book", form: form), "Name: Ann Lee\nGuests: Two\nRoom: Sea view\nExtras: Breakfast, Parking\nNights: 3")

        let two = VisualFormLines()
        two.buttons = 2
        two.set(0, label: "City", words: "Brest")
        two.set(1, label: "Note", words: "")
        XCTAssertEqual(visualMessage(label: "Cancel", form: two), "Cancel\nCity: Brest")
        XCTAssertEqual(visualMessage(label: "Yes", form: nil), "Yes")
    }

    /// Text only: nothing in the OpenUI folder draws HTML or carries a colour literal.
    func testTheOpenUISourcesHoldNoHTMLAndNoColourLiteral() throws {
        var dir = URL(fileURLWithPath: #filePath)
        dir.deleteLastPathComponent(); dir.deleteLastPathComponent(); dir.deleteLastPathComponent()
        dir.appendPathComponent("Sources/MossPhoneKit/Views/OpenUI")
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
        XCTAssertGreaterThanOrEqual(files.count, 7)
        for file in files {
            let source = try String(contentsOf: dir.appendingPathComponent(file), encoding: .utf8)
            for banned in ["Color(red:", "Color(white:", "UIColor(red:", "UIColor(white:", "#colorLiteral", "Color(hex", "color(hex:",
                           "NSAttributedString", "WKWebView", "loadHTMLString", ".html"] {
                XCTAssertFalse(source.contains(banned), "\(file) holds \(banned)")
            }
        }
        print("VISUAL source scan: \(files.count) files, no HTML path, no colour literal")
    }

    // MARK: In the conversation

    /// A reply cut at its top-level blocks: prose, a block, prose; a fence in a list stays in its prose; a ts fence is code.
    func testSegments() {
        let reply = "Here it is:\n\n```openui-lang\nroot = Card([TextContent(\"inside\")])\n```\n\nThat's all.\n\n- a list\n\n  ```openui-lang\n  root = Card([])\n  ```\n\n```ts\nconst a = 1;\n```"
        let segments = Markdown.segments(Markdown.blocks(reply))
        let kinds = segments.map { segment -> String in
            switch segment {
            case .prose(let blocks): return "prose(\(blocks.count))"
            case .visual(let code, _): return "visual(\(code))"
            }
        }
        print("VISUAL segments: \(kinds)")
        XCTAssertEqual(kinds.count, 3)
        XCTAssertEqual(kinds[1], #"visual(root = Card([TextContent("inside")]))"#)
        guard case .prose(let after) = segments[2] else { return XCTFail("prose after the block") }
        XCTAssertTrue(after.contains { $0.style == .code(language: "ts") })
        XCTAssertEqual(Markdown.segments(Markdown.blocks("Just words.")).count, 1)
    }

    @MainActor func testAPressIsTheNextMessageAndLeavesTheComposerAlone() async {
        let c = FakeEngineClient(scenario: .visualReply)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: c, makeID: { "press-1" })
        await m.load()
        XCTAssertTrue(m.canPress)
        m.draft = "half a thought"
        let went = await m.sendPress("Book May 17")
        XCTAssertTrue(went)
        XCTAssertEqual(m.draft, "half a thought")
        let sent = await c.sent
        XCTAssertEqual(sent.map(\.text), ["Book May 17"])
        XCTAssertFalse(m.pressInFlight)
    }

    @MainActor func testAPressThatFailsSaysSoAndOneToADeletedBotIsRefused() async {
        let failing = FakeEngineClient(scenario: .sendFails)
        let m = ConversationModel(source: .bot(SampleData.bots[0]), client: failing)
        await m.load()
        let went = await m.sendPress("Monday")
        XCTAssertFalse(went)
        XCTAssertEqual(m.errorText, ConversationModel.pressNotSent)

        let c = FakeEngineClient(scenario: .visualReply)
        let gone = ConversationModel(source: .bot(SampleData.bots[0]), client: c)
        await gone.load()
        gone.apply(.botRemoved(id: SampleData.bots[0].id))
        XCTAssertFalse(gone.canPress)
        let refused = await gone.sendPress("Monday")
        XCTAssertFalse(refused)
        let sent = await c.sent
        XCTAssertTrue(sent.isEmpty)
    }

    /// The scenario's replies hold the desktop's programs, and each judged as the desktop judges it.
    @MainActor func testTheScenarioRepliesDrawOrFallBack() {
        let replies = SampleData.visualConversation(role: .bot).filter { $0.role == .bot }
        let verdicts = replies.flatMap { m in
            Markdown.segments(Markdown.blocks(m.text)).compactMap { seg -> Bool? in
                if case .visual(let code, _) = seg { return VisualLibrary.drawable(code) }
                return nil
            }
        }
        print("VISUAL scenario blocks drawn: \(verdicts)")
        XCTAssertEqual(verdicts, [true, true, true, false, true])
        XCTAssertEqual(SampleData.visualTrip, VisualFixtures.trip)
        XCTAssertEqual(SampleData.visualForm, VisualFixtures.form)
        XCTAssertEqual(SampleData.visualTip, VisualFixtures.tip)
    }

    @MainActor func testWhatAPressOfEachControlWouldSend() {
        let reply = "Pick one\n\n```openui-lang\nroot = Card([Buttons([Button(\"Monday\"), Button(\"Tuesday\")]), List([ListItem(\"May 3\", \"sun\")])])\n```"
        let drawn = VisualAnswers.drawnBlocks(in: "Reply: " + reply)
        XCTAssertEqual(drawn.count, 1)
        XCTAssertEqual(drawn.first.map(VisualAnswers.pressLabels(in:)), ["Monday", "Tuesday", "May 3"])
        XCTAssertEqual(VisualAnswers.drawnBlocks(in: "```openui-lang\nroot = Card([Map(\"x\")])\n```"), [])
    }
}
