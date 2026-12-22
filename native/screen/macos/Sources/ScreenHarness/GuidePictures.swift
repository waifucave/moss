import AppKit
import ScreenCore
import ScreenGuide
import ScreenCaptureKit

/// The guide's window as the person sees it at each step, on the macOS versions that differ, light and dark. Drawn without a permission or a question:
/// the states are given, and nothing is asked of macOS.
enum GuidePictures {
    private static let id = "com.waifucave.moss.screen.guide-check"
    private static let app = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("MOSS Screen.app")

    /// The app as a release lays it out, with MOSS's own icon (`apps/moss/build/icon.icns`, from the repository this runs in): a missing icon is red.
    static func layOut() {
        let inside = app.appendingPathComponent("Contents/MacOS"), resources = app.appendingPathComponent("Contents/Resources")
        let fm = FileManager.default
        try? fm.removeItem(at: app)
        do {
            try fm.createDirectory(at: inside, withIntermediateDirectories: true)
            try fm.createDirectory(at: resources, withIntermediateDirectories: true)
            guard let here = Bundle.main.executableURL?.deletingLastPathComponent() else { exit(1) }
            try fm.copyItem(at: here.appendingPathComponent("moss-screen"), to: inside.appendingPathComponent("moss-screen"))
            try fm.copyItem(at: URL(fileURLWithPath: "apps/moss/build/icon.icns"), to: resources.appendingPathComponent("icon.icns"))
            let plist: [String: Any] = ["CFBundleIdentifier": id, "CFBundleName": "MOSS Screen", "CFBundleDisplayName": "MOSS Screen", "CFBundleExecutable": "moss-screen", "CFBundleIconFile": "icon", "CFBundlePackageType": "APPL", "CFBundleShortVersionString": "0.0.1", "LSUIElement": true]
            try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
        } catch { Harness.row("guide_app", "can't be laid out: \(error)"); exit(1) }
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
        run("/usr/bin/open", ["-n", "-a", app.path, "--args", "--guide"])
        for i in 1...3 {
            usleep(4_000_000)
            if let png = try? Blocking.run({ try await picture() }) { AwayRun.printPicture(png, "guide-live-\(i).png") }
        }
        let mine = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        Harness.row("guide_window_is_up", "\(!mine.isEmpty)")
        // A second press leaves one guide.
        run("/usr/bin/open", ["-n", "-a", app.path, "--args", "--guide"])
        usleep(3_000_000)
        let after = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        Harness.row("guide_one_at_a_time", "\(after.count == 1)")
        for a in after { a.forceTerminate() }
        exit(!mine.isEmpty && after.count == 1 ? 0 : 1)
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
