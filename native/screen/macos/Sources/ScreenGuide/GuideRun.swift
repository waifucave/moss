import AppKit
import ScreenCore
import ScreenCaptureKit

/// `moss-screen --guide`: the small window beside System Settings that takes the person through macOS's two permissions, one after the other. It is
/// opened by their own press on Allow… in MOSS, notices by itself what they switched on, and closes when it is done. It presses nothing for them.
@MainActor
public final class GuideRun: NSObject, NSWindowDelegate {
    /// What the app has now, read by a newly started process of its own: a running one doesn't see Screen Recording being switched on.
    private let exe: URL
    private let app: URL
    private let name: String
    private let version = MacVersion.here
    private var guide = Guide()
    private var shown: (GuideStep, GuideFacts)?
    private var panel: NSPanel?
    private var reading = false
    private var picturing = false
    private let began = Date()
    private static let longest: TimeInterval = 20 * 60
    private static let again = Notification.Name("com.waifucave.moss.screen.guide.again")

    nonisolated public static func main() -> Never { MainActor.assumeIsolated { begin() } }

    private static func begin() -> Never {
        let a = NSApplication.shared
        a.setActivationPolicy(.accessory)
        // One guide at a time: a second press brings the first one's window to the front.
        let lock = open(NSTemporaryDirectory() + (Bundle.main.bundleIdentifier ?? "moss-screen") + ".guide.lock", O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        if lock >= 0, flock(lock, LOCK_EX | LOCK_NB) != 0 {
            DistributedNotificationCenter.default().postNotificationName(again, object: Bundle.main.bundleIdentifier, userInfo: nil, deliverImmediately: true)
            exit(0)
        }
        guard let run = GuideRun(of: Bundle.main) else { exit(1) }
        run.start()
        withExtendedLifetime(run) { a.run() }
        exit(0)
    }

    private init?(of b: Bundle) {
        guard let exe = b.executableURL else { return nil }
        self.exe = exe
        app = b.bundleURL
        name = (b.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String) ?? "MOSS Screen"
        super.init()
    }

    private func start() {
        DistributedNotificationCenter.default().addObserver(forName: GuideRun.again, object: Bundle.main.bundleIdentifier, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.front() }
        }
        read()
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.read() } }
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.place() } }
    }

    private func front() {
        NSApp.activate(ignoringOtherApps: true)
        panel?.orderFrontRegardless()
    }

    // MARK: what is on now

    private func read() {
        if Date().timeIntervalSince(began) > GuideRun.longest { exit(0) }
        guard !reading else { return }
        reading = true
        let exe = exe
        DispatchQueue.global(qos: .userInitiated).async {
            let answer = GuideRun.grants(exe)
            DispatchQueue.main.async { MainActor.assumeIsolated {
                self.reading = false
                if let a = answer {
                    let older = self.guide.facts.older && a.screen == self.guide.facts.screen && a.control == self.guide.facts.control
                    self.guide.facts = GuideFacts(screen: a.screen, control: a.control, older: older)
                }
                self.show()
            } }
        }
    }

    nonisolated static func grants(_ exe: URL) -> GuideFacts? {
        let p = Process(), out = Pipe()
        p.executableURL = exe; p.arguments = ["--grants"]; p.standardOutput = out; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard let e = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
        let on = e["accessibility"] as? Bool == true
        return GuideFacts(screen: e["screenRecording"] as? Bool == true, control: !on ? .off : e["limited"] as? Bool == true ? .some : .on)
    }

    // MARK: the window

    private func show() {
        let step = guide.step
        if let s = shown, s.0 == step, s.1 == guide.facts { return }
        let before = shown?.0
        shown = (step, guide.facts)
        let opens = GuidePages.address(step) != nil
        let view = GuideView(GuideWords.at(guide, app: name, on: version), app: app, openTitle: opens ? "Open the list" : nil, actions: .init(
            open: { [weak self] in self?.openPage() },
            copy: { [weak self] in self?.copyPlace() },
            skip: { [weak self] in self?.skip() }))
        let p = panel ?? make()
        p.contentView = view
        p.setContentSize(view.frame.size)
        panel = p
        place()
        p.orderFrontRegardless()
        if before != step { entered(step) }
    }

    private func make() -> NSPanel {
        let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: GuideView.width, height: 120), styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false)
        p.title = name
        p.level = .floating
        p.isFloatingPanel = true
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.delegate = self
        return p
    }

    public func windowWillClose(_ notification: Notification) { exit(0) }

    /// Beside System Settings while it is open, on the side with room; else at the top right.
    private func place() {
        guard let p = panel, let screen = NSScreen.main ?? NSScreen.screens.first else { return }
        let size = p.frame.size
        var at = NSPoint(x: screen.visibleFrame.maxX - size.width - 24, y: screen.visibleFrame.maxY - size.height - 24)
        if let s = GuideRun.settingsWindow(), let home = NSScreen.screens.first(where: { $0.frame.intersects(s) }) {
            let area = home.visibleFrame
            let x = s.maxX + 12 + size.width <= area.maxX ? s.maxX + 12 : s.minX - 12 - size.width >= area.minX ? s.minX - 12 - size.width : area.maxX - size.width - 12
            at = NSPoint(x: x, y: min(area.maxY - size.height, max(area.minY, s.maxY - size.height - 40)))
        }
        if abs(p.frame.origin.x - at.x) > 1 || abs(p.frame.origin.y - at.y) > 1 { p.setFrameOrigin(at) }
    }

    /// Where System Settings' window is, in AppKit's coordinates: its place needs no permission.
    private static func settingsWindow() -> NSRect? {
        guard let id = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first?.processIdentifier,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let main = NSScreen.screens.first else { return nil }
        for w in list where (w[kCGWindowOwnerPID as String] as? pid_t) == id && (w[kCGWindowLayer as String] as? Int) == 0 {
            guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b), r.width > 300, r.height > 300 else { continue }
            return NSRect(x: r.minX, y: main.frame.maxY - r.maxY, width: r.width, height: r.height)
        }
        return nil
    }

    // MARK: the steps

    private func entered(_ step: GuideStep) {
        switch step {
        case .screen: ask("screen", service: "kTCCServiceScreenCapture") { Permissions.askScreen() }
        case .control: ask("control", service: "kTCCServiceAccessibility") { Permissions.askControl() }
        case .picture: picture()
        case .done: DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { exit(0) }
        }
    }

    /// The request, from the front. macOS's own question has a button that opens the page; where it raises none (asked before, or 27.3), the page
    /// is opened here. An entry of an older copy is looked for after it.
    private func ask(_ key: String, service: String, _ request: () -> Void) {
        NSApp.activate(ignoringOtherApps: true)
        request()
        let before = UserDefaults.standard.bool(forKey: "asked.\(key)")
        UserDefaults.standard.set(true, forKey: "asked.\(key)")
        let step = guide.step, id = Bundle.main.bundleIdentifier
        if before || version.overridePage {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in MainActor.assumeIsolated { if self?.guide.step == step { self?.openPage() } } }
        }
        DispatchQueue.global(qos: .utility).async {
            let older = Permissions.olderEntry(id: id, service: service)
            guard older else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated {
                guard self.guide.step == step else { return }
                self.guide.facts.older = true
                self.show()
                self.openPage()
            } }
        }
    }

    private func openPage() {
        guard let url = GuidePages.address(guide.step) else { return }
        NSWorkspace.shared.open(url)
    }

    /// The person's press on "Copy location": the app lies inside MOSS, where nobody finds it by looking.
    private func copyPlace() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(app.path, forType: .string)
    }

    private func skip() {
        if guide.facts.control == .some { guide.someIsFine = true } else { guide.watchOnly = true }
        shown = nil
        show()
    }

    /// One picture, by a new process (this one may have been running before the permission): macOS's last question comes now.
    private func picture() {
        guard !picturing else { return }
        picturing = true
        let exe = exe
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = exe; p.arguments = ["--picture"]; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; p.standardInput = FileHandle.nullDevice
            try? p.run()
            DispatchQueue.global().asyncAfter(deadline: .now() + 180) { if p.isRunning { p.terminate() } }
            p.waitUntilExit()
            DispatchQueue.main.async { MainActor.assumeIsolated { self.guide.pictureTaken = true; self.shown = nil; self.show() } }
        }
    }
}

/// `moss-screen --grants` and `--picture`: one answer, and the process ends.
public enum GuideAnswers {
    public static func grants() -> Never {
        let d = (try? JSONSerialization.data(withJSONObject: Permissions.event(Permissions.current()))) ?? Data()
        FileHandle.standardOutput.write(d + Data("\n".utf8))
        exit(0)
    }

    /// Takes one picture and keeps nothing of it. Only with the permission: without it the call itself would raise macOS's prompt.
    public static func picture() -> Never {
        guard Permissions.current().screenRecording else { exit(1) }
        Task.detached {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard let d = content.displays.first else { exit(1) }
                let c = SCStreamConfiguration()
                c.width = 64; c.height = 64
                _ = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: d, excludingWindows: []), configuration: c)
                exit(0)
            } catch { exit(1) }
        }
        dispatchMain()
    }
}
