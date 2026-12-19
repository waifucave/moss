import XCTest

final class FirstScreenUITests: XCTestCase {
    private var running: XCUIApplication?
    override func record(_ issue: XCTIssue) {
        var issue = issue
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "screen at failure"; shot.lifetime = .keepAlways
        issue.add(shot)
        if let app = running, app.state == .runningForeground {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "view hierarchy at failure"; tree.lifetime = .keepAlways
            issue.add(tree)
        }
        super.record(issue)
    }
    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.ios")
        app.launchArguments = args + ["-stillMotion"]
        app.launch()
        running = app
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    func testOpeningAndSwitchingTranscriptsAndPinning() {
        let app = launch(["-screen", "home"])
        let title = element(app, "bot-top-name")
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        XCTAssertEqual(title.label, "Luna")
        app.buttons["drawer-open"].tap()
        let alpha = app.buttons["rail-bot-alpha"]
        XCTAssertTrue(alpha.waitForExistence(timeout: 10))
        XCTAssertTrue(String(describing: alpha.value).contains("Needs you"))
        alpha.press(forDuration: 1)
        app.buttons["Pin"].tap()
        alpha.tap()
        XCTAssertTrue(alpha.waitForNonExistence(timeout: 10))
        XCTAssertEqual(title.label, "Alpha")
        app.buttons["drawer-open"].tap()
        alpha.press(forDuration: 1)
        XCTAssertTrue(app.buttons["Unpin"].waitForExistence(timeout: 5))
    }

    func testRailFollowsTheBarsAndSwitchesHosts() {
        let app = launch(["-screen", "home", "-scenario", "threeHosts"])
        let drawer = app.buttons["drawer-open"]
        XCTAssertTrue(drawer.waitForExistence(timeout: 30))
        let top = drawer.frame
        let bottom = element(app, "chrome-composer").frame
        drawer.tap()
        let plus = app.buttons["new"]
        XCTAssertTrue(plus.waitForExistence(timeout: 10))
        XCTAssertEqual(plus.frame.midY, top.midY, accuracy: 1)
        let settings = app.buttons["rail-settings"]
        XCTAssertEqual(settings.frame.midY, bottom.midY, accuracy: 1)
        let hosts = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'rail-host-'"))
        XCTAssertEqual(hosts.count, 3)
        for host in hosts.allElementsBoundByIndex {
            XCTAssertTrue(host.isHittable)
            XCTAssertGreaterThan(host.frame.minY, top.maxY)
            XCTAssertLessThan(host.frame.maxY, settings.frame.minY)
        }
        app.buttons["rail-host-workstation"].tap()
        let cedar = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'bot-top-name' AND label == 'Cedar'")).firstMatch
        XCTAssertTrue(cedar.waitForExistence(timeout: 15))
        drawer.tap()
        XCTAssertFalse(app.buttons["rail-bot-alpha"].exists)
        XCTAssertTrue(app.buttons["rail-bot-rowan"].exists)
        settings.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    }

    func testSearchOpensTheMessageItFound() {
        let app = launch(["-screen", "home"])
        let search = app.buttons["bot-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 30))
        search.tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("ship the docs fix tonight")
        let match = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'match-'")).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 20))
        match.tap()
        let bubble = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: Can you ship the docs fix tonight?'")).firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 15))
        XCTAssertTrue(bubble.isHittable)
    }

    func testNoBotsOffersCreation() {
        let app = launch(["-screen", "home", "-scenario", "empty"])
        XCTAssertTrue(app.buttons["New bot"].waitForExistence(timeout: 30))
        XCTAssertFalse(element(app, "bot-top-name").exists)
    }
}
