import CryptoKit
import UIKit
import XCTest

@MainActor
final class SessionWorkUITests: XCTestCase {
    func testUnreadableReplyKeepsItsWords() {
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-scenario", "quiet", "-open", "c2", "-stillMotion", "-settingsTab", "answer-reply-read"]
        app.launch()
        for words in ["**The 9:40 train**", "Coach 4, seats 31 and 32.", "Are the seats together?", "side by side"] {
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 20), words)
        }
    }

    func testFormulaTableInCodeReply() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for large in [false, true] {
            app.launchArguments = ["-screen", "session", "-scenario", "quiet", "-open", "c2", "-stillMotion",
                                   "-scrollTop", "-settingsTab", "answer-formulas-grid", "-moss.phone.language", "en"]
            if large { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
            app.launch()
            let grid = app.descendants(matching: .any)["code-table"].firstMatch
            XCTAssertTrue(grid.waitForExistence(timeout: 40))
            let header = "Table: Cut, Share fraction: a over b, From 24"
            let row = "Cut: Half. Share fraction: a over b: Use fraction: 1 over 2. From 24: 12"
            for words in [header, row] {
                XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch.waitForExistence(timeout: 10), words)
            }
            if large {
                XCTAssertEqual(grid.label, header)
                XCTAssertFalse(app.staticTexts[header].exists)
            }
            app.terminate()
        }
    }

    func testTableInCodeReply() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for large in [false, true] {
            app.launchArguments = ["-screen", "session", "-scenario", "quiet", "-open", "c1", "-stillMotion",
                                   "-scrollTop", "-settingsTab", "code-table-normal", "-moss.phone.language", "en"]
            if large { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
            app.launch()
            let grid = app.descendants(matching: .any)["code-table"].firstMatch
            XCTAssertTrue(grid.waitForExistence(timeout: 40))
            if large {
                let heading = "Table: Page, Before, Now"
                XCTAssertEqual(grid.label, heading)
                XCTAssertFalse(app.staticTexts[heading].exists)
            }
            let row = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Page: Orders. Before: 2.4 s. Now: 0.6 s")).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10))
            XCTAssertLessThanOrEqual(grid.frame.maxX, app.windows.firstMatch.frame.maxX + 1)
            XCTAssertGreaterThanOrEqual(grid.frame.minX, -1)
            XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "|---")).firstMatch.exists)
            app.terminate()
        }
    }

    /// Several panels are open at once: a press goes from one to the other, and each is as it was left.
    func testSeveralPanelsStandSideBySide() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-panels", "files,overview,plugin", "-stillMotion"]
        app.launch()
        let board = app.buttons["Task board"].firstMatch, files = app.buttons["Files"].firstMatch
        XCTAssertTrue(board.wait(for: \.isHittable, toEqual: true, timeout: 40))
        XCTAssertTrue(app.navigationBars["Task board"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["tab-picture"].firstMatch.waitForExistence(timeout: 20))
        files.tap()
        XCTAssertTrue(app.navigationBars["Files"].waitForExistence(timeout: 10))
        // A folder that was opened is still open after another panel was looked at.
        let folder = app.collectionViews.buttons.matching(NSPredicate(format: "label == 'Sources'")).firstMatch
        XCTAssertTrue(folder.wait(for: \.isHittable, toEqual: true, timeout: 10))
        folder.tap()
        XCTAssertTrue(app.navigationBars["Sources"].waitForExistence(timeout: 10))
        board.tap()
        XCTAssertTrue(app.navigationBars["Task board"].waitForExistence(timeout: 10))
        files.tap()
        XCTAssertTrue(app.navigationBars["Sources"].waitForExistence(timeout: 10))
        // Its menu closes it; the one beside it comes.
        files.press(forDuration: 1)
        app.buttons["Close tab"].firstMatch.tap()
        XCTAssertTrue(files.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Done"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 10))
    }

    func testChooseWorktree() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "home", "-scenario", "work", "-stillMotion"]
        app.launch()
        let place = app.buttons["start-folder"]
        XCTAssertTrue(place.waitForExistence(timeout: 40))
        place.tap()
        let browse = app.buttons["browse-start-folders"]
        XCTAssertTrue(browse.waitForExistence(timeout: 20))
        XCTAssertEqual(browse.label, "Browse folders")
        browse.tap()
        let shop = app.buttons["shop"].firstMatch
        XCTAssertTrue(shop.waitForExistence(timeout: 10))
        shop.tap()
        let checkout = app.switches["start-worktree"].firstMatch
        XCTAssertTrue(checkout.waitForExistence(timeout: 20))
        // SwiftUI can expose both the enclosing row and its native switch under the same identifier.
        let control = checkout.switches.firstMatch
        if control.exists { control.tap() } else { checkout.tap() }
        let use = app.buttons["start-use-folder"]
        XCTAssertTrue(use.wait(for: \.label, toEqual: "Use new worktree", timeout: 10))
        XCTAssertEqual(use.label, "Use new worktree")
        use.tap()
        XCTAssertTrue(place.waitForExistence(timeout: 10))
        XCTAssertTrue(place.label.contains("shop"))
    }
    func testLibrarySourceSession() throws { try librarySourcePictures() }
    func testDeleteSession() throws { try deletionPictures() }
    func testDeleteSessionJapanese() throws { try deletionPictures(looks: ["ja"]) }
    func testLiveCommand() throws { try workPictures() }
    func testAgents() throws { try agentPictures(largest: false) }
    func testAgentsLargest() throws { try agentPictures(largest: true) }
    func testAgentSummary() throws { try agentPictures(largest: false, scroll: true) }
    func testAgentSummaryLargest() throws { try agentPictures(largest: true, scroll: true) }
    func testProposedSessions() throws { try proposalPictures() }
    func testFindProjectFromSearch() throws { try projectSearchPictures(look: "light") }
    func testFindProjectFromSearchDark() throws { try projectSearchPictures(look: "dark") }
}

