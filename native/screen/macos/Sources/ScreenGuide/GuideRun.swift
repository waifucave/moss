import AppKit
import ScreenCore
import ScreenCaptureKit

/// `moss-guide`: the small window beside System Settings that takes the person through macOS's two permissions for MOSS Screen, one after the other. It
/// is opened by their own press on Allow… in MOSS, notices by itself what they switched on, and closes when it is done. It flips no switch for them.
/// What it reads and does goes to its output as JSON lines, for the engine that started it.
@MainActor
public final class GuideRun: NSObject, NSWindowDelegate {
    /// MOSS Screen, whose permissions these are, and its program: every reading is a newly started process of it that ends at once.
    private let app: URL
    private let exe: URL
    private let id: String
    private let name: String
    private let version = MacVersion.here
    private var flow: GuideFlow
    private var shown: (GuideStep, GuideFacts)?
    private var panel: NSPanel?
    private var working = false
    private var older: Set<GuidePermission> = []
    /// How often macOS's log is still looked at for an entry of an older copy.
    private var looks = 3
    private var clicked = Date.distantPast
    private let asked: UserDefaults
    private let began = Date()
    private static let longest: TimeInterval = 20 * 60
    nonisolated private static let again = Notification.Name("com.waifucave.moss.screen.guide.again")

    nonisolated public static func main() -> Never { MainActor.assumeIsolated { begin() } }

    private static func begin() -> Never {
        signal(SIGPIPE, SIG_IGN)
        let a = NSApplication.shared
        a.setActivationPolicy(.accessory)
        guard let run = GuideRun(program: Bundle.main.executableURL) else { exit(1) }
        // One guide at a time: a second press brings the first one's window to the front.
        let lock = open(NSTemporaryDirectory() + run.id + ".guide.lock", O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        if lock >= 0, flock(lock, LOCK_EX | LOCK_NB) != 0 {
            goOn(id: run.id)
            exit(0)
        }
        run.start()
        withExtendedLifetime(run) { a.run() }
        exit(0)
    }

    /// Tells the window that is open for the app `id` to come to the front and read again.
    nonisolated public static func goOn(id: String?) {
        DistributedNotificationCenter.default().postNotificationName(again, object: id, userInfo: nil, deliverImmediately: true)
    }

    /// This program lies in MOSS Screen.app/Contents/Helpers.
    private init?(program: URL?) {
        guard let here = program?.resolvingSymlinksInPath() else { return nil }
        app = here.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard let b = Bundle(url: app), let exe = b.executableURL, let id = b.bundleIdentifier, let asked = UserDefaults(suiteName: id + ".guide") else { return nil }
        self.exe = exe
        self.id = id
        self.asked = asked
        name = (b.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String) ?? "MOSS Screen"
        // The window kept the marks under the app's own name while it was MOSS Screen itself.
        flow = GuideFlow(on: .here, askedBefore: Set(GuidePermission.allCases.filter { p in [asked, UserDefaults(suiteName: id)].contains { $0?.bool(forKey: "asked.\(p.rawValue)") == true } }))
        super.init()
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "--before"), i + 1 < args.count { flow.guide.before = String(args[i + 1].prefix(60)) }
    }

