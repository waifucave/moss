import XCTest

/// Temporary: what the apps do while nobody touches them, and while a menu stands open (taken out again).
@MainActor
final class IWCalm: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private let app = XCUIApplication(bundleIdentifier: Bundle(for: IWCalm.self).bundleURL.lastPathComponent.contains("MOSSCode") ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
    private func start(_ name: String, _ arguments: [String]) -> String {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("calm-\(UUID().uuidString)").path
        app.launchArguments = arguments + ["-calmWatch", file, "-calmName", name]
        app.launch()
        return file
    }
    private func lines(_ file: String) -> [String] { ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init) }

    // MARK: menus
    private func byItself(_ name: String, _ arguments: [String], times: Int = 8) {
        executionTimeAllowance = 600
        let file = start(name, arguments + ["-menuByItself", "\(times)"])
        for _ in 0..<(30 + times * 14) where !(lines(file).last { $0.contains("note") }?.contains("menus done") ?? false) { Thread.sleep(forTimeInterval: 1) }
        app.terminate()
        for line in lines(file) { print("IW CALM menu \(name) \(line.prefix(line.contains("note") ? 1600 : 360))") }
    }
    private let connector = ["-screen", "settings", "-scenario", "quiet", "-settingsTab", "plugins|mcp-notes", "-stillMotion"]
    func testMenuConnector() { byItself("connector", connector + ["-menuNamed", "Search"]) }
    func testMenuPicker() { byItself("picker", ["-emptyPage", "-menuPart", "picker"]) }
    func testMenuSwift() { byItself("swift", ["-emptyPage", "-menuPart", "picker-menu"]) }
    func testMenuTitled() { byItself("titled", ["-emptyPage", "-menuPart", "picker-titled"]) }
    func testMenuConfig() { byItself("config", ["-emptyPage", "-menuPart", "picker-config"]) }
    func testMenuBarGlyph() { byItself("barglyph", ["-emptyPage", "-menuPart", "glyph"]) }
    func testMenuBarLabel() { byItself("barlabel", ["-emptyPage", "-menuPart", "label"]) }

    /// With a finger of the test tool's, and its own wait.
    private func touched(_ name: String, _ arguments: [String], button: String, choice: String) {
        executionTimeAllowance = 600
        let file = start("touch-" + name, arguments)
        let open = app.buttons[button].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 40))
        for n in 1...3 {
            Thread.sleep(forTimeInterval: 4)
            let began = Date(); open.tap(); let took = Date().timeIntervalSince(began)
            let there = app.buttons[choice].firstMatch.waitForExistence(timeout: 5)
            print("IW CALM touch \(name) \(n): the press took \(String(format: "%.1f", took)) s, the choice there \(there)")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        }
        app.terminate()
        for line in lines(file) { print("IW CALM touch \(name) \(line.prefix(line.contains("note") ? 1600 : 300))") }
    }
    func testTouchConnector() { touched("connector", connector, button: "Search", choice: "Ask") }
    func testTouchPicker() { touched("picker", ["-emptyPage", "-menuPart", "picker"], button: "Pick", choice: "Two") }
    func testTouchTitled() { touched("titled", ["-emptyPage", "-menuPart", "picker-titled"], button: "Pick", choice: "Two") }
    func testTouchBarGlyph() { touched("barglyph", ["-emptyPage", "-menuPart", "glyph"], button: "empty-menu", choice: "Two") }
    func testTouchBarLabel() { touched("barlabel", ["-emptyPage", "-menuPart", "label"], button: "empty-menu", choice: "Two") }
    func testTouchSwift() { touched("swift", ["-emptyPage", "-menuPart", "picker-menu"], button: "Pick", choice: "Two") }

    /// The first menu of a launch, which is the one that is waited for: six launches of each way.
    private func first(_ name: String, _ arguments: [String], button: String) {
        executionTimeAllowance = 600
        for n in 1...4 {
            let file = start("first-\(name)-\(n)", arguments)
            let open = app.buttons[button].firstMatch
            XCTAssertTrue(open.waitForExistence(timeout: 40))
            Thread.sleep(forTimeInterval: 3)
            let began = Date(); open.tap(); let took = Date().timeIntervalSince(began)
            Thread.sleep(forTimeInterval: 3)
            app.terminate()
            let waits = lines(file).last { $0.contains("open=") } ?? ""
            print("IW CALM first \(name) \(n): the press took \(String(format: "%.1f", took)) s; at the end \(waits.prefix(170))")
        }
    }
    func testFirstPicker() { first("picker", ["-emptyPage", "-menuPart", "picker"], button: "Pick") }
    func testFirstConfig() { first("config", ["-emptyPage", "-menuPart", "picker-config"], button: "Pick") }
    func testFirstSwift() { first("swift", ["-emptyPage", "-menuPart", "picker-menu"], button: "Pick") }
    func testFirstClear() { first("clear", ["-emptyPage", "-menuPart", "picker-clear"], button: "Pick") }
    func testFirstPreview() { first("preview", ["-emptyPage", "-menuPart", "picker-preview"], button: "Pick") }
    func testFirstImage() { first("image", ["-emptyPage", "-menuPart", "picker-image"], button: "Pick") }
    func testFirstGlyph() { first("glyph", ["-emptyPage", "-menuPart", "glyph"], button: "empty-menu") }
    func testFirstLabel() { first("label", ["-emptyPage", "-menuPart", "label"], button: "empty-menu") }

    /// The other menus of the apps, each as the first of a launch.
    func testFirstOthers() {
        executionTimeAllowance = 600
        let all: [(String, [String], [String])] = code ? [
            ("permission chip", ["-screen", "home", "-scenario", "chats"], ["Permission mode"]), ("list", ["-screen", "sessions", "-scenario", "quiet"], ["sessions-more"]),
            ("plus", ["-screen", "session", "-open", "c2", "-scenario", "composerControls"], ["Add to message"]), ("library", ["-screen", "sessions", "-scenario", "keptFiles", "-everyPlace"], ["open-library", "library-filter"]),
            ("screen sound", ["-screen", "environments", "-scenario", "screenShare", "-environmentScreen", "Studio"], ["screen-sound"]), ("system picker", ["-emptyPage", "-menuPart", "picker-system"], ["Pick"]),
        ] : [
            ("plus", ["-screen", "conversation", "-open", "ember"], ["Add to message"]), ("library", ["-screen", "conversation", "-open", "alpha", "-scenario", "keptFiles"], ["Library", "library-filter"]),
            ("screen more", ["-screen", "home", "-scenario", "screenShare", "-environmentScreen", "Studio"], ["screen-more"]), ("system picker", ["-emptyPage", "-menuPart", "picker-system"], ["Pick"]),
            ("shard mood", ["-screen", "settings", "-settingsTab", "shard"], ["shard-mood"]),
        ]
        for (name, arguments, buttons) in all {
            for n in 1...2 {
                let file = start("others", arguments + ["-stillMotion"])
                var took = 0.0, there = true
                for b in buttons {
                    let one = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ OR (label BEGINSWITH %@ AND elementType == %d)", b, b, XCUIElement.ElementType.button.rawValue)).firstMatch
                    guard one.waitForExistence(timeout: 20) else { there = false; break }
                    let began = Date(); one.tap(); took = Date().timeIntervalSince(began)
                }
                Thread.sleep(forTimeInterval: 5)
                app.terminate()
                let all = lines(file).filter { $0.contains("open=") }.suffix(3).map { String($0.prefix(150)) }
                print("IW CALM others \(code ? "code" : "moss") \(name) \(n): found \(there), the press took \(String(format: "%.1f", took)) s; \(all.joined(separator: " | "))")
            }
        }
    }

    /// The open menu of a row as a button of UIKit's opens it and as SwiftUI's does: the same picture?
    func testLooks() {
        executionTimeAllowance = 600
        func pixels(_ i: CGImage) -> [UInt8] {
            var out = [UInt8](repeating: 0, count: i.width * i.height * 4)
            out.withUnsafeMutableBytes { b in
                let c = CGContext(data: b.baseAddress, width: i.width, height: i.height, bitsPerComponent: 8, bytesPerRow: i.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
                c?.draw(i, in: CGRect(x: 0, y: 0, width: i.width, height: i.height))
            }
            return out
        }
        for dark in [false, true] {
            var seen: [(String, CGImage, CGRect)] = []
            for way in ["picker-plain", "picker-clear", "picker-plain", "picker-clear"] {
                _ = start("looks", ["-emptyPage", "-menuPart", way] + (dark ? ["-dark"] : []))
                let open = app.buttons["Pick"].firstMatch
                XCTAssertTrue(open.waitForExistence(timeout: 40))
                print("IW LOOKS \(way) button \(open.frame) value \(open.value as? String ?? "-")")
                open.tap()
                Thread.sleep(forTimeInterval: 5)
                let shot = XCUIScreen.main.screenshot().image.cgImage!
                seen.append((way, shot, app.buttons["Two"].firstMatch.frame))
                app.terminate()
            }
            for n in 1..<seen.count {
                let a = pixels(seen[0].1), b = pixels(seen[n].1), width = seen[0].1.width
                var far = 0, most = 0, box = (Int.max, Int.max, 0, 0)
                // (Without the clock.)
                for i in stride(from: width * 4 * 180, to: min(a.count, b.count), by: 4) {
                    let d = max(abs(Int(a[i]) - Int(b[i])), abs(Int(a[i + 1]) - Int(b[i + 1])), abs(Int(a[i + 2]) - Int(b[i + 2])))
                    most = max(most, d)
                    if d > 8 { far += 1; let x = i / 4 % width, y = i / 4 / width; box = (min(box.0, x), min(box.1, y), max(box.2, x), max(box.3, y)) }
                }
                print("IW LOOKS dark \(dark) \(seen[0].0) and \(seen[n].0): \(far) pixels differ, the most by \(most), within \(box); choice at \(seen[0].2) and \(seen[n].2)")
            }
        }
    }

    /// What works after the start, apart from the main thread.
    func testBusy() {
        for (name, arguments) in code ? [("home", ["-screen", "home", "-scenario", "chats"]), ("session", ["-screen", "session", "-open", "c2", "-scenario", "quiet"])]
            : [("chat", ["-screen", "conversation", "-open", "alpha", "-scenario", "quiet"]), ("chat-still", ["-screen", "conversation", "-open", "ember"])] {
            let file = start("busy-" + name, arguments + (name == "chat" ? [] : ["-stillMotion"]))
            Thread.sleep(forTimeInterval: 30)
            app.terminate()
            print("IW BUSY \(code ? "code" : "moss") \(name) " + lines(file).filter { $0.contains("open=") }.map { l in l.split(separator: " ").prefix(3).joined(separator: "/") }.joined(separator: " "))
        }
    }

    /// The demo, written in, as `ShopPictures.testTheListing` does.
    private func listing(_ part: Int) {
        executionTimeAllowance = 600
        for n in 1...4 {
            let japanese = n % 2 == 0
            let file = start("listing-\(part)-\(n)", ["-screen", "home", "-scenario", "unpaired", "-stillMotion", "-shop-pictures"] + (japanese ? ["-AppleLanguages", "(ja)", "-AppleLocale", "ja_JP"] : []))
            let box = app.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.textView.rawValue, XCUIElement.ElementType.textField.rawValue])).firstMatch
            XCTAssertTrue(box.waitForExistence(timeout: 40))
            var took: [String] = []
            func times(_ name: String, _ what: () -> Void) { let b = Date(); what(); took.append("\(name) \(String(format: "%.1f", Date().timeIntervalSince(b)))") }
            times("tap") { box.tap() }
            times("type") { box.typeText("Plan a quiet weekend") }
            let send = app.descendants(matching: .any).matching(identifier: "chrome-composer").firstMatch.buttons[japanese ? "\u{9001}\u{4fe1}" : "Send"].firstMatch
            times("send") { send.tap() }
            times("look") { _ = box.exists }
            Thread.sleep(forTimeInterval: 6)
            app.terminate()
            let all = lines(file)
            print("IW CALM listing \(part).\(n): \(took.joined(separator: ", "))")
            for line in all.suffix(3) { print("IW CALM listing \(part).\(n) \(line.prefix(260))") }
            for line in all where line.contains("long:") { print("IW CALM listing \(part).\(n) \(line.prefix(1600))") }
        }
    }
    func testListing1() { listing(1) }
    func testListing2() { listing(2) }
    func testListing3() { listing(3) }
    func testListing4() { listing(4) }
    func testListing5() { listing(5) }
    func testListing6() { listing(6) }

    // MARK: pages
    private func rests(_ pages: [(String, String)]) {
        executionTimeAllowance = 600
        for (name, arguments) in pages {
            let file = start(name, arguments.split(separator: " ").map(String.init))
            Thread.sleep(forTimeInterval: 20)
            app.terminate()
            let all = lines(file)
            print("IW PAGE \(code ? "code" : "moss") \(name) ==")
            for line in all.suffix(5) { print("IW PAGE \(code ? "code" : "moss") \(name) \(line.prefix(380))") }
        }
    }
    func testPages1() {
        rests(code ? [
            ("home", "-screen home"), ("sessions", "-screen sessions -scenario quiet"), ("sessions-work", "-screen sessions -scenario work"), ("session", "-screen session -open c2 -scenario quiet"),
            ("session-work", "-screen session -open c3 -scenario work"), ("tools", "-screen session -open c1 -scenario toolActivity"), ("thinking", "-screen session -open c1 -scenario thinking"),
            ("layout", "-screen session -open c1 -scenario codeLayout"), ("long-turn", "-screen session -open c1 -scenario longTurn"), ("visual", "-screen session -open c2 -scenario visualReply"),
            ("question", "-screen session -open c1 -scenario codePlan"), ("quiet-lines", "-screen session -open c1 -scenario quietLines"),
        ] : [
            ("chat", "-screen conversation -open alpha -scenario quiet"), ("chat-mid", "-screen conversation -open alpha -scenario midTurn"), ("chat-mid-top", "-screen conversation -open alpha -scenario midTurn -scrollTop"),
            ("everything", "-screen conversation -open alpha -scenario everything"), ("panel", "-screen home -rail"), ("computer", "-screen conversation -open ember -scenario computer"),
            ("visual", "-screen conversation -open alpha -scenario visualReply"), ("files", "-screen conversation -open alpha -scenario replyFiles -settingsTab files"),
            ("asking", "-screen conversation -scenario asking"), ("private", "-screen conversation -open alpha -scenario privateEntry"), ("question", "-screen conversation -open luna"),
            ("photos", "-screen conversation -open ember -scenario quiet -controls photos"),
        ])
    }
    func testPages2() {
        rests(code ? [
            ("canvas", "-screen canvas -scenario projects"), ("environments", "-screen environments -scenario tabBarMany"), ("new", "-screen newSession"), ("settings", "-screen settings"),
            ("settings-shard", "-screen settings -settingsTab shard"), ("terminal", "-screen session -open c3 -scenario work -panels terminal"), ("files", "-screen session -open c3 -scenario work -panels files"),
            ("browser", "-screen session -open c3 -scenario work -panels browser"), ("plugin-panel", "-screen session -open c3 -scenario work -panels plugin"), ("screen", "-screen environments -scenario screenShare -environmentScreen Studio"),
            ("pair", "-screen pairScan"), ("unreachable", "-screen home -scenario unreachable"),
        ] : [
            ("unpaired", "-screen home -scenario unpaired"), ("pair", "-screen pairScan"), ("unreachable", "-screen home -scenario unreachable"), ("loading", "-screen home -scenario loading"),
            ("settings", "-screen settings"), ("settings-mid", "-screen settings -scenario midTurn"), ("settings-levels", "-screen settings -settingsTab levels"), ("settings-tools", "-screen settings -scenario quiet -settingsTab plugins|mcp-notes"),
            ("cards", "-screen cards"), ("notices", "-screen notices -scenario notices"), ("screen", "-screen home -scenario screenShare -environmentScreen Studio"), ("long", "-screen conversation -open alpha -scenario botStepsLong -numbered YES"),
        ])
    }

    /// What moves, in sight and scrolled out of it, and as it was before.
    func testPages3() {
        let large = " -UIPreferredContentSizeCategoryName UICTContentSizeCategoryAccessibilityXXXL"
        rests(code ? [
            ("thinking", "-screen session -open c1 -scenario thinking"), ("thinking-away", "-screen session -open c1 -scenario thinking -scrollTop" + large),
            ("thinking-away-before", "-screen session -open c1 -scenario thinking -scrollTop -movesUnseen" + large),
            ("tools", "-screen session -open c1 -scenario toolActivity"), ("quiet-lines", "-screen session -open c1 -scenario quietLines"),
            ("quiet-lines-away", "-screen session -open c1 -scenario quietLines -scrollTop" + large), ("quiet-lines-away-before", "-screen session -open c1 -scenario quietLines -scrollTop -movesUnseen" + large),
            ("settings-shard", "-screen settings -settingsTab shard"),
        ] : [
            ("chat-mid", "-screen conversation -open alpha -scenario midTurn"), ("chat-mid-away", "-screen conversation -open alpha -scenario midTurn -scrollTop" + large),
            ("chat-mid-away-before", "-screen conversation -open alpha -scenario midTurn -scrollTop -movesUnseen" + large), ("settings-mid", "-screen settings -scenario midTurn"),
        ])
    }

    /// A page of earlier messages, sampled.
    func testEarlier() throws {
        executionTimeAllowance = 600
        for n in 1...2 {
            let pages = FileManager.default.temporaryDirectory.appendingPathComponent("pages-\(UUID().uuidString)").path
            let file = start("earlier\(n)", (code ? ["-screen", "session", "-open", "c1"] : ["-screen", "conversation", "-open", "alpha"]) + ["-scenario", "botStepsLong", "-messages", "240", "-numbered", "YES", "-paged", "YES", "-earlierByItself", "3", "-pageTimesFile", pages])
            for _ in 0..<80 where lines(pages).count < 3 { Thread.sleep(forTimeInterval: 1) }
            Thread.sleep(forTimeInterval: 4)
            app.terminate()
            for line in lines(pages) { print("IW EARLIER \(n) \(line)") }
            for line in lines(file) where line.contains("drew[") { print("IW EARLIER \(n) \(line.prefix(380))") }
        }
    }
}
