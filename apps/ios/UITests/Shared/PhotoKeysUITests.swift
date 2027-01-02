import CryptoKit
import UIKit
import XCTest

/// The photos in the keyboard's place on an iPhone, in both apps: as high as the keyboard, over the tabs, with the message box where it was. The photos in them
/// are the simulator's own six, drawn by Apple's picker.
@MainActor
final class PhotoKeysUITests: XCTestCase {
    private var code: Bool { Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode") }
    private lazy var app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
    private var screen: CGRect { app.windows.firstMatch.frame }
    private func any(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    private var bar: XCUIElement { any("chrome-composer") }
    /// The message's own field, by its name: the photos under it have a search, and Apple's picker one of its own that isn't shown.
    private var field: XCUIElement {
        let own = NSPredicate(format: "label == %@", code ? "Work on Studio" : "Message Ember")
        let high = bar.textViews.matching(own).firstMatch
        return high.exists ? high : bar.textFields.matching(own).firstMatch
    }
    private var card: XCUIElement { any("photo-panel") }
    private var tabs: XCUIElement { app.otherElements["phone-tabs"] }
    private var keys: XCUIElement { app.keyboards.firstMatch }
    private func item(_ title: String) -> XCUIElement { app.menuItems[title].exists ? app.menuItems[title] : app.buttons[title] }
    /// The pictures in the message box.
    private var carried: Int { app.buttons.matching(NSPredicate(format: "label == 'Show picture'")).count }
    private var photos: XCUIElementQuery { card.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo,'")) }

    override func setUp() { continueAfterFailure = false }
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        AuditRunner.printScreen("photos-\(code ? "code" : "moss")-failure-\(name.filter(\.isLetter))", header: nil)
        super.record(issue)
    }

    private func launch(_ more: [String] = [], language: String = "en") {
        app.launchArguments = (code ? ["-screen", "session", "-open", "c2"] : ["-screen", "conversation", "-open", "ember"]) + ["-scenario", "quiet", "-stillMotion", "-moss.phone.language", language] + more
        app.launch()
        // (Its name is another one in Japanese.)
        if language == "en" { XCTAssertTrue(field.waitForExistence(timeout: 40)) }
    }
    /// A press in the plus menu, as a person does it.
    private func openPhotos() {
        app.buttons["Add to message"].tap()
        XCTAssertTrue(item("Photos").waitForExistence(timeout: 10), "the plus opens its menu")
        Thread.sleep(forTimeInterval: 0.8)
        item("Photos").tap()
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the photos come up")
    }
    /// Apple's own note about what an app sees stands over the photos the first time.
    private func answersTheNote() {
        // (On a busy machine Apple's picker takes ten seconds and more to come up.)
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertTrue(card.activityIndicators.firstMatch.waitForNonExistence(timeout: 60), "the photos have come")
        let ok = app.buttons["OK"].firstMatch
        if ok.waitForExistence(timeout: 8) {
            let had = carried, place = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: card.frame.midX, dy: card.frame.minY + card.frame.height * 0.61))
            ok.tap()
            // (What is said of its place can be an older one: then it is pressed where it stands. Where it had gone already that is a photo, taken out again.)
            if !ok.waitForNonExistence(timeout: 4) {
                place.tap()
                Thread.sleep(forTimeInterval: 2)
                if carried > had { place.tap(); holds("the photo is out again") { self.carried == had } }
            }
        }
        XCTAssertTrue(photos.firstMatch.waitForExistence(timeout: 20), app.debugDescription)
        Thread.sleep(forTimeInterval: 1.5)
    }
    /// Lowered, Apple's picker gets its three again as soon as it has its height: a moment on a phone, some seconds here.
    private func standThree() {
        Thread.sleep(forTimeInterval: 4)
        XCTAssertTrue(card.activityIndicators.firstMatch.waitForNonExistence(timeout: 30))
    }
    /// The number on the picked photo at this place stands on the bot's colour (a coding session: blue), not on the app's own black or, in the dark, white, where it can't be read.
    private func numberHasItsColour(_ n: Int, file: StaticString = #filePath, line: UInt = #line) {
        Thread.sleep(forTimeInterval: 1)
        let side = card.frame.width / 3, whole = XCUIScreen.main.screenshot().image
        let at = CGPoint(x: card.frame.minX + CGFloat(n % 3 + 1) * side - 17, y: card.frame.minY + CGFloat(n / 3 + 1) * side - 16)
        // The ground around the figure, a point a pixel.
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let small = UIGraphicsImageRenderer(size: CGSize(width: 15, height: 15), format: format).image { _ in whole.draw(at: CGPoint(x: 7.5 - at.x, y: 7.5 - at.y)) }
        var bytes = [UInt8](repeating: 0, count: 15 * 15 * 4)
        let context = CGContext(data: &bytes, width: 15, height: 15, bitsPerComponent: 8, bytesPerRow: 60, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(small.cgImage!, in: CGRect(x: 0, y: 0, width: 15, height: 15))
        var colours: [Int] = []
        for y in 0..<15 { for x in 0..<15 where (4.5...7).contains(hypot(Double(x) - 7, Double(y) - 7)) {
            let p = bytes[(y * 15 + x) * 4..<(y * 15 + x) * 4 + 3].map(Int.init)
            colours.append(p.max()! - p.min()!)
        } }
        let middle = colours.sorted()[colours.count / 2]
        print("IW NUMBER \(code ? "code" : "moss") \(n) at \(at): \(middle)")
        XCTAssertGreaterThan(middle, 80, "the number of photo \(n) stands on a colour", file: file, line: line)
    }
    /// The photo at this place, three in a row. What Apple's picker says of a photo's place and size counts from its own corner and can be of an earlier moment,
    /// so it is pressed where it is drawn: with five in a row the sixth, and the second one of the second row, would be no photo there.
    private func press(_ n: Int) {
        let side = card.frame.width / 3, at = CGPoint(x: card.frame.minX + (CGFloat(n % 3) + 0.5) * side, y: card.frame.minY + (CGFloat(n / 3) + 0.62) * side)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.x, dy: at.y)).tap()
    }
    private func holds(_ what: String, _ done: () -> Bool) {
        for _ in 0..<60 where !done() { Thread.sleep(forTimeInterval: 0.25) }
        XCTAssertTrue(done(), what)
    }

    /// (Named to run first: it then meets an app that was never opened before, as the person's own once did, when the tabs stayed under the photos.)
    func testAFreshAppsPhotosStandOverTheTabsAndGoWithTheirCross() {
        launch()
        XCTAssertTrue(tabs.waitForExistence(timeout: 10))
        let rest = field.frame
        openPhotos()
        XCTAssertTrue(tabs.waitForNonExistence(timeout: 5), "the tabs are under the photos, not beside them")
        Thread.sleep(forTimeInterval: 1)
        print("IW photos \(code ? "code" : "moss") card \(card.frame) box \(field.frame) was \(rest) screen \(screen)")
        XCTAssertEqual(card.frame.maxY, screen.maxY, accuracy: 8, "down to the screen's end")
        XCTAssertLessThan(field.frame.maxY, card.frame.minY, "the message box stands on them")
        XCTAssertGreaterThan(card.frame.height, 200); XCTAssertLessThan(card.frame.height, screen.height / 2)
        picture("rest")
        app.buttons["Close photos"].tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        XCTAssertTrue(tabs.waitForExistence(timeout: 5), "the tabs are there again")
        holds("and the message box is where it was") { abs(self.field.frame.midY - rest.midY) < 2 }
    }

    func testTheyTakeTheKeyboardsPlaceAndGiveItBack() {
        launch()
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        let box = field.frame
        openPhotos()
        XCTAssertTrue(keys.waitForNonExistence(timeout: 5), "the keyboard is gone")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(field.frame.minY, box.minY, accuracy: 2, "the message box stays where it stood over the keys")
        picture("keys")
        field.tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10), "the keyboard is back")
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "and the photos are gone")
        holds("with the message box still there") { abs(self.field.frame.minY - box.minY) < 2 }
        // A press on the chat puts the keyboard, and the photos, away.
        openPhotos()
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: screen.midX, dy: screen.height * 0.3)).tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        XCTAssertTrue(tabs.waitForExistence(timeout: 5))
    }

    func testAPressPutsAPhotoInAndAnotherTakesItOut() {
        launch(["-draft", "Look"])
        openPhotos()
        answersTheNote()
        press(0)
        holds("one is in the message") { self.carried == 1 }
        press(1)
        holds("and a second") { self.carried == 2 }
        picture("picked")
        numberHasItsColour(1)
        press(0)
        holds("another press takes one out") { self.carried == 1 }
        // Its cross in the message takes it out of the photos too: pressed there it goes in again.
        app.buttons.matching(NSPredicate(format: "label == 'Remove picture'")).firstMatch.tap()
        holds("none is left") { self.carried == 0 }
        Thread.sleep(forTimeInterval: 1)
        press(1)
        holds("it can be picked again") { self.carried == 1 }
        // Closed and opened again, it is still picked: a press takes it out.
        app.buttons["Close photos"].tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        XCTAssertEqual(carried, 1)
        openPhotos()
        answersTheNote()
        picture("again")
        // Pulled up and lowered again they stand as before.
        app.buttons["Show more photos"].tap()
        XCTAssertTrue(app.buttons["Show fewer photos"].waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 2)
        app.buttons["Show fewer photos"].tap()
        XCTAssertTrue(app.buttons["Show more photos"].waitForExistence(timeout: 10))
        standThree()
        picture("low-picked")
        press(1)
        holds("it was known as picked") { self.carried == 0 }
        press(5)
        holds("the sixth ends the second row, and goes along") { self.carried == 1 }
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "sending puts the photos away")
        holds("the message took it along") { self.carried == 0 }
    }

    /// Three are in the message already; the simulator has six photos.
    func testOneMoreThanAMessageCarriesIsRefusedInWords() {
        launch(["-attachPhotos"])
        holds("three are there") { self.carried == 3 }
        openPhotos()
        answersTheNote()
        for n in 0..<5 { press(n); holds("\(n + 4) are there") { self.carried >= min(n + 4, 5) } }
        Thread.sleep(forTimeInterval: 2)
        XCTAssertFalse(app.staticTexts["A message can carry 8 pictures."].exists)
        press(5)
        XCTAssertTrue(app.staticTexts["A message can carry 8 pictures."].waitForExistence(timeout: 10))
        picture("full")
    }

    func testTheirSearchStandsOverTheKeyboardAndEnds() {
        launch()
        openPhotos()
        answersTheNote()
        let low = card.frame.height
        app.buttons["Search photos"].tap()
        XCTAssertTrue(keys.waitForExistence(timeout: 10), "the search's keys come up")
        let words = card.textFields["Search photos"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertGreaterThan(card.frame.height, low + 60, "the photos take the room over the keys")
        XCTAssertLessThanOrEqual(words.frame.maxY, keys.frame.minY + 1, "what is looked for stands over the keys")
        print("IW photos \(code ? "code" : "moss") search card \(card.frame) box \(field.frame) words \(words.frame) keys \(keys.frame)")
        holds("the message box stands on them") { self.field.frame.maxY <= self.card.frame.minY + 1 }
        words.typeText("flower")
        Thread.sleep(forTimeInterval: 2)
        picture("search")
        app.buttons["End search"].tap()
        XCTAssertTrue(keys.waitForNonExistence(timeout: 5))
        // (As high as the keyboard, which has now stood here: before it was its usual height.)
        holds("they are as low as before") { abs(self.card.frame.height - low) < 24 }
        XCTAssertTrue(card.activityIndicators.firstMatch.waitForNonExistence(timeout: 60))
        XCTAssertTrue(photos.firstMatch.waitForExistence(timeout: 20), "all photos are there again")
        Thread.sleep(forTimeInterval: 1.5)
        picture("searched")
        XCTAssertFalse(tabs.exists)
        press(5)
        holds("three in a row: the sixth ends the second one") { self.carried == 1 }
    }

    func testPulledUpTheyShowMoreAndLoweredTheyStandAsBefore() {
        launch()
        openPhotos()
        answersTheNote()
        let low = card.frame.height
        app.buttons["Show more photos"].tap()
        holds("they stand higher") { self.card.frame.height > low + 60 }
        XCTAssertEqual(carried, 0, "the press on the handle is not the photo's under it")
        picture("up")
        app.buttons["Show fewer photos"].tap()
        holds("and low again") { abs(self.card.frame.height - low) < 2 }
        standThree()
        picture("low")
        press(5)
        holds("still three in a row: the sixth ends the second one") { self.carried == 1 }
    }

    private func audit(largest: Bool, dark: Bool = false) throws {
        let name = "photos" + (dark ? "-dark" : "")
        let arguments = (code ? ["-screen", "session", "-open", "c2"] : ["-screen", "conversation", "-open", "ember"]) + ["-scenario", "quiet", "-draft", "A short note", "-moss.phone.language", "en"] + (dark ? ["-dark"] : [])
        try AuditRunner.run(bundleID: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios", scene: (name, arguments), size: largest ? AuditRunner.largest : nil, in: self, opens: { _ in
            XCTAssertTrue(self.field.waitForExistence(timeout: 40))
            self.openPhotos()
            self.answersTheNote()
            Thread.sleep(forTimeInterval: 2)
        })
    }
    func testAuditDefaultSize() throws { try audit(largest: false) }
    func testAuditLargestSize() throws { try audit(largest: true) }
    func testAuditDark() throws { try audit(largest: false, dark: true) }

    /// For the picture job alone (Scripts/pictures.sh, `photo-keys`).
    /// Pressed as soon as they show, one right after the other: both go along, and their numbers can be read on the bot's colour.
    private func pressedAtOnce(_ look: String) {
        launch(look == "dark" ? ["-dark"] : [])
        openPhotos()
        XCTAssertTrue(photos.firstMatch.waitForExistence(timeout: 60))
        XCTAssertTrue(card.activityIndicators.firstMatch.waitForNonExistence(timeout: 60), "the photos have come")
        if app.buttons["OK"].firstMatch.exists { answersTheNote() }
        press(0)
        press(1)
        holds("both are in the message") { self.carried == 2 }
        picture("numbers-" + look)
        numberHasItsColour(0)
        numberHasItsColour(1)
    }
    func testPressedAtOnceBothGoAlongWithNumbersInTheBotsColour() { pressedAtOnce("light") }
    func testPressedAtOnceBothGoAlongWithNumbersInTheBotsColourInTheDark() { pressedAtOnce("dark") }
    /// Three in a row as they are seen: at a third and at two thirds of the card the ground shows as an upright line between two photos. With five in a row a photo is there. (What Apple's
    /// picker says of a photo's place can be an older one.)
    private func threeInARow(_ when: String, dark: Bool) {
        let shot = XCUIScreen.main.screenshot().image.cgImage!, w = shot.width, h = shot.height, k = CGFloat(w) / screen.width, ground = dark ? 0 : 255
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        let context = CGContext(data: &bytes, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(shot, in: CGRect(x: 0, y: 0, width: w, height: h))
        func bare(_ x: Int, _ y: Int) -> Bool { (0..<3).allSatisfy { abs(Int(bytes[(y * w + x) * 4 + $0]) - ground) < 26 } }
        let aside = Int(6 * k), place = card.frame
        for part in 1...2 {
            var longest = 0
            for dx in -Int(2 * k)...Int(2 * k) {
                let x = Int((place.minX + place.width * CGFloat(part) / 3) * k) + dx
                var run = 0
                for y in Int(place.minY * k)..<min(h, Int(place.maxY * k)) {
                    run = bare(x, y) && !bare(x - aside, y) && !bare(x + aside, y) ? run + 1 : 0
                    longest = max(longest, run)
                }
            }
            print("IW THREE \(code ? "code" : "moss") \(when), line \(part): \(Int(CGFloat(longest) / k)) points")
            XCTAssertGreaterThan(CGFloat(longest) / k, 25, "three in a row, \(when)")
        }
    }
    func testPictures() throws {
        let given = ProcessInfo.processInfo.environment
        guard given["MOSS_PHOTO_PICTURES"] == "1" else { return }
        continueAfterFailure = true
        let device = given["MOSS_PHOTO_DEVICE"] ?? "iphone", largest = ["-UIPreferredContentSizeCategoryName", AuditRunner.largest]
        for look in ["light", "dark"] {
            let dark = look == "dark" ? ["-dark"] : []
            func shot(_ what: String) throws {
                Thread.sleep(forTimeInterval: 2.5)
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("\(code ? "code" : "moss")-photo-keys-\(device)-\(what)-\(look).png"), options: .atomic)
            }
            for (what, more) in [("usual", []), ("largest", largest)] as [(String, [String])] {
                launch(["-draft", "Look at these"] + dark + more)
                field.tap()
                XCTAssertTrue(keys.waitForExistence(timeout: 10))
                try shot(what + "-keys")
                openPhotos()
                if what == "usual", look == "light" { try shot("note") }
                answersTheNote()
                try shot(what)
                for n in 0..<2 { press(n); holds("picked") { self.carried == n + 1 } }
                try shot(what + "-picked")
                threeInARow(what + ", picked, " + look, dark: look == "dark")
                if what == "usual" { for n in 0..<2 { numberHasItsColour(n) } }
                app.buttons["Show more photos"].tap()
                try shot(what + "-up")
                threeInARow(what + ", pulled up, " + look, dark: look == "dark")
                XCTAssertLessThanOrEqual(field.frame.maxY, card.frame.minY + 1, "the message box keeps its room over them")
                app.buttons["Show fewer photos"].tap()
                standThree()
                try shot(what + "-low")
                threeInARow(what + ", lowered, " + look, dark: look == "dark")
                app.buttons["Search photos"].tap()
                XCTAssertTrue(keys.waitForExistence(timeout: 10))
                try shot(what + "-search")
            }
            launch(["-controls", "photos"] + dark, language: "ja")
            XCTAssertTrue(card.waitForExistence(timeout: 40))
            try shot("japanese")
        }
    }

    /// The screen now, printed in the picture flow's format.
    private func picture(_ name: String) {
        Thread.sleep(forTimeInterval: 1)
        let image = XCUIScreen.main.screenshot().image
        let size = CGSize(width: 603, height: (image.size.height * 603 / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.75) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let file = "\(code ? "code" : "moss")-photos-\(name).jpg"
        print("IW @@BEGIN test \(file) \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        var rest = Substring(data.base64EncodedString())
        while !rest.isEmpty { print("IW @@D \(rest.prefix(300))"); rest = rest.dropFirst(300) }
        print("IW @@END \(file)")
    }
}
