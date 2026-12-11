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
}
