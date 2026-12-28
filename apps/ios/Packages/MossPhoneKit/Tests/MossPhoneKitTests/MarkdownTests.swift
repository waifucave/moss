import XCTest
@testable import MossPhoneKit

/// A reply as Markdown: each block kind, the inline styles, links, a code fence (also cut off mid-stream), and no HTML.
final class MarkdownTests: XCTestCase {
    private func text(_ b: MarkdownBlock) -> String { String(b.text.characters) }

    func testOneReaderFailureKeepsTheOriginalAndTheNextWordsAreReadAgain() {
        let source = "**North**\n$y$ and <b>west</b>"
        var calls = 0
        let first = Markdown.cachedBlocks(source) { _ in
            calls += 1
            throw CocoaError(.fileReadCorruptFile)
        }
        XCTAssertEqual(calls, 1)
        XCTAssertEqual(first.map(text), [source])
        XCTAssertEqual(Markdown.plainText(Markdown.cachedBlocks(source)), source)
        let more = Markdown.cachedBlocks(source + " tomorrow")
        XCTAssertTrue(Markdown.plainText(more).hasPrefix("North"))
        XCTAssertTrue(Markdown.plainText(more).hasSuffix("tomorrow"))
        XCTAssertEqual(Markdown.plainText(Markdown.blocks("**South**")), "South")
    }

    func testIncompleteTableMeasurementsHaveNoColumnToIndex() {
        XCTAssertTrue(BotTableWords.widths(natural: [], word: [], numbers: [], room: -1, letter: 8).isEmpty)
        XCTAssertTrue(BotTableWords.widths(natural: [30], word: [], numbers: [false], room: 20, letter: 8).isEmpty)
        XCTAssertEqual(BotTableWords.gap([], room: 20, edge: 2, gaps: [], seen: 1), 0)
    }

    func testEachBlockKind() {
        let src = """
        # Title

        Plain words.

        - one
        - two

        1. first
        2. second

        > quoted

        ```swift
        let x = 1
        let y = 2
        ```
        """
        let blocks = Markdown.blocks(src)
        XCTAssertEqual(blocks.map(text), ["Title", "Plain words.", "one", "two", "first", "second", "quoted", "let x = 1\nlet y = 2"])
        XCTAssertEqual(blocks[0].style, .heading(1))
        XCTAssertEqual(blocks[1].style, .paragraph)
        XCTAssertEqual(blocks[2].marker, "\u{2022}"); XCTAssertEqual(blocks[2].listDepth, 1)
        XCTAssertEqual(blocks[3].marker, "\u{2022}")
        XCTAssertEqual(blocks[4].marker, "1."); XCTAssertEqual(blocks[5].marker, "2.")
        XCTAssertEqual(blocks[6].quoteDepth, 1); XCTAssertNil(blocks[6].marker)
        XCTAssertEqual(blocks[7].style, .code(language: "swift"))
        XCTAssertEqual(blocks.map(\.id), Array(blocks.indices))
    }

    func testHeadingLevels() {
        let blocks = Markdown.blocks("## Two\n\n### Three")
        XCTAssertEqual(blocks.map(\.style), [.heading(2), .heading(3)])
    }

    func testInlineStylesAndLinks() throws {
        let blocks = Markdown.blocks("Some **bold**, *italic*, `code` and [a link](https://example.com/x).")
        XCTAssertEqual(blocks.count, 1)
        let runs = Array(blocks[0].text.runs)
        func run(_ word: String) -> AttributedString.Runs.Run? { runs.first { String(blocks[0].text[$0.range].characters) == word } }
        XCTAssertTrue(run("bold")?.inlinePresentationIntent?.contains(.stronglyEmphasized) ?? false)
        XCTAssertTrue(run("italic")?.inlinePresentationIntent?.contains(.emphasized) ?? false)
        XCTAssertTrue(run("code")?.inlinePresentationIntent?.contains(.code) ?? false)
        XCTAssertEqual(run("a link")?.link, URL(string: "https://example.com/x"))
    }

    func testABareAddressIsLinkedAndOtherSchemesAreNot() {
        let blocks = Markdown.blocks("See https://example.com/notes and [odd](javascript:alert(1)) there.")
        let links = blocks[0].text.runs.compactMap(\.link)
        XCTAssertEqual(links, [URL(string: "https://example.com/notes")])
    }

