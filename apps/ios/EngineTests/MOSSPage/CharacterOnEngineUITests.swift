import XCTest

/// The app a person runs, on the runner's engine: a bot that has the repository's figure shows her at the top of its chat, a 2D one and a 3D one, drawn by
/// the page the environment brings. The app was paired by `ConnectorPageOnEngineUITests`, which runs before.
@MainActor
final class CharacterOnEngineUITests: XCTestCase {
    /// How many clearly different colours stand in the middle of the circle at the top of `title` (its first 64 points), each in more than a few pixels.
    static func colours(in image: UIImage, circle title: CGRect, says: Bool = true) throws -> Int {
        let picture = try XCTUnwrap(image.cgImage), scale = CGFloat(picture.width) / UIScreen.main.bounds.width
        let middle = CGRect(x: title.midX - 20, y: title.minY + 8, width: 40, height: 40).applying(.init(scaleX: scale, y: scale)).integral
        let part = try XCTUnwrap(picture.cropping(to: middle)), side = 80
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        let drawn = CGContext(data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        try XCTUnwrap(drawn).draw(part, in: CGRect(x: 0, y: 0, width: side, height: side))
        var seen: [Int: Int] = [:]
        for i in stride(from: 0, to: pixels.count, by: 4) { seen[Int(pixels[i] >> 5) << 6 | Int(pixels[i + 1] >> 5) << 3 | Int(pixels[i + 2] >> 5), default: 0] += 1 }
        if says { print("IW character: \(seen.values.filter { $0 > 20 }.count) colours in the circle") }
        return seen.values.filter { $0 > 20 }.count
    }

    /// The pixels of a place on the screen.
    static func part(_ image: UIImage, _ place: CGRect) throws -> Data {
        let picture = try XCTUnwrap(image.cgImage), scale = CGFloat(picture.width) / UIScreen.main.bounds.width
        let cut = try XCTUnwrap(picture.cropping(to: place.applying(.init(scaleX: scale, y: scale)).integral))
        return try XCTUnwrap(UIImage(cgImage: cut).pngData())
    }
    /// Whether the chat's ground is dark: the left edge, halfway down the picture's upper half.
    static func isDark(_ image: UIImage) throws -> Bool {
        let picture = try XCTUnwrap(image.cgImage), part = try XCTUnwrap(picture.cropping(to: CGRect(x: 4, y: picture.height / 4, width: 4, height: 4)))
        var pixel = [UInt8](repeating: 0, count: 4)
        let drawn = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        try XCTUnwrap(drawn).draw(part, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return Int(pixel[0]) + Int(pixel[1]) + Int(pixel[2]) < 200
    }

    func testABotsCharacterStandsAtTheTopOfItsChat() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let bot = try await harness.run("makeBot", ["name": "Alpha"]) as? [String: Any], id = try XCTUnwrap(bot?["id"] as? String)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios"), top = app.descendants(matching: .any).matching(identifier: "bot-top-name").firstMatch
        func open(_ figure: String?, says: String, picture: String, dark: Bool = false, largest: Bool = false) async throws {
            _ = try await harness.run("giveCharacter", figure.map { ["bot": id, "figure": $0] } ?? ["bot": id])
            app.terminate()
            _ = try await harness.run("appearance", ["dark": dark])
            app.launchArguments = largest ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            app.launch()
            XCTAssertTrue(top.waitForExistence(timeout: 90), app.debugDescription)
            let stands = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", says), object: top)
            if figure != nil { XCTAssertEqual(XCTWaiter().wait(for: [stands], timeout: 120), .completed, "she didn't come: \(String(describing: top.value))") }
            else { try await Task.sleep(for: .seconds(4)); XCTAssertNotEqual(top.value as? String, says) }
            try await Task.sleep(for: .seconds(1))
            let screen = XCUIScreen.main.screenshot()
            // What a person sees, not what the page says of itself: her picture in the circle, never the empty ground of it.
            XCTAssertEqual(try Self.isDark(screen.image), dark, "\(picture) isn't in its colours")
            if figure != nil { XCTAssertGreaterThanOrEqual(try Self.colours(in: screen.image, circle: top.frame), 4, "the circle of \(picture) is empty") }
            try screen.pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-character-\(picture).png"), options: .atomic)
            print("IW character: \(picture)")
        }
        /// Her row in the side panel shows the same drawing, and it moves.
        func inThePanel(_ picture: String) async throws {
            app.buttons["drawer-open"].firstMatch.tap()
            let row = app.descendants(matching: .any).matching(identifier: "rail-bot-" + id).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 20), app.debugDescription)
            try await Task.sleep(for: .seconds(2))
            let screen = XCUIScreen.main.screenshot(), circle = CGRect(x: row.frame.midX - 20, y: row.frame.midY - 20, width: 40, height: 40)
            XCTAssertGreaterThanOrEqual(try Self.colours(in: screen.image, circle: row.frame), 4, "her circle in the panel is empty")
            try screen.pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("moss-engine-character-\(picture).png"), options: .atomic)
            let first = try Self.part(screen.image, circle)
            var moved = false
            for _ in 0..<30 where !moved { try await Task.sleep(for: .milliseconds(500)); moved = try Self.part(XCUIScreen.main.screenshot().image, circle) != first }
            XCTAssertTrue(moved, "she doesn't move in the panel")
            print("IW character: \(picture), moves: \(moved)")
        }
        // For one look: the circle from her page's start on, picture after picture.
        try await open(nil, says: "MOSS", picture: "none-light")
        let place = top.frame
        func f(_ d: Date) -> String { String(format: "%.2f", d.timeIntervalSince1970.truncatingRemainder(dividingBy: 1000)) }
        for (n, load) in [(1, 8), (2, 8), (3, 8), (4, 8), (5, 8), (6, 8)] {
            for figure in n == 3 ? ["alpha", "alpha-vrm"] : ["alpha-vrm"] {
                _ = try await harness.run("giveCharacter", ["bot": id, "figure": figure])
                _ = try await harness.run("load", ["n": load])
                app.terminate()
                app.launchArguments = []
                app.launch()
                let began = Date()
                var said = [String](), last = -1
                while Date().timeIntervalSince(began) < 50 {
                    let at = Date(), screen = XCUIScreen.main.screenshot(), c = try Self.colours(in: screen.image, circle: place, says: false)
                    if c != last { said.append("\(f(at))-\(f(Date())):\(c)"); last = c }
                    try await Task.sleep(for: .milliseconds(60))
                }
                // The bot's face stood there from the app's first picture on: nothing empty comes after it.
                let there = said.firstIndex { !$0.hasSuffix(":1") } ?? said.count
                XCTAssertTrue(there < said.count && !said[there...].contains { $0.hasSuffix(":1") || $0.hasSuffix(":0") }, "\(figure) \(n): the circle was empty")
                print("IW CIRCLE \(figure) \(n) load \(load), began \(f(began)): " + said.joined(separator: " "))
            }
        }
        _ = try await harness.run("load", ["n": 0])
    }

    /// What MOSS and its web view's programs used, as the runner's Mac counts them.
    private struct Used { var app = 0.0, memory = 0, pageMemory = 0, process = 0; var pages: [Int: (name: String, cpu: Double)] = [:] }
    private func used(_ harness: Harness) async throws -> Used {
        var out = Used()
        let said = try await harness.run("programs") as? [[String: Any]]
        for p in try XCTUnwrap(said) {
            let cpu = (p["cpu"] as? NSNumber)?.doubleValue ?? 0, mb = (p["mb"] as? NSNumber)?.intValue ?? 0
            if p["name"] as? String == "app" { out.app += cpu; out.memory += mb; out.process = (p["pid"] as? NSNumber)?.intValue ?? 0 } else { out.pages[(p["pid"] as? NSNumber)?.intValue ?? 0] = (p["name"] as? String ?? "?", cpu); out.pageMemory += mb }
        }
        return out
    }
    /// What each of the web view's programs used of the processor in five seconds, in seconds. (Each by itself: the system starts a spare one now and then and ends it again,
    /// and a sum of all of them took that for her drawing, once even for less than nothing.)
    private struct Drawn {
        var each: [Int: (name: String, uses: Double)] = [:], said = ""
        func uses(_ hers: [Int]) -> Double { hers.reduce(0) { $0 + (each[$1]?.uses ?? 0) } }
        /// Hers, where she stands in front: the page and the graphics program that work the most.
        var hers: [Int] { ["page", "graphics"].compactMap { name in each.filter { $0.value.name == name && $0.value.uses >= 0.02 }.max { $0.value.uses < $1.value.uses }?.key } }
    }
    private func draws(_ harness: Harness) async throws -> Drawn {
        let from = try await used(harness).pages, began = Date()
        try await Task.sleep(for: .seconds(5))
        let to = try await used(harness).pages, long = Date().timeIntervalSince(began)
        var out = Drawn()
        for (pid, was) in from { if let now = to[pid] { out.each[pid] = (was.name, (now.cpu - was.cpu) / long * 5) } }
        let each = out.each.sorted { $0.key < $1.key }.map { "\($0.value.name) \($0.key): \(String(format: "%.3f", $0.value.uses))" }
        let ended = from.filter { to[$0.key] == nil }.map { "\($0.value.name) \($0.key) ended" }, came = to.filter { from[$0.key] == nil }.map { "\($0.value.name) \($0.key) began" }
        out.said = (each + ended + came).joined(separator: ", ")
        return out
    }

    /// A long chat read back with her at its top, a 2D one and a 3D one, beside the same chat without her: the app stays up, its frames take no longer, and
    /// she draws nothing while the chat is away or the app is behind another. What the app takes of the memory is said, for a page of the chat and for all of it.
    func testALongChatIsReadBackUnderHer() async throws {
        guard ProcessInfo.processInfo.environment["MOSS_IW_ENGINE"] == "1" else { throw XCTSkip("no engine on this machine (MOSS_IW_ENGINE=1)") }
        let harness = Harness()
        try await harness.open()
        defer { harness.close() }
        let bot = try await harness.run("longChat", ["name": "Fern", "messages": 240]) as? [String: Any], id = try XCTUnwrap(bot?["id"] as? String)
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
        let top = element("bot-top-name"), page = app.scrollViews["conversation-transcript"], earlier = app.buttons["Show earlier messages"]
        func stands(_ says: String?, _ when: String) {
            guard let says else { return }
            XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", says), object: top)], timeout: 120), .completed, "\(when): she isn't there: \(String(describing: top.value))")
        }
        _ = try await harness.run("lessMotion", ["on": false])
        // Its chat is opened once; every start after opens it again.
        _ = try await harness.run("appearance", ["dark": false])
        // (The Mac's keyboard counts as one at the phone: the message field would have the keys all the time, and the bar at the foot be away.)
        let plain = ["-MossAttachedKeyboard", "none"]
        app.terminate(); app.launchArguments = plain; app.launch()
        XCTAssertTrue(top.waitForExistence(timeout: 90), app.debugDescription)
        app.buttons["drawer-open"].firstMatch.tap()
        XCTAssertTrue(element("rail-bot-" + id).waitForExistence(timeout: 30))
        element("rail-bot-" + id).tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Message 240.'")).firstMatch.waitForExistence(timeout: 60), app.debugDescription)

        /// One look at the screen: where the bot's name ends, where the way to earlier messages is, and the messages there, from the first. (In one go: asked one
        /// by one, each question reads the whole screen again.)
        struct Look { var name: CGFloat = 0, earlier: CGRect?, messages: [String] = []; var clear: Bool { earlier.map { $0.midY > name + 24 } ?? false } }
        func look() throws -> Look {
            var out = Look()
            func read(_ e: any XCUIElementSnapshot) {
                if e.identifier == "bot-top-name" { out.name = max(out.name, e.frame.maxY) }
                if e.elementType == .button, e.label == "Show earlier messages" { out.earlier = e.frame }
                if let r = e.label.range(of: "Message "), e.children.isEmpty { out.messages.append(String(e.label[r.lowerBound...].prefix(30))) }
                e.children.forEach(read)
            }
            read(try app.snapshot())
            return out
        }
        /// As a quick finger does it: some thousand points to a swipe.
        func swipe() { page.swipeDown(velocity: XCUIGestureVelocity(rawValue: 5_000)) }
        /// All of it is read: the way to earlier messages is pressed, once it stands clear of the bot's name and the chat has come to rest, until there is none.
        func readsAll(_ name: String) async throws {
            let began = Date()
            var pages = 0, swipes = 0, now = try look()
            while pages < 8 {
                for _ in 0..<40 {
                    if now.earlier == nil || now.clear { break }
                    swipe(); swipes += 1
                    now = try look()
                }
                try await Task.sleep(for: .seconds(1.5))
                now = try look()
                guard let button = now.earlier else { break }
                XCTAssertTrue(now.clear, "\(name), page \(pages + 1): the way to earlier messages: \(button) under \(now.name)")
                earlier.tap()
                pages += 1
                // The page is in once the button has gone up out of sight, or away. (Not looked at while it comes: the app says in its log what it took.)
                try await Task.sleep(for: .seconds(2))
                let asked = Date()
                now = try look()
                while now.clear, Date().timeIntervalSince(asked) < 20 { try await Task.sleep(for: .milliseconds(500)); now = try look() }
                XCTAssertFalse(now.clear, "\(name), page \(pages): the earlier messages didn't come")
            }
            func first() -> Bool { now.messages.contains { $0.hasPrefix("Message 1. ") } }
            for _ in 0..<30 where !first() { swipe(); swipes += 1; now = try look() }
            print("IW long chat, \(name): \(pages) pages were asked for, with \(swipes) swipes in \(Int(Date().timeIntervalSince(began))) s; the first there: \(now.messages.prefix(4))")
            XCTAssertTrue(first(), "\(name): the chat's first message isn't there after \(pages) pages; there is \(now.messages.prefix(4))")
        }

        var took: [String: [Int]] = [:]
        /// `goesOn`: the app is used after it, so XCTest starts it.
        func readsBack(_ figure: String?, says: String?, _ name: String, still: Bool = false, goesOn: Bool = false) async throws {
            _ = try await harness.run("giveCharacter", figure.map { ["bot": id, "figure": $0] } ?? ["bot": id])
            // The app begins by itself, once she stands, and writes down how it went and who stood at the chat's top: nobody looks at it meanwhile, for a look
            // at the screen stops its frames.
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("read-back-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: file) }
            let arguments = plain + (still ? ["-stillMotion"] : []) + ["-readBack", "1000", "-readBackAfter", "15", "-readBackFile", file.path] + (says.map { ["-readBackUnder", $0] } ?? [])
            if goesOn { app.terminate(); app.launchArguments = arguments; app.launch() } else { _ = try await harness.run("openApp", ["args": arguments]) }
            var said = ""
            let end = Date().addingTimeInterval(240)
            while said.isEmpty, Date() < end { try await Task.sleep(for: .milliseconds(500)); said = (try? String(contentsOf: file, encoding: .utf8)) ?? "" }
            print("IW long chat, \(name): \(said)")
            let who = says ?? "nobody"
            XCTAssertTrue(said.contains("at the chat's top first \(who), then \(who)."), "\(name): who stood at the chat's top as it was read back: \(said.isEmpty ? app.debugDescription : said)")
            func number(_ after: String) -> Int { said.range(of: after).flatMap { Int(said[$0.upperBound...].prefix { $0.isNumber }) } ?? -1 }
            XCTAssertGreaterThan(number("went "), 500, "\(name): it scrolled")
            XCTAssertGreaterThan(number("middle "), 0, "\(name): no frame was measured: \(said)")
            took[name, default: []].append(number("middle "))
        }
        // One start differs from another by more than she costs: three of each, by turns, and the middle one of each three is judged, at the end. (The third one
        // of hers, and of the chat without her, is the one that goes on.)
        let kinds: [(figure: String?, says: String?, name: String)] = [(nil, nil, "without her"), ("alpha", "MOSS", "2D"), ("alpha-vrm", "MOSS (3D)", "3D")]
        // And without her with the bot's own face standing still: what the moving face takes, which she stands in place of.
        let face = "without her, her bot's face still"
        for _ in 0..<2 {
            for k in kinds { try await readsBack(k.figure, says: k.says, k.name) }
            try await readsBack(nil, says: nil, face, still: true)
        }
        try await readsBack(nil, says: nil, face, still: true)

        for (figure, says, name) in [("alpha", "MOSS", "2D"), ("alpha-vrm", "MOSS (3D)", "3D")] {
            try await readsBack(figure, says: says, name, goesOn: true)
            // All of the chat, and what it takes.
            let short = try await used(harness)
            try await readsAll(name)
            stands(says, "\(name), at the chat's beginning")
            let long = try await used(harness)
            XCTAssertEqual(long.process, short.process, "\(name): the app ended")
            print("IW long chat, \(name): the app \(short.memory) MB with 60 messages, \(long.memory) MB with 240; her page's programs \(short.pageMemory) and \(long.pageMemory) MB")

            // Away: another tab, then another app.
            // Hers are looked for again each time she is back: another tab closes her page, and she comes anew, in another program.
            var hers: [Int] = [], missing: [String] = []
            func said(_ when: String, _ d: Drawn) { print("IW long chat, \(name), \(when): \(d.said)") }
            func ahead(_ when: String) async throws -> Double { let d = try await draws(harness); hers = d.hers; said(when, d); return d.uses(hers) }
            func uses(_ when: String, closed: Bool = false) async throws -> Double {
                let d = try await draws(harness)
                said(when, d)
                if !closed, !hers.contains(where: { d.each[$0]?.name == "page" }) { missing.append(when) }
                return d.uses(hers)
            }
            let front = try await ahead("in front")
            XCTAssertTrue(app.otherElements["phone-tabs"].buttons["Routines"].waitForExistence(timeout: 20), "the bar at the foot isn't there; the keyboard is up: \(app.keyboards.firstMatch.exists)")
            app.otherElements["phone-tabs"].buttons["Routines"].tap()
            XCTAssertTrue(app.navigationBars["Routines"].waitForExistence(timeout: 20))
            try await Task.sleep(for: .seconds(2))
            let tab = try await uses("behind another tab", closed: true)
            app.otherElements["phone-tabs"].buttons["Chat"].tap()
            stands(says, "\(name), back from another tab")
            let back = try await ahead("back from another tab")
            XCUIDevice.shared.press(.home)
            // (Followed for a while: what the system does once as it puts an app away isn't drawing, and drawing would go on.)
            var away: [Double] = []
            for _ in 0..<4 { away.append(try await uses("behind another app")) }
            let behind = away[3]
            app.activate()
            stands(says, "\(name), back in front")
            let open = try await ahead("back in front")
            print("IW long chat, \(name): her page used \(front) s of processor in 5 s in front, \(tab) s behind another tab, and behind another app \(away.map { String(format: "%.3f", $0) }.joined(separator: ", ")) s in four times 5 s one after the other")
            XCTAssertGreaterThan(front, 0.05, "\(name): she draws in front")
            XCTAssertLessThan(tab, front / 4, "\(name): she draws behind another tab")
            XCTAssertGreaterThan(min(back, open), 0.05, "\(name): she draws once she is back: \(back), \(open)")
            XCTAssertLessThan(behind, back / 4, "\(name): she still draws behind another app after 15 s: \(away)")

            // Under a page that lies over the chat.
            app.buttons["drawer-open"].firstMatch.tap()
            XCTAssertTrue(app.buttons["rail-settings"].waitForExistence(timeout: 20))
            app.buttons["rail-settings"].tap()
            XCTAssertTrue(app.buttons["rail-settings"].waitForNonExistence(timeout: 20), "Settings lie over the panel")
            try await Task.sleep(for: .seconds(2))
            let under = try await uses("under Settings")
            print("IW long chat, \(name): her page used \(under) s of processor in 5 s under Settings")
            XCTAssertLessThan(under, open / 4, "\(name): she draws under Settings")
            XCTAssertTrue(missing.isEmpty, "\(name): her page's program wasn't there, so nothing is said of her: \(missing)")

            // With less motion she stands still: the edge of her hair beside her face, which a blink and her mouth leave as it is, is the same picture again and again.
            // (The 3D one: of the 2D one nothing moves by itself but her eyes, her mouth and her shoulders, which the chat's top doesn't show. That she is told is
            // for her page's own rows.)
            guard name == "3D" else { continue }
            func hair() throws -> Data { try Self.part(XCUIScreen.main.screenshot().image, CGRect(x: top.frame.midX + 21, y: top.frame.minY + 5, width: 14, height: 34)) }
            func moves() async throws -> Bool {
                let first = try hair()
                for _ in 0..<12 { try await Task.sleep(for: .milliseconds(400)); if try hair() != first { return true } }
                return false
            }
            func again(less: Bool) async throws -> (moves: Bool, uses: Double) {
                app.terminate()
                _ = try await harness.run("lessMotion", ["on": less])
                app.launchArguments = plain
                app.launch()
                XCTAssertTrue(top.waitForExistence(timeout: 90), app.debugDescription)
                stands(says, "\(name), less motion \(less)")
                try await Task.sleep(for: .seconds(3))
                let moved = try await moves(), now = try await draws(harness)
                return (moved, now.uses(now.hers))
            }
            let still = try await again(less: true), lively = try await again(less: false)
            print("IW long chat, \(name): with less motion her hair moves: \(still.moves), her page uses \(still.uses) s in 5 s; without: \(lively.moves), \(lively.uses) s")
            XCTAssertFalse(still.moves, "\(name): she moves although less motion is asked for")
            XCTAssertTrue(lively.moves, "\(name): this row can't see her move")
        }
        // The same measure of the chat alone, to know what is the chat's and what is hers.
        try await readsBack(nil, says: nil, "without her", goesOn: true)
        let short = try await used(harness)
        try await readsAll("without her")
        let long = try await used(harness)
        print("IW long chat, without her: the app \(short.memory) MB with 60 messages, \(long.memory) MB with 240")

        func middle(_ name: String) -> Int { let all = took[name, default: []].sorted(); return all.count == 3 ? all[1] : -1 }
        for name in kinds.map(\.name) + [face] {
            print("IW long chat, \(name): the middle frame of three reads back \(took[name, default: []].map(String.init).joined(separator: ", ")) ms, judged by \(middle(name)) ms")
            XCTAssertGreaterThan(middle(name), 0, "\(name): three were measured: \(took)")
        }
        for k in kinds.dropFirst() { XCTAssertLessThanOrEqual(middle(k.name), middle("without her") + 17, "\(k.name): the chat's frames take longer while she draws: \(took)") }
    }
}
