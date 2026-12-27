import Foundation
import XCTest
@testable import MossPhoneKit

/// A bot's command that waited for the person, read in the person's own words (the structured `approval` of a `note`).
final class CommandApprovalTests: XCTestCase {
    private func said(_ o: CommandApproval.Outcome, exit: Int? = nil, by: String? = nil, who: String? = "Alpha") -> String? {
        CommandApproval(outcome: o, exitCode: exit, stoppedBy: by).sentence(who: who)
    }

    func testEveryOutcomeHasItsSentence() {
        XCTAssertEqual(said(.running), "You allowed this command; it is running.")
        XCTAssertEqual(said(.allowed), "You allowed this command; Alpha will run it.")
        XCTAssertEqual(said(.declined), "You declined this command.")
        XCTAssertEqual(said(.finished, exit: 0), "The command you allowed finished.")
        XCTAssertEqual(said(.stopped, by: "pause"), "The command you allowed was stopped when the bots were paused.")
        XCTAssertEqual(said(.stopped, by: "bot"), "Alpha stopped the command you allowed.")
        XCTAssertEqual(said(.timedOut), "The command you allowed ran past its time limit and was ended.")
        XCTAssertEqual(said(.cutOff), "The command you allowed was cut off before it finished.")
        XCTAssertEqual(said(.notRun), "The command you allowed didn't run.")
        XCTAssertEqual(said(.lapsed), "The approval lapsed; the command didn't run.")
    }

    func testFinishedSaysItsExit() {
        XCTAssertEqual(said(.finished, exit: 2), "The command you allowed finished with exit 2.")
        XCTAssertEqual(said(.finished, exit: -1), "The command you allowed finished with exit -1.")
        XCTAssertEqual(said(.finished), "The command you allowed finished with exit unknown.")
    }

    func testBothStopKindsAndTheBotWhenItsNameIsUnknown() {
        XCTAssertEqual(said(.stopped, by: "pause", who: nil), "The command you allowed was stopped when the bots were paused.")
        XCTAssertEqual(said(.stopped, by: "bot", who: nil), "The bot stopped the command you allowed.")
        XCTAssertEqual(said(.stopped, by: nil, who: nil), "The bot stopped the command you allowed.")
        XCTAssertEqual(said(.stopped, by: "other", who: "luna"), "Luna stopped the command you allowed.")
        XCTAssertEqual(said(.allowed, who: nil), "You allowed this command; the bot will run it.")
        XCTAssertEqual(said(.allowed, who: ""), "You allowed this command; the bot will run it.")
        XCTAssertEqual(said(.allowed, who: "  "), "You allowed this command; the bot will run it.")
    }

    func testAnOutcomeThePhoneDoesNotKnowHasNoSentence() {
        XCTAssertNil(said(.other("exploded")))
    }

    func testTheCommandIsItsFirstLineShortenedAt120() {
        XCTAssertEqual(CommandApproval(outcome: .allowed, command: "ls -la\nrm -rf x").commandLine, "ls -la")
        XCTAssertEqual(CommandApproval(outcome: .allowed, command: "  echo\u{1}hi\tthere \u{7f}").commandLine, "echo hi there")
        XCTAssertNil(CommandApproval(outcome: .allowed, command: "").commandLine)
        // A run of control characters is one space, as on the desktop; a real space beside it stays.
        XCTAssertEqual(CommandApproval(outcome: .allowed, command: "echo a\t\tb").commandLine, "echo a b")
        XCTAssertEqual(CommandApproval(outcome: .allowed, command: "a\u{1}\t\u{7f}\rb").commandLine, "a b")
        XCTAssertEqual(CommandApproval(outcome: .allowed, command: "a \t b").commandLine, "a   b")
        XCTAssertNil(CommandApproval(outcome: .allowed, command: " \u{1} ").commandLine)
        let exactly = String(repeating: "a", count: 120)
        XCTAssertEqual(CommandApproval(outcome: .allowed, command: exactly).commandLine, exactly)
        let long = String(repeating: "b", count: 121)
        let cut = CommandApproval(outcome: .allowed, command: long).commandLine
        XCTAssertEqual(cut, String(repeating: "b", count: 119) + "…")
        XCTAssertEqual(cut?.utf16.count, 120)
    }

    func testANoteWithoutApprovalIsUnchanged() {
        let m = ChatMessage(id: "n", role: .note, text: "Forecast: Rain after 4 pm.", at: 1)
        XCTAssertNil(m.approval)
        XCTAssertEqual(m.text, "Forecast: Rain after 4 pm.")
    }

    func testTheFakeScenarioHoldsFourApprovalNotes() {
        let notes = SampleData.approvalConversation().compactMap(\.approval)
        XCTAssertEqual(notes.map { $0.sentence(who: "Alpha") }, [
            "You allowed this command; Alpha will run it.", "The command you allowed finished.",
            "The command you allowed finished with exit 2.", "You declined this command.",
        ])
    }

    /// Every outcome must still be referenced by approvalNote with matching English and Japanese sentences.
    func testEachSentenceIsInTheDesktopsWords() throws {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { url.deleteLastPathComponent() }  // …/apps/ios/Packages/MossPhoneKit/Tests/MossPhoneKitTests/<file>
        let words = try DesktopWords(root: url)
        url.appendPathComponent("apps/moss/src/main/engine.ts")
        guard FileManager.default.fileExists(atPath: url.path) else { XCTFail("APPROVAL the desktop's engine.ts is missing at \(url.path)"); return }
        let whole = try String(contentsOf: url, encoding: .utf8)
        // Only approvalNote()'s own body: from its `export function` line to the closing brace at the line's start.
        guard let start = whole.range(of: "export function approvalNote"), let end = whole.range(of: "\n}\n", range: start.upperBound..<whole.endIndex) else {
            XCTFail("APPROVAL approvalNote() was not found in engine.ts"); return
        }
        let desktop = String(whole[start.lowerBound..<end.upperBound])
        XCTAssertEqual(CommandApproval.Words.all.count, 11)
        let names = ["running", "allowed", "declined", "finished", "exit", "pause", "stopped", "timedOut", "cutOff", "notRun", "lapsed"]
        XCTAssertEqual(names.count, CommandApproval.Words.all.count)
        for (key, template) in zip(names, CommandApproval.Words.all) {
            let id = "moss.bots.report.\(key)"
            XCTAssertTrue(desktop.contains("windowText(\"\(id)\""), "APPROVAL \(id) is not in approvalNote()")
            try words.check(id, template)
            print("APPROVAL parity ok: \(template)")
        }
    }
}