@MainActor
extension XCTestCase {
    private func workShot(_ part: String, look: String) throws {
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        let shot = XCUIScreen.main.screenshot()
        if pad {
            let file = "code-ipad-work-\(part)-\(look).png"
            try shot.pngRepresentation.write(to: FileManager.default.temporaryDirectory.appendingPathComponent(file), options: .atomic)
        } else {
            let file = "code-phone-work-\(part)-\(look).png"
            let data = shot.pngRepresentation
            let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            print("IW @@BEGIN test \(file) \(data.count) \(sha)")
            var rest = Substring(data.base64EncodedString())
            while !rest.isEmpty { print("IW @@D \(rest.prefix(280))"); rest = rest.dropFirst(280) }
            print("IW @@END \(file)")
        }
    }

    func deletionPictures(looks: [String] = ["light", "dark"]) throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in looks {
            let japanese = look == "ja"
            let remove = japanese ? "削除" : "Delete"
            app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-stillMotion",
                                   "-moss.phone.language", japanese ? "ja" : "en"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let menu = app.buttons["session-more"].firstMatch
            XCTAssertTrue(app.buttons["view-live-output"].firstMatch.waitForExistence(timeout: 40))
            menu.tap()
            let action = app.buttons.matching(NSPredicate(format: "label == %@", remove)).firstMatch
            XCTAssertTrue(action.wait(for: \.isHittable, toEqual: true, timeout: 10))
            action.tap()
            let dialog = app.alerts[japanese ? "削除しますか？" : "Delete?"].firstMatch
            XCTAssertTrue(dialog.buttons[remove].wait(for: \.isHittable, toEqual: true, timeout: 10))
            let message = dialog.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Check the folder picker", "c3")).firstMatch
            XCTAssertTrue(message.exists)
            XCTAssertTrue(message.label.contains("Studio · c3"))
            XCTAssertTrue(message.label.contains(japanese ? "作業フォルダ内のファイルは残ります。" : "Files in your working folders will stay."))
            XCTAssertTrue(message.label.contains(japanese ? "この操作は取り消せません。" : "This can’t be undone."))
            try workShot("delete", look: look)
            dialog.buttons[japanese ? "キャンセル" : "Cancel"].tap()
            XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 10))
            app.buttons["sidebar-open"].firstMatch.tap()
            let listRow = app.buttons.matching(NSPredicate(format: "identifier == 'list-row' AND label BEGINSWITH %@", "Check the folder picker")).firstMatch
            XCTAssertTrue(listRow.wait(for: \.isHittable, toEqual: true, timeout: 10))
            listRow.swipeLeft()
            let swiped = app.buttons["session-delete-action-c3"].firstMatch
            XCTAssertTrue(swiped.wait(for: \.isHittable, toEqual: true, timeout: 10))
            XCTAssertEqual(swiped.label, remove)
            swiped.tap()
            XCTAssertTrue(dialog.buttons[remove].wait(for: \.isHittable, toEqual: true, timeout: 10))
            dialog.buttons[remove].tap()
            XCTAssertTrue(listRow.waitForNonExistence(timeout: 10))
            XCTAssertTrue(app.buttons["sessions-more"].firstMatch.exists)
        }
    }

    func librarySourcePictures() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark", "ja"] {
            let language = look == "ja" ? "ja" : "en"
            app.launchArguments = ["-screen", "sessions", "-scenario", "keptFiles", "-stillMotion", "-moss.phone.language", language] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let library = app.buttons["open-library"].firstMatch
            XCTAssertTrue(library.wait(for: \.isHittable, toEqual: true, timeout: 40))
            XCTAssertTrue(app.buttons["list-row"].firstMatch.waitForExistence(timeout: 10))
            if language == "ja" { XCTAssertTrue(library.label.contains("ライブラリ"), library.label) }
            try workShot("sessions", look: look)
            library.tap()
            let sheet = app.buttons["library-Budget 2027.xlsx"].firstMatch
            XCTAssertTrue(sheet.wait(for: \.isHittable, toEqual: true, timeout: 10))
            XCTAssertTrue(app.buttons["library-filter"].firstMatch.exists)
            if language == "ja" { XCTAssertEqual(app.buttons["library-filter"].firstMatch.label, "作成者と並び順") }
            try workShot("library", look: look)
            if look == "light" {
                let film = app.buttons["library-Walkthrough.mp4"].firstMatch
                XCTAssertTrue(film.wait(for: \.isHittable, toEqual: true, timeout: 10))
                film.tap()
                let close = app.buttons["zoom-close"].firstMatch
                XCTAssertTrue(close.wait(for: \.isHittable, toEqual: true, timeout: 10))
                XCTAssertTrue(app.buttons["film-play"].firstMatch.waitForExistence(timeout: 30))
                close.tap()
                XCTAssertTrue(close.waitForNonExistence(timeout: 10))
                XCTAssertTrue(sheet.wait(for: \.isHittable, toEqual: true, timeout: 10))
            }
            sheet.press(forDuration: 1)
            let source = app.buttons[language == "ja" ? "セッションを開く" : "Go to session"].firstMatch
            XCTAssertTrue(source.wait(for: \.isHittable, toEqual: true, timeout: 10))
            source.tap()
            let closed = sheet.waitForNonExistence(timeout: 10)
            // At times the page stays, and nobody has seen why: what is on the screen then is kept.
            if !closed { try workShot("library-stays", look: look) }
            XCTAssertTrue(closed, "the Library is still there; its hold menu is \(source.exists ? "open" : "gone")")
            let title = app.descendants(matching: .any)["session-title"].firstMatch
            XCTAssertTrue(title.wait(for: \.label, toEqual: "Fix the flaky pairing test", timeout: 10))
            XCTAssertTrue(app.buttons["session-more"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 10))
            if language == "ja" { XCTAssertEqual(app.buttons["session-more"].firstMatch.label, "セッションの操作") }
            try workShot("session", look: look)
        }
    }

    func projectSearchPictures(look: String) throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        app.launchArguments = ["-screen", "sessions", "-scenario", "work", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
        app.launch()
        let menu = app.buttons["sessions-more"].firstMatch
        XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 40))
        menu.tap()
        let openSearch = app.buttons.matching(identifier: "sessions-search").firstMatch
        XCTAssertTrue(openSearch.wait(for: \.isHittable, toEqual: true, timeout: 60))
        XCTAssertEqual(openSearch.label, "Search")
        openSearch.tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 10))
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        search.typeText("shop")
        let project = app.buttons.matching(identifier: "search-project-c3").firstMatch
        let ready = project.wait(for: \.isHittable, toEqual: true, timeout: 10)
        if !ready { try workShot("search-failure", look: look) }
        XCTAssertTrue(ready, "The project is visible above the keyboard")
        XCTAssertEqual(project.label, "Shop")
        XCTAssertFalse(project.frame.intersects(search.frame), "Search must leave the entire project result visible")
        XCTAssertLessThanOrEqual(project.frame.maxY, app.keyboards.firstMatch.frame.minY)
        try workShot("search", look: look)
        project.tap()
        XCTAssertTrue(app.navigationBars["Shop"].firstMatch.waitForExistence(timeout: 10))
        let context = app.segmentedControls.buttons["Context"].firstMatch
        XCTAssertTrue(context.wait(for: \.isHittable, toEqual: true, timeout: 10))
        context.tap()
        XCTAssertTrue(app.buttons["Edit project"].firstMatch.waitForExistence(timeout: 10))
        try workShot("project", look: look)
    }

    func proposalPictures() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            for knows in [true, false] {
                app.launchArguments = ["-screen", "session", "-open", knows ? "c1" : "c2", "-scenario", "work", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
                app.launch()
                let info = app.staticTexts["proposal-knowledge"].firstMatch
                XCTAssertTrue(info.waitForExistence(timeout: 40))
                XCTAssertEqual(info.label, knows ? "Knows this conversation" : "Knows only its task")
                XCTAssertTrue(app.staticTexts["Test the list offline"].firstMatch.exists)
                XCTAssertTrue(app.staticTexts[knows ? "shop on Studio · New worktree" : "shop on Studio"].firstMatch.exists)
                let start = app.buttons["proposal-start"].firstMatch
                let dismiss = app.buttons["proposal-dismiss"].firstMatch
                XCTAssertTrue(start.exists && dismiss.exists)
                try workShot(knows ? "proposal-shared" : "proposal-task", look: look)
                if knows { start.tap() } else { dismiss.tap() }
                XCTAssertTrue(start.waitForNonExistence(timeout: 10))
                XCTAssertTrue(app.staticTexts[knows ? "Started a session that knows this conversation" : "Not started · Test the list offline"].firstMatch.waitForExistence(timeout: 10))
            }
        }
    }

    /// One path through the native sheet on either device. Capture only after the actual content is on screen.
    func agentPictures(largest: Bool, scroll: Bool = false) throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            let suffix = (largest ? "largest-" : "") + look
            app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-agentGroup", "-stillMotion",
                                   "-moss.phone.language", "en"] + (look == "dark" ? ["-dark"] : [])
            if largest { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
            if scroll { app.launchArguments.append("-agentHistory") }
            app.launch()
            let step = app.buttons["agent-step"].firstMatch
            XCTAssertTrue(step.waitForExistence(timeout: 40))
            XCTAssertTrue(step.label.contains("1 running") && step.label.contains("2 finished"), step.label)
            let summary = app.buttons["agent-summary"].firstMatch
            XCTAssertTrue(step.wait(for: \.isHittable, toEqual: true, timeout: 10))
            XCTAssertTrue(summary.waitForNonExistence(timeout: 10))
            if scroll {
                for _ in 0..<3 where !summary.exists { app.swipeDown() }
                let shown = summary.wait(for: \.isHittable, toEqual: true, timeout: 10)
                if !shown { try workShot("agents-scroll-failure", look: suffix) }
                XCTAssertTrue(shown, "Agents row still in sight: \(step.exists && step.isHittable)")
                XCTAssertTrue(summary.label.contains("1 running") && summary.label.contains("2 finished"), summary.label)
                try workShot("agents-scrolled", look: suffix)
                summary.tap()
                XCTAssertTrue(app.navigationBars["Many agents"].firstMatch.waitForExistence(timeout: 10))
                continue
            }
            let time = app.staticTexts["answer-time"].firstMatch
            XCTAssertTrue(time.waitForExistence(timeout: 10))
            for label in ["Unpin answer", "Read answer aloud"] {
                let button = app.buttons[label].firstMatch
                XCTAssertTrue(button.waitForExistence(timeout: 10))
                XCTAssertFalse(button.frame.intersects(time.frame), "\(label) \(button.frame) overlaps time \(time.frame)")
            }
            try workShot("agents-step", look: suffix)
            app.buttons["session-more"].firstMatch.tap()
            let further = app.buttons["More"].firstMatch
            XCTAssertTrue(further.waitForExistence(timeout: 10))
            further.tap()
            let overview = app.buttons["Overview"].firstMatch
            XCTAssertTrue(overview.waitForExistence(timeout: 10))
            overview.tap()
            let pin = app.buttons["pinned-answer-2"].firstMatch
            XCTAssertTrue(pin.waitForExistence(timeout: 10))
            XCTAssertTrue(pin.label.contains("remembers the last folder"))
            try workShot("agents-pin", look: suffix)
            app.buttons["Done"].firstMatch.tap()
            XCTAssertTrue(step.waitForExistence(timeout: 10))
            step.tap()
            let agent = app.buttons["task-keyboard"].firstMatch
            let tasks = app.collectionViews.firstMatch
            if largest, tasks.waitForExistence(timeout: 10), !agent.exists { tasks.swipeUp() }
            XCTAssertTrue(agent.waitForExistence(timeout: 10))
            XCTAssertTrue(agent.label.contains("Check keyboard navigation"), agent.label)
            if !largest {
                XCTAssertTrue(app.buttons["task-recent"].firstMatch.label.contains("Done"))
                XCTAssertTrue(app.buttons["task-empty"].firstMatch.label.contains("Failed"))
            }
            if !agent.isHittable, tasks.exists { tasks.swipeUp() }
            try workShot("agents-group", look: suffix)
            agent.tap()
            let note = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Testing the arrow keys")).firstMatch
            XCTAssertTrue(note.waitForExistence(timeout: 10))
            try workShot("agents-detail", look: suffix)
        }
    }

    func workPictures() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.waifucave.moss.code.ios")
        for look in ["light", "dark"] {
            func shot(_ part: String, _ element: XCUIElement) throws {
                XCTAssertTrue(element.waitForExistence(timeout: 40))
                try workShot(part, look: look)
            }
            app.launchArguments = ["-screen", "session", "-open", "c3", "-scenario", "work", "-stillMotion"] + (look == "dark" ? ["-dark"] : [])
            app.launch()
            let live = app.buttons["view-live-output"]
            XCTAssertTrue(live.waitForExistence(timeout: 40))
            try shot("step", app.staticTexts["Watch folder picker tests"].firstMatch)
            live.tap()
            let output = app.descendants(matching: .any)["task-output"].firstMatch
            try shot("output", output)
            XCTAssertTrue(output.label.contains("12 passed"))
            app.buttons["Done"].firstMatch.tap()
            app.buttons["session-more"].tap()
            app.buttons["More"].firstMatch.tap()
            app.buttons["Background tasks"].firstMatch.tap()
            try shot("tasks", app.buttons["Clear finished"].firstMatch)
            app.buttons["Clear finished"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Clear finished"].firstMatch.waitForNonExistence(timeout: 10))
            app.buttons["Done"].firstMatch.tap()
            app.buttons["session-more"].tap()
            app.buttons["More"].firstMatch.tap()
            app.buttons["Overview"].firstMatch.tap()
            try shot("overview", app.buttons["Reorder"].firstMatch)
        }
    }
}
