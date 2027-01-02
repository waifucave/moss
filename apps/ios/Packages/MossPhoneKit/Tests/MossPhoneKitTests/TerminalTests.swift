import XCTest
@testable import MossPhoneKit

/// The terminal's keys as bytes, what is typed in its order, and the screen a full-screen program draws.
@MainActor
final class TerminalTests: XCTestCase {
    func testKeysAreTheDesktopsBytes() {
        // apps/desktop/src/main/terminal-input.ts, `SPECIAL`.
        let table: [(TerminalKey, String)] = [
            (.enter, "\r"), (.backspace, "\u{7f}"), (.tab, "\t"), (.escape, "\u{1b}"),
            (.up, "\u{1b}[A"), (.down, "\u{1b}[B"), (.right, "\u{1b}[C"), (.left, "\u{1b}[D"),
            (.home, "\u{1b}[H"), (.end, "\u{1b}[F"), (.insert, "\u{1b}[2~"), (.delete, "\u{1b}[3~"), (.pageUp, "\u{1b}[5~"), (.pageDown, "\u{1b}[6~"),
            (.function(1), "\u{1b}OP"), (.function(4), "\u{1b}OS"), (.function(5), "\u{1b}[15~"), (.function(12), "\u{1b}[24~"),
        ]
        for (key, bytes) in table { XCTAssertEqual(key.bytes(), bytes, "\(key)") }
        XCTAssertEqual(TerminalKey.tab.bytes(.shift), "\u{1b}[Z")
        XCTAssertEqual(TerminalKey.up.bytes(application: true), "\u{1b}OA")
        XCTAssertEqual(TerminalKey.right.bytes(.control), "\u{1b}[1;5C")
        XCTAssertEqual(TerminalKey.enter.bytes(.option), "\u{1b}\r")
        XCTAssertEqual(TerminalKey.bytes("c", .control), "\u{3}")
        XCTAssertEqual(TerminalKey.bytes("C", .control), "\u{3}")
        XCTAssertEqual(TerminalKey.bytes("[", .control), "\u{1b}")
        XCTAssertEqual(TerminalKey.bytes(" ", .control), "\u{0}")
        XCTAssertEqual(TerminalKey.bytes("b", .option), "\u{1b}b")
        XCTAssertEqual(TerminalKey.bytes("\n", []), "\r")
        XCTAssertEqual(TerminalKey.bytes("日本", []), "日本")
    }

    func testAnAttachedKeyIsTheProgramsAndShortcutsStayTheSystems() {
        typealias Keys = TerminalKeyboard.Keys
        XCTAssertEqual(Keys.act(.keyboardEscape, [], letters: "", plain: ""), .key(.escape, []))
        XCTAssertEqual(Keys.act(.keyboardTab, .shift, letters: "\t", plain: "\t"), .key(.tab, .shift))
        XCTAssertEqual(Keys.act(.keyboardC, .control, letters: "\u{3}", plain: "c"), .letters("c", .control))
        XCTAssertEqual(Keys.act(.keyboardF10, [], letters: "", plain: ""), .key(.function(10), []))
        XCTAssertEqual(Keys.act(.keyboardF6, [], letters: "", plain: ""), .leave)
        // Option with a letter goes after an Escape; where it writes a sign of its own, it is that sign.
        XCTAssertEqual(Keys.act(.keyboardF, .alternate, letters: "ƒ", plain: "f"), .letters("f", .option))
        XCTAssertEqual(Keys.act(.keyboardL, .alternate, letters: "@", plain: "l"), .letters("@", []))
        XCTAssertEqual(Keys.act(.keyboardReturnOrEnter, [], letters: "\r", plain: "\r"), .key(.enter, []))
        XCTAssertEqual(Keys.act(.keyboardDeleteOrBackspace, [], letters: "\u{8}", plain: "\u{8}"), .key(.backspace, []))
        // A letter, and what Command is held for, are the system's to write or to take.
        XCTAssertNil(Keys.act(.keyboardA, [], letters: "a", plain: "a"))
        XCTAssertNil(Keys.act(.keyboardV, .command, letters: "v", plain: "v"))
    }

