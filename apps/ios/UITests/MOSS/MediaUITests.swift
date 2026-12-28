import XCTest

@MainActor
final class MediaUITests: XCTestCase {
    func testFullPlayerAndMovingPictures() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let pictures = ProcessInfo.processInfo.environment["MOSS_MEDIA_PICTURES"]
        let before = pictures == "before"
        for look in (pictures == nil ? ["light"] : ["light", "dark"]) {
            let dark = look == "dark" ? ["-dark"] : []
            func shot(_ name: String) throws {
                guard pictures != nil else { return }
                let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
                let path = FileManager.default.temporaryDirectory.appendingPathComponent("moss-media-\(device)-\(name)-\(look).png")
                try XCUIScreen.main.screenshot().pngRepresentation.write(to: path, options: .atomic)
            }
            let play = app.buttons["film-play"].firstMatch
            let close = app.buttons["zoom-close"].firstMatch
            app.launchArguments = ["-screen", "conversation", "-scenario", "everything", "-open", "tansy", "-stillMotion"] + dark
            app.launch()
            let film = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Film: Harbour.mp4'")).firstMatch
            XCTAssertTrue(film.waitForExistence(timeout: 45))
            film.tap()
            XCTAssertTrue(play.waitForExistence(timeout: 45))
            try shot("video")
            close.tap()
            XCTAssertTrue(close.waitForNonExistence(timeout: 15))
            if before { continue }

            app.launchArguments = ["-screen", "conversation", "-scenario", "keptFiles", "-open", "alpha", "-phoneMedia"] + dark
            app.launch()
            let lake = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Picture: Sunrise.gif'")).firstMatch
            XCTAssertTrue(lake.waitForExistence(timeout: 45))
            try shot("reply")
            app.launchArguments += ["-settingsTab", "library"]
            app.launch()
            let gif = app.buttons["library-Sunrise.gif"].firstMatch
            XCTAssertTrue(gif.waitForExistence(timeout: 30))
            try shot("library")
            gif.tap()
            XCTAssertTrue(app.buttons["zoom-share"].firstMatch.waitForExistence(timeout: 30))
            let image = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Picture: Sunrise.gif'")).firstMatch
            XCTAssertTrue(image.waitForExistence(timeout: 15))
            let firstShot = image.screenshot()
            let first = firstShot.pngRepresentation
            try shot("whole")
            let changes = expectation(for: NSPredicate { _, _ in image.screenshot().pngRepresentation != first }, evaluatedWith: nil)
            wait(for: [changes], timeout: 15)
            try shot("next")
            close.tap()
            XCTAssertTrue(close.waitForNonExistence(timeout: 15))
            let audio = app.buttons["library-Field recording.wav"].firstMatch
            XCTAssertTrue(audio.waitForExistence(timeout: 15))
            audio.tap()
            XCTAssertTrue(play.waitForExistence(timeout: 30))
            XCTAssertTrue(app.sliders["Playback position"].firstMatch.waitForExistence(timeout: 10))
            try shot("sound")
            close.tap()
            XCTAssertTrue(close.waitForNonExistence(timeout: 15))
        }
    }
}