    private func start() {
        DistributedNotificationCenter.default().addObserver(forName: GuideRun.again, object: id, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.front(); self?.read() }
        }
        // A click elsewhere may be the switch: nothing of MOSS Screen is started right then.
        NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] _ in MainActor.assumeIsolated { self?.clicked = Date() } }
        read()
        Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.read() } }
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.place() } }
    }

    private func front() {
        NSApp.activate(ignoringOtherApps: true)
        panel?.orderFrontRegardless()
    }

    // MARK: what is on now

    private func read() {
        if Date().timeIntervalSince(began) > GuideRun.longest { exit(0) }
        guard !working, Date().timeIntervalSince(clicked) > 1 else { return }
        working = true
        let exe = exe, id = id, looks = looks, known = older
        DispatchQueue.global(qos: .userInitiated).async {
            let answer = GuideRun.grants(exe)
            // An entry of an older copy is known from macOS's own line about the reading just made.
            var older = known
            if let a = answer, looks > 0, !a.screen || a.control == .off {
                // The window doesn't wait for the log, which can take a while.
                DispatchQueue.main.async { MainActor.assumeIsolated { if self.shown == nil { self.flow.guide.facts = a; self.show() } } }
                usleep(700_000)
                older = Set([GuidePermission.screen, .control].filter { $0 == .screen ? !a.screen : a.control == .off }.filter { Permissions.olderEntry(id: id, service: $0.service) })
            }
            DispatchQueue.main.async { MainActor.assumeIsolated {
                self.working = false
                guard let a = answer else { return }
                if looks > 0 { self.looks -= 1 }
                self.older = older
                self.say(["ev": "permissions", "screenRecording": a.screen, "accessibility": a.control != .off, "limited": a.control == .some])
                self.act(self.flow.read(a, older: older))
            } }
        }
    }

    /// One line for the engine that opened the guide.
    private func say(_ m: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: m, options: [.sortedKeys]) else { return }
        FileHandle.standardOutput.write(d + Data("\n".utf8))
    }

    nonisolated static func grants(_ exe: URL) -> GuideFacts? {
        guard let e = try? JSONSerialization.jsonObject(with: OwnProcess.run(exe, ["--grants"], seconds: 5).output) as? [String: Any] else { return nil }
        let on = e["accessibility"] as? Bool == true
        return GuideFacts(screen: e["screenRecording"] as? Bool == true, control: !on ? .off : e["limited"] as? Bool == true ? .some : .on)
    }

    // MARK: the window

    private func show() {
        let guide = flow.guide, step = guide.step
        if let s = shown, s.0 == step, s.1 == guide.facts { return }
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

    private func act(_ acts: [GuideAct]) {
        show()
        guard !acts.isEmpty else { return }
        if acts == [.close] { DispatchQueue.main.asyncAfter(deadline: .now() + (flow.guide.before == nil ? 2.5 : 8)) { exit(0) }; return }
        // One after the other, and no reading meanwhile.
        working = true
        for case let .ask(p) in acts { asked.set(true, forKey: "asked.\(p.rawValue)") }
        let exe = exe, app = app, id = id
        DispatchQueue.global(qos: .userInitiated).async {
            for a in acts {
                var line: [String: Any]
                switch a {
                case .clear(let p):
                    // The command knows an app only once Launch Services does.
                    let known = LSRegisterURL(app as CFURL, true)
                    let r = Permissions.clearArgs(id: id, p).map { OwnProcess.tool("/usr/bin/tccutil", $0, seconds: 10) }
                    line = ["did": "clear", "permission": p.rawValue, "ok": r?.status == 0]
                    if let r = r, r.status != 0 { line["registered"] = Int(known); line["why"] = String(String(decoding: r.output, as: UTF8.self).prefix(120)) }
                case .ask(let p):
                    // Through Launch Services and to the front: macOS showed and listed nothing for a request made from the background.
                    let r = OwnProcess.tool("/usr/bin/open", ["-n", "-W", "-a", app.path, "--args", "--ask", p.rawValue], seconds: 10)
                    line = ["did": "ask", "permission": p.rawValue, "ok": r.status == 0]
                case .openList:
                    usleep(700_000)
                    DispatchQueue.main.async { MainActor.assumeIsolated { self.openPage() } }
                    line = ["did": "openList"]
                case .picture:
                    // macOS's last question comes now, while they are here, and not at the first watch from elsewhere.
                    line = ["did": "picture", "ok": OwnProcess.run(exe, ["--picture"], seconds: 180).status == 0]
                case .close: line = [:]
                }
                line["ev"] = "guide"
                let said = line
                DispatchQueue.main.async { MainActor.assumeIsolated { self.say(said) } }
            }
            DispatchQueue.main.async { MainActor.assumeIsolated {
                self.working = false
                if acts.contains(.picture) { self.flow.guide.pictureTaken = true }
                // What an older copy's entry was is over once it is taken out; a later look says whether it is.
                if acts.contains(where: { if case .clear = $0 { return true }; return false }) { self.older = []; self.looks = 2 }
                self.read()
            } }
        }
    }

    private func openPage() {
        guard let url = GuidePages.address(flow.guide.step) else { return }
        NSWorkspace.shared.open(url)
    }

    /// The person's press on "Copy location": the app lies inside MOSS, where nobody finds it by looking.
    private func copyPlace() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(app.path, forType: .string)
    }

    private func skip() {
        if flow.guide.facts.control == .some { flow.guide.someIsFine = true } else { flow.guide.watchOnly = true }
        show()
        read()
    }
}

/// `moss-screen`'s short ways: one answer, and the process ends.
public enum GuideAnswers {
    public static func grants() -> Never {
        let d = (try? JSONSerialization.data(withJSONObject: Permissions.event(Permissions.current()))) ?? Data()
        FileHandle.standardOutput.write(d + Data("\n".utf8))
        exit(0)
    }

    /// Asks macOS for one permission, from the front, and ends: its question stays on the screen by itself.
    public static func ask(_ what: String?) -> Never {
        guard let p = what.flatMap(GuidePermission.init(rawValue:)) else { exit(1) }
        MainActor.assumeIsolated {
            let a = NSApplication.shared
            a.setActivationPolicy(.accessory)
            a.activate(ignoringOtherApps: true)
        }
        let done: @Sendable () -> Void = { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            switch p {
            case .screen: Permissions.askScreen(done)
            case .control: Permissions.askControl(); done()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { exit(0) }
        MainActor.assumeIsolated { NSApplication.shared.run() }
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
