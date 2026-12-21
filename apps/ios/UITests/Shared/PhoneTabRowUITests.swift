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
        let tab = app.segmentedControls["phone-tabs"]
        XCTAssertTrue(marker.waitForExistence(timeout: 30))
        XCTAssertTrue(leading.waitForExistence(timeout: 10))
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        let edges = marker.label.split(separator: ",").compactMap { Double($0) }
        guard edges.count == 2 else { return XCTFail("Missing window safe area") }
        print("IW safe edges \(edges) controls \(leading.frame) \(trailing.frame) tab \(tab.frame)")
        XCTAssertEqual(leading.frame.minY, CGFloat(edges[0]) + 4, accuracy: 3)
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

    func testTapAndDragSelectTheReleaseSlot() {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let names = code ? ["Home", "Canvas", "Environments"] : ["Chat", "Routines", "Files"]
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet"]
        app.launch()
        let row = app.segmentedControls["phone-tabs"]
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        XCTAssertEqual(row.elementType, .segmentedControl)
        let original = row.frame
        var phase = "initial"
        let composer: XCUIElement = code ? app : app.descendants(matching: .any)["chrome-composer"]
        lazy var field = composer.textViews.firstMatch.exists ? composer.textViews.firstMatch : composer.textFields.firstMatch
        func button(_ index: Int) -> XCUIElement { row.buttons[names[index]] }
        func check(_ index: Int) {
            let item = button(index)
            XCTAssertTrue(item.waitForExistence(timeout: 20))
            XCTAssertTrue(item.wait(for: \.isSelected, toEqual: true, timeout: 10))
            XCTAssertEqual(row.buttons.count, 3)
            let page: XCUIElement
            if index == 0 {
                page = code ? app.staticTexts["What shall we work on?"] : app.descendants(matching: .any)["bot-top-name"]
            } else {
                page = app.navigationBars[names[index]]
            }
            XCTAssertTrue(page.waitForExistence(timeout: 10), "The matching page opens")
            XCTAssertFalse(app.buttons["rail-settings"].exists)
            let frame = row.frame
            XCTAssertEqual(frame.width, 252, accuracy: 2)
            XCTAssertEqual(item.frame.midX, frame.minX + (CGFloat(index) + 0.5) * 84, accuracy: 4)
            print("IW picker \(code ? "code" : "moss") \(phase) \(names[index]) frame=\(frame)")
            XCTAssertEqual(frame, original, "The same control stays fixed across tabs and keyboard dismissal")
            XCTAssertEqual(app.segmentedControls.matching(identifier: "phone-tabs").count, 1)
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
        for index in [1, 2, 0] {
            button(index).tap()
            check(index)
        }
    }

    /// The CI picture script captures the simulator from outside XCTest during the hold.
    func testHoldNativeSegmentForPicture() throws {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
        for appearance in ["light", "dark"] {
            app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet", "-stillMotion"]
                + (appearance == "dark" ? ["-dark"] : [])
            app.launch()
            let row = app.segmentedControls["phone-tabs"]
            XCTAssertTrue(row.waitForExistence(timeout: 30))
            let first = row.buttons.element(boundBy: 0)
            XCTAssertTrue(first.wait(for: \.isSelected, toEqual: true, timeout: 10))
            let folder = FileManager.default.temporaryDirectory
            let rest = folder.appendingPathComponent("moss-native-rest-\(appearance).png")
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: rest, options: .atomic)
            let from = row.coordinate(withNormalizedOffset: CGVector(dx: 1.0 / 6, dy: 0.5))
            let to = row.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.5))
            let marker = folder.appendingPathComponent("moss-native-row-hold-\(appearance)")
            try Data().write(to: marker)
            from.press(forDuration: 0.2, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 18)
            try FileManager.default.removeItem(at: marker)
            XCTAssertTrue(row.buttons.element(boundBy: 1).wait(for: \.isSelected, toEqual: true, timeout: 10))
            app.terminate()
        }
    }

    func testNativeImagesAtLargestSizeInBothAppearances() throws {
        let code = Bundle(for: Self.self).bundleURL.lastPathComponent.contains("MOSSCode")
        let names = code ? ["Home", "Canvas", "Environments"] : ["Chat", "Routines", "Files"]
        for dark in [false, true] {
            let app = XCUIApplication(bundleIdentifier: code ? "com.waifucave.moss.code.ios" : "com.waifucave.moss.ios")
            app.launchArguments = ["-screen", code ? "home" : "conversation", "-scenario", "quiet",
                                   "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] + (dark ? ["-dark"] : [])
            app.launch()
            let row = app.segmentedControls["phone-tabs"]
            XCTAssertTrue(row.waitForExistence(timeout: 30))
            XCTAssertEqual(row.elementType, .segmentedControl)
            XCTAssertEqual(row.buttons.count, 3)
            XCTAssertTrue(row.buttons[names[0]].wait(for: \.isSelected, toEqual: true, timeout: 10))
            let shot = row.screenshot()
            let attachment = XCTAttachment(screenshot: shot)
            attachment.name = dark ? "Native segments, dark" : "Native segments, light"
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
            // The unselected segment interiors must match plain paper or black,
            // while the first segment keeps UIKit's distinct selection.
            let page = dark ? 0 : 255
            for slot in 0..<3 {
                let x = slot * w / 3 + w / 15
                let difference = abs(Int(gray[(h / 2) * w + x]) - page)
                print("IW track dark=\(dark) slot=\(slot) difference=\(difference)")
                if slot == 0 { XCTAssertGreaterThan(difference, 8) }
                else { XCTAssertLessThanOrEqual(difference, 3) }
            }
            for (i, name) in names.enumerated() {
                let item = row.buttons[name]
                XCTAssertTrue(item.exists && item.isHittable)
                XCTAssertEqual(item.label, name)
                // Sample only the centre of each segment, away from the border, dividers and selection rim.
                let mid = (2 * i + 1) * w / 6
                var samples = [UInt8]()
                for y in (h / 4)..<(3 * h / 4) {
                    for x in (mid - w / 22)..<(mid + w / 22) { samples.append(gray[y * w + x]) }
                }
                let span = Int(samples.max() ?? 0) - Int(samples.min() ?? 0)
                print("IW native row \(dark ? "dark" : "light") \(name) \(item.frame) icon range \(span)")
                XCTAssertGreaterThan(span, 40, "The image occupies the middle of the segment")
            }
            app.terminate()
        }
    }
}
