import SwiftUI
import XCTest
@testable import MossPhoneKit

/// The written line of a bot's steps on a clock of its own; the desktop's `step-line.test.ts` holds the same rows.
final class StepLineTests: XCTestCase {
    /// Plays steps that come at their times (ms) and looks when the line asks to be looked at: every line shown, with its time.
    private func play(_ steps: [(Double, String)], until: Double, calm: Bool = false) -> [(at: Double, shown: String)] {
        var out: [(at: Double, shown: String)] = []
        var line = StepLine.begin(steps[0].1, at: 0)
        var now = 0.0
        while now <= until {
            let look = line.look(now, step: steps.last { $0.0 <= now }!.1, calm: calm)
            line = look.line
            if out.last?.shown != look.shown { out.append((now, look.shown)) }
            let arrives = steps.first { $0.0 > now }?.0 ?? .infinity
            now = min(now + (look.next ?? .infinity), arrives)
        }
        return out
    }
    private func whole(_ shown: [(at: Double, shown: String)], _ steps: [(Double, String)]) -> [String] {
        shown.map(\.shown).filter { s in steps.contains { $0.1 == s } }
    }

    func testAChatWithCookEachStepIsWrittenStandsIsDeletedAndTheNextIsWritten() {
        let steps = [(0.0, "Thinking"), (1700.0, "Listing OpenCode's models"), (5000.0, "Starting OpenCode")]
        let r = play(steps, until: 9000)
        XCTAssertEqual(whole(r, steps), steps.map(\.1))
        XCTAssertTrue(r.allSatisfy { x in steps.contains { $0.1.hasPrefix(x.shown) } || x.shown.isEmpty })
        XCTAssertEqual(r.filter { $0.shown.isEmpty }.count, 3)
    }

    func testThirtyChangesASecondAtMostAndNothingIsDueWhileALineStands() {
        let r = play([(0, "Thinking"), (3000, "Checking the environments")], until: 6000)
        for (a, b) in zip(r, r.dropFirst()) { XCTAssertGreaterThanOrEqual(b.at - a.at, StepLine.Timing.frame - 0.001) }
        XCTAssertNil(StepLine.standing("Thinking", at: 0).look(60_000, step: "Thinking").next)
    }

    func testAFinishedLineStandsAtLeastItsHold() throws {
        let r = play([(0, "Thinking"), (50, "Searching the web")], until: 3000)
        let at = try XCTUnwrap(r.firstIndex { $0.shown == "Thinking" })
        XCTAssertGreaterThanOrEqual(r[at + 1].at - r[at].at, StepLine.Timing.hold)
    }

    func testOfFiveStepsWithinASecondTheLastIsShown() {
        let steps = [(0.0, "Thinking"), (200.0, "Reading a page"), (400.0, "Looking for files"), (600.0, "Running commands"), (700.0, "Starting OpenCode")]
        XCTAssertEqual(whole(play(steps, until: 4000), steps), ["Thinking", "Starting OpenCode"])
    }

    func testAStepThatComesWhileAnotherIsDeletedIsTheNextOneWritten() {
        let steps = [(0.0, "Checking the environments"), (2000.0, "Reading a page"), (2100.0, "Starting OpenCode")]
        XCTAssertEqual(whole(play(steps, until: 5000), steps), ["Checking the environments", "Starting OpenCode"])
    }

    func testWithReducedMotionTheWordsChangeWhole() {
        XCTAssertEqual(play([(0, "Thinking"), (2000, "Starting OpenCode")], until: 4000, calm: true).map(\.shown), ["Thinking", "Starting OpenCode"])
    }

    @MainActor func testTheBubbleIsOneLineHighWhateverTheStepSays() {
        func height(_ shown: String) -> CGFloat {
            UIHostingController(rootView: StepWords(shown: shown, accent: "gold")).sizeThatFits(in: CGSize(width: 280, height: 400)).height
        }
        XCTAssertGreaterThan(height(""), 0)
        for shown in ["", "T", "Thinking", "Comparing every train and every flight between two towns"] { XCTAssertEqual(height(shown), height("Thinking"), accuracy: 0.5, shown) }
    }

    /// The answer stands instead of the line at once, in whatever part of a step it comes; work after it has its line again.
    @MainActor func testTheAnswerTakesTheLinesPlaceAtOnce() {
        let bot = SampleData.bots[0]
        let model = ConversationModel(source: .bot(bot), client: FakeEngineClient(scenario: .idle))
        model.apply(.statusLine(subject: bot.mainSession, line: "Alpha is thinking"))
        XCTAssertEqual(model.stepLine, "Thinking")
        model.apply(.turnStep(subject: bot.mainSession, text: "Starting OpenCode"))
        model.apply(.turnStep(subject: "another", text: "Reading a page"))
        XCTAssertEqual(model.stepLine, "Starting OpenCode")
        model.apply(.message(subject: bot.mainSession, ChatMessage(id: "a1", role: .bot, text: "It is running.", at: 5)))
        XCTAssertNil(model.stepLine)
        model.apply(.turnStep(subject: bot.mainSession, text: nil))
        XCTAssertNil(model.stepLine)
        model.apply(.turnStep(subject: bot.mainSession, text: "Checking the environments"))
        XCTAssertEqual(model.stepLine, "Checking the environments")
        model.apply(.statusLine(subject: bot.mainSession, line: nil))
        model.apply(.statusLine(subject: bot.mainSession, line: "Alpha is thinking"))
        XCTAssertEqual(model.stepLine, "Thinking")
    }

    @MainActor func testACodingSessionHasNoSuchLine() {
        let session = SampleData.sessions[0]
        let model = ConversationModel(source: .session(session), client: FakeEngineClient(scenario: .idle))
        model.apply(.statusLine(subject: session.id, line: "Working"))
        XCTAssertNil(model.stepLine)
    }
}
