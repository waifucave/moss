import XCTest

@MainActor
final class PhoneTabRowUITests: XCTestCase {
    func testHeaderAndTabRowUseTheWindowSafeAreaOnce() throws {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "session" : "conversation", "-scenario", "quiet", "-measurePageEdges", "-stillMotion"]
        app.launch()
        let marker = app.descendants(matching: .any)["window-safe-edges"]
        let leading = app.buttons[code ? "sidebar-open" : "drawer-open"]
        let trailing = app.buttons[code ? "session-more" : "bell"]
        let tab = app.otherElements["phone-tabs"]
        XCTAssertTrue(marker.waitForExistence(timeout: 30))
        XCTAssertTrue(leading.waitForExistence(timeout: 10))
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        let edges = marker.label.split(separator: ",").compactMap { Double($0) }
        guard edges.count == 2 else { return XCTFail("Missing window safe area") }
        print("IW safe edges \(edges) controls \(leading.frame) \(trailing.frame) tab \(tab.frame)")
        // A coding session's header stands where the system's bar has its buttons on the other pages.
        XCTAssertEqual(leading.frame.minY, CGFloat(edges[0]) + (code ? 0 : 4), accuracy: code ? 1 : 3)
        XCTAssertEqual(leading.frame.midY, trailing.frame.midY, accuracy: 1)
        let safeBottom = CGFloat(edges[1])
        let target = max(safeBottom, app.windows.firstMatch.frame.maxY - 24)
        XCTAssertEqual(tab.frame.maxY, target, accuracy: 3)
        let title = app.descendants(matching: .any)[code ? "session-title" : "bot-top-name"]
        XCTAssertTrue(title.exists)
        if code {
            XCTAssertEqual(title.frame.minX, leading.frame.maxX + 12, accuracy: 2)
            XCTAssertLessThanOrEqual(title.frame.maxX, trailing.frame.minX - 10)
            XCTAssertEqual(title.frame.midY, leading.frame.midY, accuracy: 2)
            XCTAssertGreaterThan(title.frame.height, 30)
        } else {
            XCTAssertEqual(title.frame.midX, app.windows.firstMatch.frame.midX, accuracy: 2)
            XCTAssertGreaterThan(title.frame.maxY, leading.frame.maxY)
            XCTAssertLessThan(title.frame.maxY, leading.frame.maxY + 75)
        }
    }

    func testLongConversationTitleLeavesTheFirstRowClear() {
        continueAfterFailure = false
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        var ordinary: CGFloat = 0
        for large in [false, true] {
            app.launchArguments = ["-screen", code ? "session" : "conversation", "-scenario", "longNames",
                                   "-open", code ? "ln1" : "longbot", "-scrollTop", "-stillMotion", "-moss.phone.language", "en"]
            if large { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
            app.launch()
            let title = app.descendants(matching: .any)[code ? "session-title" : "bot-top-name"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 40))
            XCTAssertEqual(title.label, code ? "Move the whole settings page to the new form component and delete the old form folder afterwards" : "Quarterly Receipts And Travel Planning Helper")
            let divider = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "(\\w+ )?[0-9]{1,2}:[0-9]{2}.*")).firstMatch
            XCTAssertTrue(divider.waitForExistence(timeout: 10))
            print("IW heading \(title.frame) first row \(divider.frame) large \(large)")
            XCTAssertGreaterThanOrEqual(divider.frame.minY, title.frame.maxY - 1)
            if large { XCTAssertGreaterThan(title.frame.height, ordinary + 40) }
            else { ordinary = title.frame.height }
            app.terminate()
        }
    }

    func testTapAndDragSelectTheReleaseSlot() {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let names = code ? ["Home", "Canvas", "Environments"] : ["Chat", "Routines", "Library", "More"]
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet"]
        app.launch()
        let row = app.otherElements["phone-tabs"]
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        XCTAssertEqual(row.elementType, .other)
        XCTAssertFalse(app.segmentedControls["phone-tabs"].exists)
        let original = row.frame
        var phase = "initial"
        let composer: XCUIElement = code ? app : app.descendants(matching: .any)["chrome-composer"]
        lazy var field = composer.textViews.firstMatch.exists ? composer.textViews.firstMatch : composer.textFields.firstMatch
        func button(_ index: Int) -> XCUIElement { row.buttons[names[index]] }
        func check(_ index: Int) {
            let item = button(index)
            XCTAssertTrue(item.waitForExistence(timeout: 20))
            XCTAssertTrue(item.wait(for: \.isSelected, toEqual: true, timeout: 10))
            XCTAssertEqual(row.buttons.count, names.count)
            let page: XCUIElement
            if index == 0 {
                page = code ? app.staticTexts["What shall we work on?"] : app.descendants(matching: .any)["bot-top-name"]
            } else if names[index] == "More" {
                // (What a bot remembers is in its settings since 2026-12-24; the page begins with its plugins.)
                page = app.descendants(matching: .any)["place-plugins"]
            } else {
                page = app.navigationBars[names[index]]
            }
            XCTAssertTrue(page.waitForExistence(timeout: 10), "The matching page opens")
            XCTAssertFalse(app.buttons["rail-settings"].exists)
            let frame = row.frame
            // Three share 252; a bot's four (its library and the page with every block, 2026-12-24) have 68 each.
            let slot: CGFloat = names.count < 4 ? 84 : 68
            XCTAssertEqual(frame.width, slot * CGFloat(names.count), accuracy: 2)
            XCTAssertEqual(frame.height, 44, accuracy: 1)
            XCTAssertEqual(item.frame.width, slot, accuracy: 1)
            XCTAssertGreaterThanOrEqual(item.frame.height, 44)
            XCTAssertEqual(row.buttons.allElementsBoundByIndex.filter { $0.isSelected }.count, 1)
            XCTAssertEqual(item.frame.midX, frame.minX + (CGFloat(index) + 0.5) * slot, accuracy: 4)
            print("IW picker \(code ? "code" : "moss") \(phase) \(names[index]) frame=\(frame)")
            XCTAssertEqual(frame, original, "The same control stays fixed across tabs and keyboard dismissal")
            XCTAssertEqual(app.otherElements.matching(identifier: "phone-tabs").count, 1)
            if index == 0 {
                XCTAssertTrue(field.waitForExistence(timeout: 10))
                XCTAssertLessThanOrEqual(field.frame.maxY, frame.minY)
            }
        }
        check(0)
        button(1).tap()
        check(1)
        let middle = CGVector(dx: 0.5, dy: 0.5)
        button(1).coordinate(withNormalizedOffset: middle).press(forDuration: 0.15,
            thenDragTo: button(2).coordinate(withNormalizedOffset: middle), withVelocity: .slow, thenHoldForDuration: 1.0)
        check(2)
        button(2).coordinate(withNormalizedOffset: middle).press(forDuration: 0.15,
            thenDragTo: button(0).coordinate(withNormalizedOffset: middle), withVelocity: .slow, thenHoldForDuration: 1.0)
        check(0)

        // A fast rightward scrub must not reveal the drawer, and leaving
        // the row vertically cancels rather than opening the nearest page.
        button(0).coordinate(withNormalizedOffset: middle).press(forDuration: 0.05,
            thenDragTo: button(2).coordinate(withNormalizedOffset: middle), withVelocity: .fast, thenHoldForDuration: 0)
        check(2)
        button(2).coordinate(withNormalizedOffset: middle).press(forDuration: 0.15,
            thenDragTo: button(0).coordinate(withNormalizedOffset: middle).withOffset(CGVector(dx: 0, dy: -100)))
        check(2)
        button(0).tap()
        check(0)
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(row.waitForNonExistence(timeout: 10), "The keyboard temporarily hides the selector")
        if code {
            app.staticTexts["What shall we work on?"].tap()
        } else {
            app.scrollViews["conversation-transcript"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.35)).tap()
        }
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        phase = "after-keyboard"
        check(0)
        for index in Array(1..<names.count) + [0] {
            button(index).tap()
            check(index)
        }
    }

    /// Sample the empty part of the Home field, away from both the hint
    /// and the pill rim. A horizontal rule is an abrupt step across a row.
    private func checkHomeField(_ app: XCUIApplication, in shot: XCUIScreenshot) throws {
        let field = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let frame = field.frame
        let image = try XCTUnwrap(shot.image.cgImage)
        let scale = CGFloat(image.width) / app.windows.firstMatch.frame.width
        let region = CGRect(x: frame.minX + frame.width * 0.18, y: frame.midY - 14,
                            width: frame.width * 0.1, height: 28)
        let sample = try XCTUnwrap(image.cropping(to: region.applying(CGAffineTransform(scaleX: scale, y: scale)).integral))
        let w = sample.width, h = sample.height
        var pixels = [UInt8](repeating: 0, count: w * h)
        try pixels.withUnsafeMutableBytes { raw in
            let context = try XCTUnwrap(CGContext(data: raw.baseAddress, width: w, height: h,
                bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0))
            context.draw(sample, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        let rows = (0..<h).map { y in
            pixels[(y * w)..<((y + 1) * w)].reduce(0) { $0 + Int($1) } / w
        }
        let step = zip(rows, rows.dropFirst()).map { abs($0 - $1) }.max() ?? 0
        print("IW Home field largest row step \(step)")
        XCTAssertLessThanOrEqual(step, 8, "No line beneath the Message hint")
    }

    /// The CI picture script captures the simulator from outside XCTest during the hold.
    func testHoldTabLensForPicture() throws {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        for appearance in ["light", "dark"] {
            app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet"]
                + (appearance == "dark" ? ["-dark"] : [])
            app.launch()
            let row = app.otherElements["phone-tabs"]
            XCTAssertTrue(row.waitForExistence(timeout: 30))
            let first = row.buttons.element(boundBy: 0)
            XCTAssertTrue(first.wait(for: \.isSelected, toEqual: true, timeout: 10))
            let folder = FileManager.default.temporaryDirectory
            let rest = folder.appendingPathComponent("moss-native-rest-\(appearance).png")
            let shot = XCUIScreen.main.screenshot()
            try shot.pngRepresentation.write(to: rest, options: .atomic)
            if code { try checkHomeField(app, in: shot) }
            let slots = CGFloat(code ? 3 : 4)
            let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.5 / slots, dy: 0.5))
            // Hold off-centre so the picture distinguishes tracking from snapping.
            let to = row.coordinate(withNormalizedOffset: CGVector(dx: 1.74 / slots, dy: 0.5))
            let marker = folder.appendingPathComponent("moss-native-row-hold-\(appearance)")
            try Data().write(to: marker)
            from.press(forDuration: 0.2, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 12)
            XCTAssertTrue(row.buttons.element(boundBy: 1).wait(for: \.isSelected, toEqual: true, timeout: 10))
            // A continuous return sweep gives the picture runner both the
            // lens crossing an icon and the spring settling after release.
            let center = row.coordinate(withNormalizedOffset: CGVector(dx: 1.5 / slots, dy: 0.5))
            center.press(forDuration: 0.3, thenDragTo: from, withVelocity: XCUIGestureVelocity(rawValue: 75),
                         thenHoldForDuration: 0.4)
            XCTAssertTrue(first.wait(for: \.isSelected, toEqual: true, timeout: 10))
            XCTAssertTrue(first.isHittable)
            // Hold on the original page, then traverse every name in
            // one gesture. Only the last destination should open on release.
            let last = row.coordinate(withNormalizedOffset: CGVector(dx: 1 - 0.5 / slots, dy: 0.5))
            from.press(forDuration: 1.0, thenDragTo: last, withVelocity: XCUIGestureVelocity(rawValue: 75),
                       thenHoldForDuration: 0.5)
            let end = row.buttons.element(boundBy: code ? 2 : 3)
            XCTAssertTrue(end.wait(for: \.isSelected, toEqual: true, timeout: 10))
            try FileManager.default.removeItem(at: marker)
            XCTAssertTrue(end.isHittable)
            app.terminate()
        }
    }

    func testTabIconsAtLargestSizeInBothAppearances() throws {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let names = code ? ["Home", "Canvas", "Environments"] : ["Chat", "Routines", "Library", "More"]
        for dark in [false, true] {
            let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet",
                                   "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] + (dark ? ["-dark"] : [])
            app.launch()
            let row = app.otherElements["phone-tabs"]
            XCTAssertTrue(row.waitForExistence(timeout: 30))
            XCTAssertEqual(row.elementType, .other)
            XCTAssertFalse(app.segmentedControls["phone-tabs"].exists)
            XCTAssertEqual(row.buttons.count, names.count)
            XCTAssertTrue(row.buttons[names[0]].wait(for: \.isSelected, toEqual: true, timeout: 10))
            let shot = row.screenshot()
            let attachment = XCTAttachment(screenshot: shot)
            attachment.name = dark ? "Tab row, dark" : "Tab row, light"
            attachment.lifetime = .keepAlways
            add(attachment)
            let image = try XCTUnwrap(shot.image.cgImage)
            let w = image.width, h = image.height
            var gray = [UInt8](repeating: 0, count: w * h)
            try gray.withUnsafeMutableBytes { raw in
                let context = try XCTUnwrap(CGContext(data: raw.baseAddress, width: w, height: h,
                    bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0))
                context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            }
            // The unselected slots must match plain paper or black,
            // while the selected icon has a visible resting mark.
            let page = dark ? 0 : 255
            for slot in names.indices {
                let x = slot * w / names.count + w / (5 * names.count)
                let difference = abs(Int(gray[(h / 2) * w + x]) - page)
                print("IW track dark=\(dark) slot=\(slot) difference=\(difference)")
                if slot == 0 { XCTAssertGreaterThan(difference, 8) }
                else { XCTAssertLessThanOrEqual(difference, 3) }
            }
            for (i, name) in names.enumerated() {
                let item = row.buttons[name]
                XCTAssertTrue(item.exists && item.isHittable)
                XCTAssertEqual(item.label, name)
                // Sample just the icon at the centre of each slot.
                let mid = (2 * i + 1) * w / (2 * names.count)
                var samples = [UInt8]()
                for y in (h / 4)..<(3 * h / 4) {
                    for x in (mid - w / 22)..<(mid + w / 22) { samples.append(gray[y * w + x]) }
                }
                let span = Int(samples.max() ?? 0) - Int(samples.min() ?? 0)
                print("IW tab row \(dark ? "dark" : "light") \(name) \(item.frame) icon range \(span)")
                XCTAssertGreaterThan(span, 40, "The image occupies the middle of the slot")
            }
            app.terminate()
        }
    }
}