    func testALinkIsUnderlinedAndPlainWordsAreNot() {
        let blocks = Markdown.blocks("Read [the notes](https://example.com/notes) or https://example.com/b today.")
        let runs = Array(blocks[0].text.runs)
        XCTAssertEqual(runs.filter { $0.link != nil }.count, 2, "both links")
        XCTAssertTrue(runs.filter { $0.link != nil }.allSatisfy { $0.underlineStyle == .single }, "a link is set apart by an underline")
        XCTAssertTrue(runs.filter { $0.link == nil }.allSatisfy { $0.underlineStyle == nil }, "other words are not underlined")
    }

    func testACodeFenceKeepsItsWordsAndAnyLanguageIsOnlyAName() {
        let blocks = Markdown.blocks("```openui\nroot = Stack([])\n**not bold**\n```")
        XCTAssertEqual(blocks.count, 1)
        XCTAssertEqual(blocks[0].style, .code(language: "openui"))
        XCTAssertEqual(text(blocks[0]), "root = Stack([])\n**not bold**")
        XCTAssertTrue(blocks[0].text.runs.allSatisfy { $0.link == nil })
    }

    func testAnUnterminatedFenceMidStreamIsCodeToTheEnd() {
        let blocks = Markdown.blocks("Here it is:\n\n```python\nprint(1)\nprint(")
        XCTAssertEqual(blocks.map(\.style), [.paragraph, .code(language: "python")])
        XCTAssertEqual(text(blocks[1]), "print(1)\nprint(")
    }

    func testNoHTMLIsInterpreted() {
        let blocks = Markdown.blocks("<b>raw</b> and <i>html</i> <script>x()</script>")
        // The tags are kept as the characters they are.
        let all = blocks.map(text).joined(separator: "\n")
        XCTAssertTrue(all.contains("<b>"), all)
        XCTAssertTrue(all.contains("</i>"), all)
        for b in blocks {
            for r in b.text.runs {
                XCTAssertFalse(r.inlinePresentationIntent?.contains(.stronglyEmphasized) ?? false)
                XCTAssertFalse(r.inlinePresentationIntent?.contains(.emphasized) ?? false)
            }
        }
    }

    func testAnEmptyReplyHasNoBlocks() {
        XCTAssertTrue(Markdown.blocks("").isEmpty)
    }
}

extension MarkdownTests {
    func testOnlyTheWebAndMailOpenInBareAddressesToo() {
        // Anything the detector finds that isn't http, https or mailto stays words.
        for bad in ["file:///etc/hosts", "ftp://example.com/x", "myapp://open/thing", "tel:5551234"] {
            let links = Markdown.blocks("see \(bad) now").flatMap { $0.text.runs.compactMap(\.link) }
            XCTAssertTrue(links.isEmpty, "\(bad) is no link")
        }
        let reply = Linked.attributed("write to a@example.com or see https://example.com/x")
        XCTAssertEqual(reply.runs.compactMap(\.link).map(\.absoluteString).sorted(), ["https://example.com/x", "mailto:a@example.com"])
        XCTAssertTrue(Markdown.isOpenable(URL(string: "HTTPS://example.com")!))
        XCTAssertFalse(Markdown.isOpenable(URL(string: "file:///x")!))
        XCTAssertFalse(Markdown.isOpenable(URL(string: "foo://bar")!))
    }

    func testALinkShowsItsWordsAlone() {
        // The owner, 2026-12-23: a link shows its words alone on every surface. (The host stood after the words.)
        let b = Markdown.blocks("[https://bank.com](https://evil.example/login) and [the notes](https://example.com/n)")
        XCTAssertEqual(text(b[0]), "https://bank.com and the notes")
        XCTAssertEqual(text(Markdown.blocks("[example.com](https://example.com/a)")[0]), "example.com")
        XCTAssertEqual(text(Markdown.blocks("[https://example.com/a](https://example.com/a)")[0]), "https://example.com/a")
        XCTAssertEqual(text(Markdown.blocks("see https://example.com/a")[0]), "see https://example.com/a")
        // Where it goes stays the link's.
        let runs = Markdown.blocks("[bank](https://evil.example)")[0].text.runs
        XCTAssertEqual(runs.compactMap(\.link), [URL(string: "https://evil.example")])
    }

    func testALongReplyIsPlainTextWithItsAddressesLinked() {
        let long = String(repeating: "word ", count: Markdown.maxChars / 5) + "**not bold** https://example.com/end"
        let b = Markdown.blocks(long)
        XCTAssertEqual(b.count, 1)
        XCTAssertTrue(text(b[0]).contains("**not bold**"))
        XCTAssertEqual(b[0].text.runs.compactMap(\.link), [URL(string: "https://example.com/end")])
        // Nested far past what is drawn as structure: plain too.
        let deep = String(repeating: ">", count: 200) + " tail"
        XCTAssertEqual(Markdown.blocks(deep).map(text), [deep])
    }

