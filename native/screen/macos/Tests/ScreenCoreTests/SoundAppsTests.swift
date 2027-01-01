import XCTest
@testable import ScreenCore

final class SoundAppsTests: XCTestCase {
    /// A Mac with a browser whose sound is a helper's, WebKit's own program, an app inside another, one in the menu bar, and a command in a terminal.
    private func mac(without gone: Set<pid_t> = []) -> AppsHere {
        let all = [
            RunningProgram(pid: 10, id: "com.google.Chrome", name: "Google Chrome", path: "/Applications/Google Chrome.app", regular: true),
            RunningProgram(pid: 11, id: "com.google.Chrome.helper", name: "Google Chrome Helper", path: "/Applications/Google Chrome.app/Contents/Frameworks/F.framework/Helpers/Google Chrome Helper.app", regular: false),
            RunningProgram(pid: 20, id: "com.apple.Safari", name: "Safari", path: "/Applications/Safari.app", regular: true),
            RunningProgram(pid: 21, id: "com.apple.WebKit.GPU", name: "Safari Graphics and Media", path: "/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.GPU.xpc", regular: false),
            RunningProgram(pid: 30, id: "com.apple.dt.Xcode", name: "Xcode", path: "/Applications/Xcode.app", regular: true),
            RunningProgram(pid: 31, id: "com.apple.iphonesimulator", name: "Simulator", path: "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app", regular: true),
            RunningProgram(pid: 40, id: "com.example.radio", name: "Radio", path: "/Applications/Radio.app", regular: false),
            RunningProgram(pid: 50, id: "com.apple.Terminal", name: "Terminal", path: "/System/Applications/Utilities/Terminal.app", regular: true),
        ].filter { !gone.contains($0.pid) }
        let files: [pid_t: String] = [
            10: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", 11: "/Applications/Google Chrome.app/Contents/Frameworks/F.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper",
            12: "/Applications/Google Chrome.app/Contents/Frameworks/F.framework/Helpers/a_tool", 31: "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator",
            40: "/Applications/Radio.app/Contents/MacOS/Radio", 41: "/Applications/Radio.app/Contents/Helpers/player", 52: "/usr/bin/afplay", 60: "/usr/sbin/coreaudiod",
        ]
        let parents: [pid_t: pid_t] = [52: 51, 51: 50, 60: 1]
        return AppsHere(running: all, file: { files[$0] }, parent: { parents[$0] })
    }

    func testAHelperCountsAsItsApp() {
        let m = mac()
        XCTAssertEqual([10, 11, 12].map { m.app(of: $0)?.id }, Array(repeating: "com.google.Chrome", count: 3))
        XCTAssertEqual(m.app(of: 21)?.id, "com.apple.Safari", "WebKit's program is called after the app it plays for")
        XCTAssertEqual(m.app(of: 31)?.id, "com.apple.iphonesimulator", "an app of its own inside another stays itself")
        XCTAssertEqual([40, 41].map { m.app(of: $0)?.id }, ["com.example.radio", "com.example.radio"])
        XCTAssertEqual(m.app(of: 52)?.id, "com.apple.Terminal", "a command is the app's it was started from")
        XCTAssertNil(m.app(of: 60), "a program of macOS's is no app")
    }

    func testAllProgramsOfAnAppAreHeardAndNoneOnceItHasEnded() {
        XCTAssertEqual(mac().programs(of: "com.google.Chrome"), [10, 11])
        XCTAssertEqual(mac().programs(of: "com.apple.Safari"), [20, 21])
        XCTAssertEqual(mac().programs(of: "com.apple.dt.Xcode"), [30])
        XCTAssertEqual(mac(without: [10, 11]).programs(of: "com.google.Chrome"), [])
    }

    func testTheListHasEachAppOnceByName() {
        let m = mac()
        XCTAssertEqual(m.apps(of: [21, 11, 12, 10, 40, 60, 99]).map(\.name), ["Google Chrome", "Radio", "Safari"])
        XCTAssertEqual(m.apps(of: [21, 11, 40], most: 2).map(\.id), ["com.google.Chrome", "com.example.radio"])
        XCTAssertTrue(m.apps(of: []).isEmpty)
    }

    func testWhatIsWantedIsReadAndWhatIsNotUnderstoodIsSilent() {
        let list = SoundWish.list(["list": [
            ["n": 1, "kbps": 96, "from": "all"], ["n": 2, "kbps": 48, "from": "front"], ["n": 3, "from": "app", "app": "com.example.radio"],
            ["n": 4, "from": "app"], ["n": 5, "from": "window"], ["n": 6], ["n": 300, "from": "all"], ["from": "all"],
        ]])
        XCTAssertEqual(list, [SoundWish(n: 1, kbps: 96, from: .all), SoundWish(n: 2, kbps: 48, from: .front), SoundWish(n: 3, kbps: 96, from: .app("com.example.radio"))])
        XCTAssertEqual(SoundWish.list([:]), [])
    }

    func testAPacketSaysWhichSoundItIs() {
        XCTAssertEqual(StreamFrame.sound(timestampUs: 5, n: 7, opus: [1, 2])[2], 7)
        XCTAssertEqual(StreamFrame.sound(timestampUs: 5, opus: [1, 2])[2], 0)
    }
}
