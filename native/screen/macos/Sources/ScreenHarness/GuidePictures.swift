import AppKit
import ScreenCore
import ScreenGuide
import ScreenCaptureKit

/// The guide's window as the person sees it at each step, on the macOS versions that differ, light and dark. Drawn without a permission or a question:
/// the states are given, and nothing is asked of macOS.
enum GuidePictures {
    private static let id = "com.waifucave.moss.screen.guide-check"
    /// In a hidden folder of the home, as the engine's own copy is: macOS's commands don't know an app that lies in a temporary folder.
    private static let app = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".moss-guide-check/MOSS Screen.app")

    /// The app as a release lays it out, with OpenSky's logo (`assets/brand/opensky/helper.icns`, from the repository this runs in): a missing icon is red.
    static func layOut(version: String = "0.0.1") {
        let helpers = app.appendingPathComponent("Contents/Helpers")
        let inside = app.appendingPathComponent("Contents/MacOS"), resources = app.appendingPathComponent("Contents/Resources")
        let fm = FileManager.default
        try? fm.removeItem(at: app)
        do {
            try fm.createDirectory(at: inside, withIntermediateDirectories: true)
            try fm.createDirectory(at: resources, withIntermediateDirectories: true)
            try fm.createDirectory(at: helpers, withIntermediateDirectories: true)
            guard let here = Bundle.main.executableURL?.deletingLastPathComponent() else { exit(1) }
            try fm.copyItem(at: here.appendingPathComponent("moss-screen"), to: inside.appendingPathComponent("moss-screen"))
            try fm.copyItem(at: here.appendingPathComponent("moss-guide"), to: helpers.appendingPathComponent("moss-guide"))
            try fm.copyItem(at: URL(fileURLWithPath: "assets/brand/opensky/helper.icns"), to: resources.appendingPathComponent("icon.icns"))
            let plist: [String: Any] = ["CFBundleIdentifier": id, "CFBundleName": "MOSS Screen", "CFBundleDisplayName": "MOSS Screen", "CFBundleExecutable": "moss-screen", "CFBundleIconFile": "icon", "CFBundlePackageType": "APPL", "CFBundleShortVersionString": version, "LSUIElement": true]
            try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
        } catch { Harness.row("guide_app", "can't be laid out: \(error)"); exit(1) }
        run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", "com.waifucave.moss.guide", helpers.appendingPathComponent("moss-guide").path])
        run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", id, app.path])
    }

    @MainActor static func run() {
        let states: [(String, GuideFacts, Bool)] = [
            ("screen", GuideFacts(), false), ("screen-older", GuideFacts(older: true), false), ("control", GuideFacts(screen: true), false),
            ("control-some", GuideFacts(screen: true, control: .some), false), ("picture", GuideFacts(screen: true, control: .on), false), ("done", GuideFacts(screen: true, control: .on), true),
        ]
        for (v, said) in [(MacVersion(27, 2), "27.2"), (MacVersion(27, 3), "27.3")] {
            for dark in [false, true] {
                let views: [NSView] = states.compactMap { _, facts, done in
                    var g = Guide(); g.facts = facts; g.pictureTaken = done
                    if facts.control == .some && !v.overridePage { return nil }
                    return GuideView(GuideWords.at(g, app: "MOSS Screen", on: v), app: app, openTitle: GuidePages.address(g.step) == nil ? nil : "Open the list", actions: .init())
                }
                let gap: CGFloat = 16
                let sheet = NSView(frame: NSRect(x: 0, y: 0, width: 3 * (GuideView.width + gap) + gap, height: 0))
                var y: CGFloat = gap
                for r in stride(from: 0, to: views.count, by: 3) {
                    let row = views[r..<min(r + 3, views.count)]
                    let h = row.map(\.frame.height).max() ?? 0
                    for (i, view) in row.enumerated() { view.setFrameOrigin(NSPoint(x: gap + CGFloat(i) * (GuideView.width + gap), y: y)); sheet.addSubview(view) }
                    y += h + gap
                }
                sheet.setFrameSize(NSSize(width: sheet.frame.width, height: y))
                let w = NSWindow(contentRect: sheet.frame, styleMask: [.borderless], backing: .buffered, defer: false)
                w.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                w.contentView = sheet
                sheet.layoutSubtreeIfNeeded()
                guard let rep = sheet.bitmapImageRepForCachingDisplay(in: sheet.bounds) else { continue }
                w.effectiveAppearance.performAsCurrentDrawingAppearance {
                    NSGraphicsContext.saveGraphicsState()
                    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                    NSColor.windowBackgroundColor.setFill()
                    sheet.bounds.fill()
                    NSGraphicsContext.restoreGraphicsState()
                    sheet.cacheDisplay(in: sheet.bounds, to: rep)
                }
                if let png = rep.representation(using: .png, properties: [:]) { AwayRun.printPicture(png, "guide-\(said)-\(dark ? "dark" : "light").png") }
            }
        }
    }

    /// The guide opened as the engine opens it, from an app of its own identity made here: what the person first sees, macOS's own question
    /// included. Nothing is pressed, and nothing of macOS's records is touched. A runner only.
    static func live() -> Never {
        Harness.row("guide_grants_says", run(app.appendingPathComponent("Contents/MacOS/moss-screen").path, ["--grants"]))
        var failed = false
        func check(_ k: String, _ ok: Bool, _ detail: String = "") { Harness.row("guide_\(k)", "\(ok)\(detail.isEmpty ? "" : " (\(detail))")"); if !ok { failed = true } }
        func show(_ name: String) { if let png = try? Blocking.run({ try await picture() }) { AwayRun.printPicture(png, "guide-live-\(name).png") } }

        // No entry: macOS asks once, and its question stays although MOSS Screen, which asked, has ended.
        let g = OpenGuide(app)
        var asking = 0
        check("asks_macos", g.wait(20) { if !copies().isEmpty { asking += 1 }; return $0.contains { $0.contains("\"did\":\"ask\"") } })
        // The same look finds it while it asks: what is not found later isn't there.
        check("moss_screen_is_seen_while_it_asks", asking > 0)
        usleep(3_000_000)
        check("window_is_up", g.runs)
        Harness.row("guide_windows_on_the_screen", owners())
        show("1")

        // What macOS would want to quit is a running MOSS Screen: the short readings are none in its eyes.
        let readings = g.readings
        var seen = 0
        for _ in 0..<500 { if !copies().isEmpty { seen += 1 }; usleep(20_000) }
        check("no_moss_screen_runs_while_it_waits", seen == 0, "seen \(seen) of 500 times, \(g.readings - readings) readings meanwhile")

        // "Quit & Reopen": macOS opens MOSS Screen without arguments. It ends, and the window goes on.
        let before = g.readings
        run("/usr/bin/open", ["-n", "-a", app.path])
        usleep(2_500_000)
        check("goes_on_after_a_reopen", g.runs && copies().isEmpty && g.readings > before, "\(g.readings - before) readings since")

        // System Settings closed in between.
        run("/usr/bin/open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"])
        usleep(5_000_000)
        show("2-beside-the-list")
        for a in NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences") { a.terminate() }
        let closed = g.readings
        usleep(7_000_000)
        check("goes_on_without_the_list", g.runs && g.readings > closed)

        // A second press leaves one window.
        let second = OpenGuide(app)
        usleep(3_000_000)
        check("one_at_a_time", g.runs && !second.runs)
        g.end(); second.end()

        // An entry of a copy signed differently: recognised, taken out by macOS's own command for this app alone, and asked for afresh.
        layOut(version: "0.0.2")
        let later = OpenGuide(app)
        _ = later.wait(40) { $0.contains { $0.contains("\"did\":\"ask\"") } }
        usleep(3_000_000)
        check("an_older_entry_is_taken_out", later.lines.contains { $0.contains("\"did\":\"clear\"") && $0.contains("\"ok\":true") }, later.lines.filter { $0.contains("did") }.joined(separator: " "))
        show("3-after-an-older-entry")
        later.end()
        Harness.row("guide_result", failed ? "fail" : "pass")
        exit(failed ? 1 : 0)
    }

    private static func copies() -> [NSRunningApplication] { NSRunningApplication.runningApplications(withBundleIdentifier: id) }

    /// Which programs have a window on the screen (names only).
    private static func owners() -> String {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return Set(list.compactMap { $0[kCGWindowOwnerName as String] as? String }).sorted().joined(separator: ", ")
    }

    /// The window's program, started as the engine starts it, and the lines it says.
    private final class OpenGuide: @unchecked Sendable {
        private let p = Process(), lock = NSLock()
        private var said: [String] = []
        init(_ app: URL) {
            let out = Pipe()
            p.executableURL = app.appendingPathComponent("Contents/Helpers/moss-guide")
            p.environment = [:]
            p.standardOutput = out; p.standardError = FileHandle.nullDevice; p.standardInput = Pipe()
            out.fileHandleForReading.readabilityHandler = { [weak self] h in
                let new = String(decoding: h.availableData, as: UTF8.self).split(separator: "\n").map(String.init)
                guard let self = self else { return }
                self.lock.lock(); self.said += new; self.lock.unlock()
            }
            try? p.run()
        }
        var lines: [String] { lock.lock(); defer { lock.unlock() }; return said }
        var readings: Int { lines.filter { $0.contains("\"permissions\"") }.count }
        var runs: Bool { p.isRunning }
        func wait(_ seconds: Double, _ f: ([String]) -> Bool) -> Bool {
            let end = Date().addingTimeInterval(seconds)
            while Date() < end { if f(lines) { return true }; usleep(100_000) }
            return f(lines)
        }
        func end() { if p.isRunning { p.terminate(); p.waitUntilExit() } }
    }

    private static func picture() async throws -> Data {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let d = content.displays.first else { throw CaptureError.noDisplay }
        let c = SCStreamConfiguration()
        c.width = d.width; c.height = d.height
        let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: d, excludingWindows: []), configuration: c)
        return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) ?? Data()
    }

    @discardableResult private static func run(_ path: String, _ args: [String]) -> String {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args; p.standardOutput = out; p.standardError = out; p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return "\(error)" }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: d, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