    func testTheSameTextIsParsedOnce() {
        let a = Markdown.cachedBlocks("Some **cached** words")
        XCTAssertEqual(a, Markdown.cachedBlocks("Some **cached** words"))
        XCTAssertEqual(a.map(text), ["Some cached words"])
    }

    func testVoiceOverReadsTheRenderedWords() {
        let blocks = Markdown.blocks("## Title\n\n**bold** and [a link](https://example.com/x)\n\n- one\n- two\n\n1. first")
        let said = Markdown.plainText(blocks)
        XCTAssertEqual(said, "Title\nbold and a link\n\u{2022} one\n\u{2022} two\n1. first")
        XCTAssertFalse(said.contains("**") || said.contains("]("))
    }
}

final class AgentReportTests: XCTestCase {
    func testTheTitleNamesTheAgentAndHowItEnded() {
        XCTAssertEqual(AgentReport.title(backend: "codex", end: .finished), "Codex finished")
        XCTAssertEqual(AgentReport.title(backend: "claude-code", end: .signIn), "Claude Code needs sign-in")
        XCTAssertEqual(AgentReport.title(backend: "codex", end: .stopped), "Codex was stopped")
        XCTAssertEqual(AgentReport.title(backend: "codex", end: .crashed), "Codex crashed")
        XCTAssertEqual(AgentReport.title(backend: "codex", end: .declined), "Codex declined (the model refused)")
        XCTAssertEqual(AgentReport.title(backend: "codex", end: .stalled), "Codex stopped making progress")
        XCTAssertEqual(AgentReport.title(backend: "codex", end: .failed), "Codex failed")
        XCTAssertEqual(AgentReport.title(backend: "codex", end: nil), "Codex")
        XCTAssertEqual(AgentReport.title(backend: nil, end: .finished), "Agent finished")
    }
    func testAnEndNobodyKnowsIsEndedNeverFinished() {
        XCTAssertEqual(AgentEnd(reason: "a-new-end"), .ended)
        XCTAssertEqual(AgentEnd(reason: nil), .ended)
        XCTAssertEqual(AgentReport.title(backend: "codex", end: AgentEnd(reason: "a-new-end")), "Codex ended")
        XCTAssertEqual(["end_turn", "stopped", "cancelled", "refusal", "stalled", "sign-in", "crashed", "error"].map(AgentEnd.init(reason:)),
                       [.finished, .stopped, .stopped, .declined, .stalled, .signIn, .crashed, .failed])
    }
    func testAFinishWithoutWordsIsTheTitleAloneAsANote() {
        for blank in ["", "  ", "\n"] {
            let m = AgentReport.finished(id: "s#9", backend: "codex", end: .finished, text: blank, at: 5)
            XCTAssertEqual(m.role, .note)
            XCTAssertEqual(m.text, "Codex finished")
            XCTAssertNil(m.title)
            XCTAssertEqual(m.id, "s#9")
        }
    }
    func testAFinishWithWordsIsTheTitleThenTheReportAsTheAgentsReply() {
        let m = AgentReport.finished(id: "s#9", backend: "codex", end: .crashed, text: "Out of memory.", at: 5)
        XCTAssertEqual(m.role, .agent)
        XCTAssertEqual(m.text, "Out of memory.")
        XCTAssertEqual(m.title, "Codex crashed")
    }
    func testAnAgentMessageTakesTheBackendOfItsAgentsEndOnTheSamePage() {
        let said = AgentReport.message(id: "a", backend: nil, text: "Working.", at: 1, agent: "s_a")!
        XCTAssertEqual(said.title, "Agent")
        let end = AgentReport.finished(id: "b", backend: "codex", end: .finished, text: "Done.", at: 2, agent: "s_a")
        let other = AgentReport.message(id: "c", backend: nil, text: "Hi.", at: 3, agent: "s_other")!
        XCTAssertEqual(AgentReport.named([said, end, other]).map(\.title), ["Codex", "Codex finished", "Agent"])
        XCTAssertEqual(AgentReport.named([said, other]), [said, other])
    }
    func testAnAgentMessageHasANameAndNoEnd() {
        let m = AgentReport.message(id: "s#8", backend: "codex", text: "Tests pass.", at: 5)
        XCTAssertEqual(m?.role, .agent)
        XCTAssertEqual(m?.title, "Codex")
        XCTAssertNil(AgentReport.message(id: "s#8", backend: "codex", text: "", at: 5), "no words: nothing to draw, and never a finish")
    }
}