    /// The keys are asked for before the terminal is on the page: they come once it is.
    func testTheKeysComeAlsoWhenTheyWereAskedForTooEarly() async throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let keys = TerminalKeyboard.Keys(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        keys.wanted = true
        keys.takeKeys()
        XCTAssertFalse(keys.isFirstResponder)
        window.rootViewController?.view.addSubview(keys)
        for _ in 0..<100 where !keys.isFirstResponder { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(keys.isFirstResponder)
        // The message box asks for its cursor whenever it can have it: not while the keys go to the terminal.
        let box = AttachedKeysField.Field()
        box.wanted = true
        window.rootViewController?.view.addSubview(box)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertTrue(keys.isFirstResponder)
        XCTAssertFalse(box.isFirstResponder)
        box.removeFromSuperview()
        keys.wanted = false
        _ = keys.resignFirstResponder()
    }

    /// Several lines a keyboard puts in at once are a paste, as in the field before: the environment asks before they run.
    func testSeveralLinesAtOnceAreAPasteAndAKeyIsAKey() {
        let keys = TerminalKeyboard.Keys(frame: .zero)
        var typed: [String] = [], pasted: [String] = []
        keys.type = { text, _ in typed.append(text) }
        keys.pasted = { pasted.append($0) }
        for text in ["a", "\n", "ls -l", "one\ntwo", "last\n"] { keys.insertText(text) }
        XCTAssertEqual(typed, ["a", "\n", "ls -l"])
        XCTAssertEqual(pasted, ["one\ntwo", "last\n"])
    }

    /// The phone is turned while another terminal is in front: the first one's program hears of it once its tab is back.
    func testATerminalIsToldItsSizeWhenItsTabComesBack() async {
        let model = TerminalModel(), upright = TerminalModel.Size(cols: 44, rows: 30), turned = TerminalModel.Size(cols: 96, rows: 14)
        var told: [String] = []
        func shows(_ tab: String, _ size: TerminalModel.Size, reached: Bool = true) async {
            await model.tell(tab, size) { if !reached { throw SessionPanelUnavailable() }; told.append("\(tab) \($0.cols)×\($0.rows)") }
        }
        model.opened("one", upright)
        await shows("one", upright)
        XCTAssertEqual(told, [], "it was opened at this size")
        await shows("two", upright)
        await shows("two", turned)
        await shows("one", turned)
        await shows("one", turned)
        XCTAssertEqual(told, ["two 44×30", "two 96×14", "one 96×14"])
        await shows("one", upright, reached: false)
        await shows("one", upright)
        XCTAssertEqual(told.last, "one 44×30", "one that didn't arrive is told again")
    }

    /// Keys the page would take for itself (Escape closes a sheet) are the terminal's first.
    func testTheKeysThePageWouldTakeGoToTheProgram() throws {
        let keys = TerminalKeyboard.Keys(frame: .zero)
        var pressed: [TerminalKey] = []
        keys.press = { key, _ in pressed.append(key) }
        for input in [UIKeyCommand.inputEscape, UIKeyCommand.inputUpArrow, "\t", "\r"] {
            let command = try XCTUnwrap(keys.keyCommands?.first { $0.input == input && $0.modifierFlags == [] })
            XCTAssertTrue(command.wantsPriorityOverSystemBehavior)
            keys.perform(try XCTUnwrap(command.action), with: command)
        }
        XCTAssertEqual(pressed, [.escape, .up, .tab, .enter])
    }

    /// The keyboard is there before the terminal answers, and while the phone looks away for a moment: nothing typed is lost.
    func testWhatIsTypedBeforeTheTerminalAnswersWaitsForIt() async {
        var sent: [String] = []
        let model = TerminalModel()
        model.connect(write: { text, _ in try await Task.sleep(for: .milliseconds(5)); sent.append(text) })
        model.type("l"); model.type("s")
        model.clear(TerminalModel.Size())
        try? await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(sent, [], "not before it answers")
        model.begin()
        model.press(.enter)
        await model.settled()
        XCTAssertEqual(sent.joined(), "ls\r")
        model.type("p")
        model.hold()
        model.type("w"); model.type("d")
        model.clear(TerminalModel.Size())
        await model.settled()
        XCTAssertTrue(sent.joined().hasPrefix("ls\rp"), "what was on its way arrives")
        model.begin()
        await model.settled()
        XCTAssertEqual(sent.joined(), "ls\rpwd")
        // Another terminal in front: nothing typed for this one goes there.
        model.hold(); model.type("x")
        model.connect(write: { text, _ in sent.append("other " + text) })
        model.begin()
        await model.settled()
        XCTAssertEqual(sent.joined(), "ls\rpwd")
    }

    func testWhatIsTypedArrivesInItsOrderAndAFailureDropsTheRest() async {
        var sent: [String] = [], pastes: [String] = [], failures = 0, fails = false
        let typing = TerminalTyping(write: { text, paste in
            try await Task.sleep(for: .milliseconds(5))
            if fails { throw SessionPanelUnavailable() }
            if paste { pastes.append(text) }
            sent.append(text)
        }, failed: { _ in failures += 1 })
        typing.begin()
        for key in "ls -l" { typing.type(String(key)) }
        typing.paste("one\ntwo")
        typing.type("\r")
        await typing.settled()
        XCTAssertEqual(sent.joined(), "ls -lone\ntwo\r")
        XCTAssertEqual(pastes, ["one\ntwo"])
        XCTAssertLessThan(sent.count, 7, "what comes while one is on its way goes together")
        fails = true
        typing.type("a"); typing.type("b")
        await typing.settled()
        XCTAssertEqual(failures, 1)
        fails = false; sent = []
        typing.type("c")
        await typing.settled()
        XCTAssertEqual(sent, ["c"])
        XCTAssertEqual(TerminalTyping.head(String(repeating: "x", count: 40_000)).count, TerminalTyping.most)
    }

    func testAProgramIsUsedWithItsKeys() async throws {
        let client = FakeEngineClient(scenario: .work)
        let tab = try await client.openTerminal("c3", on: "Studio", cols: 60, rows: 12)
        let (first, stream) = try await client.watchTerminal("c3", tab: tab)
        let model = TerminalModel()
        model.start(.init(cols: 60, rows: 12), write: { try await client.terminalAction("c3", tab: tab, .write($0, paste: $1)) }, failed: { _ in XCTFail("not sent") })
        model.receive(first)
        let reading = Task { for await part in stream { model.receive(part) } }
        func settle() async throws { await model.settled(); try await Task.sleep(for: .milliseconds(80)) }
        for key in "pick" { model.type(String(key)) }
        model.type("\n")
        try await settle()
        XCTAssertTrue(model.buffer.alternate && model.buffer.applicationKeys)
        XCTAssertFalse(model.buffer.showsCursor)
        XCTAssertTrue(String(model.screen.characters).contains(" > Apples"))
        model.press(.down); model.press(.down)
        try await settle()
        XCTAssertTrue(String(model.screen.characters).contains(" > Coffee"))
        model.press(.enter)
        try await settle()
        XCTAssertFalse(model.buffer.alternate)
        XCTAssertTrue(model.buffer.display.hasSuffix("$ pick\nPicked Coffee\n$ "), model.buffer.display)
        model.hold(.control)
        XCTAssertTrue(model.typing)
        model.type("c")
        try await settle()
        XCTAssertEqual(model.held, [])
        let writes = await client.terminalWrites(tab)
        XCTAssertEqual(writes.last, "\u{3}")
        reading.cancel()
    }

    func testAnEditorsScreenIsDrawnAsItDrewIt() throws {
        // Recorded from vim, 40 by 10: three lines gone, a page on, a line written above.
        let kept = try XCTUnwrap(Data(base64Encoded: RECORDED))
        var t = TerminalBuffer()
        t.resize(cols: 40, rows: 10)
        // In pieces, cut anywhere but inside a letter.
        for piece in Array(String(decoding: kept, as: UTF8.self)).chunks(7) { t.receive(TerminalText(String(piece))) }
        XCTAssertTrue(t.alternate)
        let lines = t.display.components(separatedBy: "\n")
        XCTAssertEqual(lines[0], "日本 x")
        XCTAssertEqual(Array(lines[1...8]), (11...18).map { "line \($0): buy bread and tea" })
        XCTAssertTrue(lines[9].hasPrefix("-- INSERT --"))
        XCTAssertEqual(t.screen(cursor: true).first { $0.ink.cursor }?.text, "x")
    }

    func testLinesMoveInsideARegionAndLeaveItAlone() {
        var t = TerminalBuffer()
        t.resize(cols: 20, rows: 5)
        t.receive(TerminalText("head\r\none\r\ntwo\r\nthree\r\nfoot"))
        t.receive(TerminalText("\u{1b}[2;4r\u{1b}[4;1H\nfour"))
        XCTAssertEqual(t.display, "head\ntwo\nthree\nfour\nfoot")
        t.receive(TerminalText("\u{1b}[2;1H\u{1b}[Lnew"))
        XCTAssertEqual(t.display, "head\nnew\ntwo\nthree\nfoot")
        t.receive(TerminalText("\u{1b}[2;1H\u{1b}[2M"))
        XCTAssertEqual(t.display, "head\nthree\n\n\nfoot")
        t.receive(TerminalText("\u{1b}[2;1H\u{1b}M"))
        XCTAssertEqual(t.display, "head\n\nthree\n\nfoot")
        XCTAssertTrue(t.history.isEmpty)
        t.receive(TerminalText("\u{1b}[r\u{1b}[5;1H\r\nnext"))
        XCTAssertEqual(t.history.count, 1)
        XCTAssertEqual(t.display, "head\n\nthree\n\nfoot\nnext")
    }

    func testLettersAreInsertedTakenOutAndDrawnAtTheirWidth() {
        var t = TerminalBuffer()
        t.resize(cols: 10, rows: 3)
        t.receive(TerminalText("abcdef\u{1b}[3G\u{1b}[2P\u{1b}[2@xy"))
        XCTAssertEqual(t.display, "abxyef")
        t.receive(TerminalText("\r\u{1b}[K日本e\u{301}\u{1b}[3Gb"))
        XCTAssertEqual(t.display, "日b e\u{301}")
        t.receive(TerminalText("\r\u{1b}[K\u{1b}(0lqk\u{1b}(Bq"))
        XCTAssertEqual(t.display, "┌─┐q")
        // Written past the edge it goes on below, and reads as one line.
        t.receive(TerminalText("\r\u{1b}[K0123456789ab"))
        XCTAssertEqual(t.display, "0123456789ab")
        XCTAssertEqual(t.screen(cursor: true).last?.ink.cursor, true)
        t.receive(TerminalText("\u{1b}[A\rX"))
        XCTAssertEqual(t.display, "X123456789ab")
    }

    func testColoursOfAnyKindAndTheirEnds() {
        var t = TerminalBuffer()
        t.receive(TerminalText("\u{1b}[38;2;1;2;3ma\u{1b}[38:2::4:5:6mb\u{1b}[38;5;200;4mc\u{1b}[39;24;2md\u{1b}[me"))
        XCTAssertEqual(t.spans.map(\.text), ["a", "b", "c", "d", "e"])
        XCTAssertEqual(t.spans.map(\.ink.foreground), [.rgb(1, 2, 3), .rgb(4, 5, 6), .palette(200), nil, nil])
        XCTAssertEqual(t.spans.map(\.ink.underline), [false, false, true, false, false])
        XCTAssertEqual(t.spans.map(\.ink.faint), [false, false, false, true, false])
    }

    func testLongOutputIsKeptInBlocksAndCutAtItsStart() {
        let model = TerminalModel()
        model.start(.init(cols: 40, rows: 5))
        for i in 1...250 { model.receive(TerminalText("row \(i)\r\n")) }
        model.draw()
        XCTAssertEqual(model.blocks.map(\.id), [0, 1, 2])
        let first = model.blocks[0]
        XCTAssertTrue(String(first.text.characters).hasPrefix("row 1\nrow 2\n"))
        XCTAssertTrue(String(model.screen.characters).contains("row 250"))
        for i in 251...2400 { model.receive(TerminalText("row \(i)\r\n")) }
        model.draw()
        XCTAssertTrue(model.buffer.clipped)
        XCTAssertLessThanOrEqual(model.buffer.history.count, TerminalBuffer.kept.lines)
        XCTAssertEqual(model.blocks.first.map { String($0.text.characters).hasPrefix("row \(model.buffer.dropped + 1)\n") }, true)
    }

    func testAPageThatGetsLowerKeepsItsLastLinesInSight() {
        var t = TerminalBuffer()
        t.resize(cols: 20, rows: 6)
        t.receive(TerminalText("a\r\nb\r\nc\r\nd\r\n$ "))
        t.resize(cols: 20, rows: 3)
        XCTAssertEqual(t.history.count, 2)
        XCTAssertEqual(t.display, "a\nb\nc\nd\n$ ")
        t.receive(TerminalText("ls"))
        XCTAssertEqual(t.display, "a\nb\nc\nd\n$ ls")
    }
}

private extension Array {
    func chunks(_ n: Int) -> [ArraySlice<Element>] { stride(from: 0, to: count, by: n).map { self[$0..<Swift.min(count, $0 + n)] } }
}

private let RECORDED =
        "G1s/MTA0OWgbWz40OzJtG1s/MWgbPRtbPzIwMDRoG1s/MTAwNGgbWzE7MTByG1s/MTJoG1s/MTJsG1syMjsydBtbMjI7MXQbWzI3bRtbMjNtG1syOW0bW20bW0gbWzJKG1s/MjVsG1sxMDsxSCJub3" +
        "Rlcy50eHQiIDMwTCwgODAxQhtbMjsxSOKWvRtbNm4bWzI7MUggIBtbMzsxSBtQenobXBtbMCVtG1s2bhtbMzsxSCAgICAgICAgICAgG1sxOzFIG1s+YxtbMTsxSGxpbmUgMTogYnV5IGJyZWFkIGFu" +
        "ZCB0ZWENCmxpbmUgMjogYnV5IGJyZWFkIGFuZCB0ZWEbWzI7MjZIG1tLG1szOzFIbGluZSAzOiBidXkgYnJlYWQgYW5kIHRlYRtbMzsyNkgbW0sbWzQ7MUhsaW5lIDQ6IGJ1eSBicmVhZCBhbmQgdG" +
        "VhDQpsaW5lIDU6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lIDY6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lIDc6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lIDg6IGJ1eSBicmVhZCBhbmQgdGVhDQps" +
        "aW5lIDk6IGJ1eSBicmVhZCBhbmQgdGVhG1sxOzFIG1s/MjVoG1s/NG0bWz8yNWwbWzEwOzMwSDNkZBtbMTsxSBtbMTA7MUgzIGZld2VyIGxpbmVzG1sxMDsxNEgbW0sbWzE7MUgbWzE7OXIbWzE7MU" +
        "gbWzNNG1sxOzEwchtbNzsxSGxpbmUgMTA6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lIDExOiBidXkgYnJlYWQgYW5kIHRlYQ0KbGluZSAxMjogYnV5IGJyZWFkIGFuZCB0ZWEbWzEwOzFIG1tLG1sx" +
        "MDsxSDMgZmV3ZXIgbGluZXMbWzE7MUgbWz8yNWgbWz8yNWwbWzEwOzMwSH5AaxtbMTsxSBtbMTA7MzBIICAgG1syOzFIG1s/MjVoG1s/MjVsG1sxMDsxSBtbMW0tLSBJTlNFUlQgLS0bW20bWzEwOz" +
        "EzSBtbSxtbMTA7MUgbW0sbWzI7NkgNaGVsbG8gbGluZSA1OiBidXkgYnJlYWQgYW5kIHRlYRtbMTA7MUgbWzFtLS0gSU5TRVJUIC0tG1syOzdIG1ttG1sxMDszMEheWxtbMjs2SBtbPzI1aBtbPzI1" +
        "bBtbMTA7MzBIICAbWzI7N0gbWzEwOzFIG1tLG1syOzZIG1s/MjVoG1s/MjVsG1sxMDszMEheRhtbMjs2SBtbMTA7MzBIICAbWzE7MUgbWzI3bRtbMjNtG1syOW0bW20bW0gbWzJKG1sxOzFIbGluZS" +
        "AxMTogYnV5IGJyZWFkIGFuZCB0ZWENCmxpbmUgMTI6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lIDEzOiBidXkgYnJlYWQgYW5kIHRlYQ0KbGluZSAxNDogYnV5IGJyZWFkIGFuZCB0ZWENCmxpbmUg" +
        "MTU6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lIDE2OiBidXkgYnJlYWQgYW5kIHRlYQ0KbGluZSAxNzogYnV5IGJyZWFkIGFuZCB0ZWENCmxpbmUgMTg6IGJ1eSBicmVhZCBhbmQgdGVhDQpsaW5lID" +
        "E5OiBidXkgYnJlYWQgYW5kIHRlYRtbMTsxSBtbPzI1aBtbPzI1bBtbMTA7MUgbWzFtLS0gSU5TRVJUIC0tG1ttG1sxMDsxSBtbSxtbMTs2SA3ml6XmnKwgeBtbMTs3SBtbSxtbMjs3SDEbWzM7N0gy" +
        "G1s0OzdIMxtbNTs3SDQbWzY7N0g1G1s3OzdINhtbODs3SDcbWzk7N0g4DQobWzFtLS0gSU5TRVJUIC0tG1sxOzdIG1ttG1sxMDszMEheWxtbMTs2SBtbPzI1aA=="