final class ModelGroupTests: XCTestCase {
    private let gpt = ModelChoice(id: "gpt-5", name: "GPT-5", efforts: ["low"])
    private let fast = ModelChoice(id: "gpt-5-fast", name: "GPT-5 Fast", efforts: ["low"], variantOf: ModelVariant(model: "gpt-5", label: "fast"))
    private let kimi = ModelChoice(id: "kimi", name: "Kimi")
    private let orphan = ModelChoice(id: "x-turbo", name: "X", variantOf: ModelVariant(model: "x-missing", label: "turbo"))

    func testEachBaseIsShownOnceWithItsModes() {
        let groups = ModelGroup.groups([gpt, kimi, fast])
        XCTAssertEqual(groups.map(\.id), ["gpt-5", "kimi"])
        XCTAssertEqual(groups[0].modes.map(\.id), ["gpt-5-fast"])
        XCTAssertEqual(groups[0].speeds.map(\.label), ["Standard", "Fast"])
        XCTAssertFalse(groups[1].hasModes)
    }
    func testAModeIsFoundByItsFieldNeverItsName() {
        // A name that says "Fast" with no variantOf is a model of its own.
        let plain = ModelChoice(id: "gpt-5-fast", name: "GPT-5 Fast")
        XCTAssertEqual(ModelGroup.groups([gpt, plain]).map(\.id), ["gpt-5", "gpt-5-fast"])
    }
    func testAModeSelectsInsideItsBase() {
        let groups = ModelGroup.groups([gpt, fast])
        XCTAssertEqual(ModelGroup.group(of: "gpt-5-fast", in: groups)?.id, "gpt-5")
        XCTAssertEqual(groups[0].speed(of: "gpt-5-fast"), "Fast")
        XCTAssertEqual(groups[0].speed(of: "gpt-5"), "Standard")
        XCTAssertNil(groups[0].speed(of: "kimi"))
        XCTAssertEqual(ModelGroup.summary(of: "gpt-5-fast", in: [gpt, fast]), "GPT-5 \u{00B7} Fast")
        XCTAssertEqual(ModelGroup.summary(of: "gpt-5", in: [gpt, fast]), "GPT-5")
    }
    func testAModeWhoseBaseIsNotListedIsARowOfItsOwn() {
        let groups = ModelGroup.groups([kimi, orphan])
        XCTAssertEqual(groups.map(\.id), ["kimi", "x-turbo"])
        XCTAssertFalse(groups[1].hasModes)
        XCTAssertEqual(groups[1].title, "X \u{00B7} Turbo")
        XCTAssertEqual(ModelGroup.group(of: "x-turbo", in: groups)?.id, "x-turbo")
        // A name that already says the label isn't doubled.
        XCTAssertEqual(ModelGroup.groups([ModelChoice(id: "a", name: "A Fast", variantOf: ModelVariant(model: "gone", label: "fast"))])[0].title, "A Fast")
    }
    func testAModelThatEndsSoonSaysTheDayInItsRow() {
        let groups = ModelGroup.groups([ModelChoice(id: "a", name: "A", endsOn: "2027-02-18"), kimi, ModelOption(id: "b", name: "B", endsOn: "soon").choice])
        XCTAssertTrue(groups[0].row.hasPrefix("A \u{00B7} ends ") && groups[0].row.contains("18"), groups[0].row)
        XCTAssertEqual(groups.map(\.title), ["A", "Kimi", "B"])
        XCTAssertEqual(groups[1...].map(\.row), ["Kimi", "B"])
    }
    func testTheNewSessionPickerGroupsTheSameWay() {
        let options = [ModelOption(id: "gpt-5", name: "GPT-5"), ModelOption(id: "gpt-5-fast", name: "GPT-5 Fast", variantOf: ModelVariant(model: "gpt-5", label: "fast"))]
        let groups = ModelGroup.groups(options.map(\.choice))
        XCTAssertEqual(groups.map(\.id), ["gpt-5"])
        XCTAssertEqual(groups[0].speeds.map(\.label), ["Standard", "Fast"])
    }
    func testChoosingAModeNamesTheModesOwnRow() {
        let groups = ModelGroup.groups([gpt, fast])
        XCTAssertEqual(groups[0].speeds.map(\.choice.id), ["gpt-5", "gpt-5-fast"])
        XCTAssertEqual(groups[0].speeds[1].choice.efforts, ["low"])
    }
}
