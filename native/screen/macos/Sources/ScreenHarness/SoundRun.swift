import AppKit
import AudioToolbox
import ScreenCore

/// Whose sound a viewer hears (`screen-harness sound`, a runner only): apps that each play a tone of their own, one of them with a helper that plays another,
/// one through WebKit and one through Chromium (Electron); and what of it the helper sends for everything, for the app in front and for one app.
enum SoundRun {
    static let tones: [(name: String, hz: Double)] = [("first", 440), ("firsts_helper", 620), ("second", 1000), ("webkit", 1400), ("browser", 1800)]

    static func run(card: Card) {
        func row(_ k: String, _ v: Any) { Harness.row("sound_\(k)", "\(v)") }
        var failed = false
        func check(_ k: String, _ ok: Bool, _ detail: String) { row(k, "\(ok) (\(detail))"); if !ok { failed = true } }
        Watchdog.start(runSeconds: 350)
        Watchdog.enter("sound", seconds: 340)
        let me = "\(ProcessInfo.processInfo.processIdentifier)"
        let first = try! Fixture.bundle("First Tone", id: "com.example.first-tone"), second = try! Fixture.bundle("Second Tone", id: "com.example.second-tone"), page = try! Fixture.bundle("Page Tone", id: "com.example.page-tone")
        _ = try! Fixture.bundle("Tone Helper", id: "com.example.first-tone.helper", background: true, in: first.appendingPathComponent("Contents/Frameworks"))
        open(first, ["tone", "440", me, "helper", "620", "window"])
        open(second, ["tone", "1000", me])
        open(page, ["web-tone", "1400", me])
        usleep(6_000_000)

        let v: Viewer
        do { v = try Viewer(card: card, helper: Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("moss-screen")) } catch { row("result", "can't run: \(error)"); exit(1) }
        let ready = v.require("ready", phase: "sound")
        row("offers_apps", ready["soundApps"] as? Bool == true)
        let ear = Ear()
        v.onSound = { ear.take(n: $0, $1) }
        v.resetStream()
        // Few pictures, and below a browser that draws without the graphics card: a runner's virtual one stops the whole machine when it has much to do.
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 500, "fps": 5])
        v.require("started", seconds: 20, phase: "sound")
        func want(_ list: [[String: Any]]) { v.send(["op": "sounds", "list": list]) }
        /// When a tone is first in the sound of everything, and when it alone is in the sound of its app.
        func bothHear(_ tone: String, all: Int, one: Int) -> (words: String, both: Bool) {
            let from = Date()
            var a: Double?, o: Double?
            while a == nil || o == nil, Date().timeIntervalSince(from) < 25 {
                usleep(100_000)
                if a == nil, ear.last(all).contains(tone) { a = Date().timeIntervalSince(from) }
                if o == nil, ear.last(one) == [tone] { o = Date().timeIntervalSince(from) }
                // Ten seconds after one of them the other has had its time.
                if let first = a ?? o, Date().timeIntervalSince(from) > first + 10 { break }
            }
            func said(_ t: Double?) -> String { t.map { String(format: "%.1f s", $0) } ?? "never" }
            return ("everything \(said(a)), it alone \(said(o))", a != nil && o != nil)
        }
        func said(_ k: String) -> Any? { v.freshStats()?[k] }
        func names() -> [String] { (said("soundApps") as? [[String: Any]] ?? []).compactMap { $0["name"] as? String } }

        row("sounding_now", names())
        check("the_list_has_the_apps_that_play", Set(names()).isSuperset(of: ["First Tone", "Second Tone"]), "\(names())")
        want([["n": 1, "kbps": 96, "from": "all"]])
        // The page plays when WebKit has drawn it, which takes a runner its time; no row below means anything for a tone that isn't there.
        let four: Set = ["first", "firsts_helper", "second", "webkit"]
        var plays = ear.hears(1, after: 2)
        for _ in 0..<25 where !plays.isSuperset(of: four) { plays = ear.hears(1, after: 1) }
        check("everything", plays.isSuperset(of: four), "\(plays.sorted())")

        for (n, id, own) in [(2, "com.example.first-tone", ["first", "firsts_helper"]), (3, "com.example.second-tone", ["second"]), (4, "com.example.page-tone", ["webkit"])] as [(Int, String, [String])] {
            want([["n": n, "kbps": 96, "from": "app", "app": id]])
            let h = ear.hears(n, after: 2.5), others = h.subtracting(own)
            check("only_\(id.split(separator: ".").last!)", others.isEmpty && h == Set(own), "\(h.sorted()); of everything \(plays.sorted())")
        }

        want([["n": 6, "kbps": 96, "from": "app", "app": "com.example.first-tone"], ["n": 7, "kbps": 48, "from": "app", "app": "com.example.second-tone"]])
        let a = ear.hears(6, after: 2.5), b = ear.last(7)
        check("two_viewers_each_their_own", a == ["first", "firsts_helper"] && b == ["second"], "\(a.sorted()) and \(b.sorted())")

        want([["n": 8, "kbps": 96, "from": "front"]])
        for (app, own) in [(first, ["first", "firsts_helper"]), (second, ["second"]), (first, ["first", "firsts_helper"])] as [(URL, [String])] {
            front(app)
            let h = ear.hears(8, after: 2)
            check("the_app_in_front", h == Set(own), "\(app.deletingPathExtension().lastPathComponent) in front: \(h.sorted())")
        }

        want([["n": 9, "kbps": 96, "from": "app", "app": "com.example.second-tone"]])
        _ = ear.hears(9, after: 2)
        end("com.example.second-tone")
        let after = ear.hears(9, after: 2), gone = said("soundGone") as? [Int] ?? []
        check("an_app_that_ended_is_silent", after.isEmpty, "\(after.sorted())")
        check("and_it_is_said", gone == [9], "\(gone)")
        open(second, ["tone", "1000", me])
        let again = ear.hears(9, after: 4)
        check("opened_again_it_is_heard_again", again == ["second"], "\(again.sorted()), not open: \(said("soundGone") ?? "?")")

        // A browser whose sound is a helper's, as Chrome's and MOSS's own are: Electron, where the run names one.
        if let path = ProcessInfo.processInfo.environment["SOUND_ELECTRON"] {
            let page = Fixture.folder.appendingPathComponent("browser")
            try? FileManager.default.createDirectory(at: page, withIntermediateDirectories: true)
            try? Fixture.page(1800).write(to: page.appendingPathComponent("tone.html"), atomically: true, encoding: .utf8)
            try? "{\"main\":\"main.js\"}".write(to: page.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)
            try? """
            const { app, BrowserWindow } = require("electron");
            app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
            app.whenReady().then(() => new BrowserWindow({ width: 200, height: 120 }).loadFile("tone.html"));
            """.write(to: page.appendingPathComponent("main.js"), atomically: true, encoding: .utf8)
            // Asked for before it is open: what plays is a helper that it starts later still. Twice, for how soon macOS hears that helper is not always the same.
            var tries: [String] = [], good = true, listed: [String] = []
            for time in 0..<2 {
                let all = 20 + time * 2, one = all + 1
                want([["n": all, "kbps": 96, "from": "all"], ["n": one, "kbps": 96, "from": "app", "app": "com.github.Electron"]])
                open(URL(fileURLWithPath: path), [page.path, "--disable-gpu", "--use-mock-keychain", "--user-data-dir=\(page.path)/data\(time)"])
                let t = bothHear("browser", all: all, one: one)
                // And it stays so, also over the capture that is begun a second later.
                let later = ear.hears(one, after: 2.5)
                row("a_browser_\(time)", t.words)
                tries.append("\(t.words)\(later == ["browser"] ? "" : ", then \(later.sorted())")")
                good = good && t.both && later == ["browser"]
                listed = names()
                end("com.github.Electron")
                usleep(1_500_000)
            }
            check("only_a_browser", good && listed.contains("Electron"), "\(tries); listed \(listed)")
        }
        // An app that another program started itself, and not macOS: how it is then is macOS's affair, and only said here.
        var began: [String] = []
        for time in 0..<2 {
            end("com.example.second-tone")
            usleep(1_500_000)
            let child = Process(), all = 40 + time * 2, one = all + 1
            child.executableURL = Fixture.program(second)
            child.arguments = ["tone", "1000", me]
            child.standardOutput = FileHandle.nullDevice
            child.standardError = FileHandle.nullDevice
            // Once it is asked for before it is there, once after.
            let wanted: [[String: Any]] = [["n": all, "kbps": 96, "from": "all"], ["n": one, "kbps": 96, "from": "app", "app": "com.example.second-tone"]]
            if time == 0 { want(wanted) }
            try? child.run()
            if time == 1 { usleep(1_500_000); want(wanted) }
            began.append(bothHear("second", all: all, one: one).words)
            row("started_by_another_\(time)", began[time])
            child.terminate()
        }
        row("an_app_started_by_another_program", "\(began)")
        want([])
        let none = ear.hears(9, after: 1.5).union(ear.last(12))
        check("none", none.isEmpty, "\(none.sorted())")
        // macOS's own question for a permission would be a window of one of these.
        row("questions_on_the_screen", questions())
        row("helper_errors", "\(v.errors)")
        v.send(["op": "stop"])
        _ = v.wait("stopped", seconds: 8)
        _ = v.finish()
        for id in ["com.example.first-tone", "com.example.second-tone", "com.example.page-tone"] { end(id) }
        Watchdog.disarm()
        row("as_it_should_be", !failed)
        if failed { exit(1) }
    }

    /// Opened as the Finder opens it, so that it is an app of its own and no child of this run.
    private static func open(_ app: URL, _ args: [String]) { launch(app, args, new: true) }
    private static func front(_ app: URL) { launch(app, [], new: false) }
    private static func launch(_ app: URL, _ args: [String], new: Bool) {
        let c = NSWorkspace.OpenConfiguration(), came = DispatchSemaphore(value: 0), from = Date()
        c.arguments = args
        c.createsNewApplicationInstance = new
        c.activates = true
        c.promptsUserIfNeeded = false
        NSWorkspace.shared.openApplication(at: app, configuration: c) { running, error in
            if let error { Harness.row("sound_open_problem", "\(app.lastPathComponent): \(error.localizedDescription)") }
            came.signal()
        }
        let there = came.wait(timeout: .now() + 20) == .success
        Harness.row("sound_open", "\(app.lastPathComponent) \(there ? "after" : "said nothing in") \(String(format: "%.1f", Date().timeIntervalSince(from))) s")
    }
    private static func end(_ id: String) { for a in NSRunningApplication.runningApplications(withBundleIdentifier: id) { kill(a.processIdentifier, SIGKILL) } }
    private static func questions() -> [String] {
        (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).compactMap { $0[kCGWindowOwnerName as String] as? String }.filter { ["UserNotificationCenter", "universalAccessAuthWarn", "SecurityAgent", "CoreServicesUIAgent"].contains($0) }
    }

    /// The packets of each sound, decoded, and which tones are in the last second of them.
    final class Ear: @unchecked Sendable {
        private let lock = NSLock()
        private var decoders: [Int: OpusDecoder] = [:], samples: [Int: [(ns: UInt64, v: [Float])]] = [:]

        func take(n: Int, _ packet: [UInt8]) {
            lock.lock(); defer { lock.unlock() }
            if decoders[n] == nil { decoders[n] = OpusDecoder() }
            guard let v = decoders[n]?.decode(packet) else { return }
            samples[n, default: []].append((Clock.nowNs(), v))
        }
        func hears(_ n: Int, after seconds: Double) -> Set<String> { usleep(useconds_t(seconds * 1_000_000)); return last(n) }
        func last(_ n: Int) -> Set<String> {
            let from = Clock.nowNs() - 1_000_000_000
            lock.lock(); let v = (samples[n] ?? []).filter { $0.ns >= from }.flatMap(\.v); lock.unlock()
            guard v.count > 9_600 else { return [] }
            return Set(tones.filter { amplitude(v, $0.hz) > 0.01 }.map(\.name))
        }
        /// Of one tone in them (Goertzel).
        private func amplitude(_ v: [Float], _ hz: Double) -> Double {
            let w = 2 * Double.pi * hz / 48_000, c = 2 * cos(w)
            var a = 0.0, b = 0.0
            for x in v { let s = Double(x) + c * a - b; b = a; a = s }
            return 2 * (a * a + b * b - c * a * b).squareRoot() / Double(v.count)
        }
    }

    /// 20 ms of Opus to the left channel's samples.
    final class OpusDecoder {
        private var converter: AudioConverterRef?
        private var packet: [UInt8] = [], given = true, about = AudioStreamPacketDescription()
        init?() {
            var from = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0, mFramesPerPacket: 960, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
            var to = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: 8, mFramesPerPacket: 1, mBytesPerFrame: 8, mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0)
            guard AudioConverterNew(&from, &to, &converter) == noErr else { return nil }
        }
        deinit { if let c = converter { AudioConverterDispose(c) } }
        func decode(_ p: [UInt8]) -> [Float]? {
            guard let c = converter else { return nil }
            packet = p; given = false
            var out = [Float](repeating: 0, count: 960 * 2), frames = UInt32(960)
            let me = Unmanaged.passUnretained(self).toOpaque()
            let status = out.withUnsafeMutableBytes { b -> OSStatus in
                var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 2, mDataByteSize: UInt32(b.count), mData: b.baseAddress))
                return AudioConverterFillComplexBuffer(c, { _, n, list, desc, me in
                    let d = Unmanaged<OpusDecoder>.fromOpaque(me!).takeUnretainedValue()
                    guard !d.given else { n.pointee = 0; return 1 }
                    d.given = true
                    n.pointee = 1
                    d.packet.withUnsafeMutableBytes { list.pointee.mBuffers = AudioBuffer(mNumberChannels: 2, mDataByteSize: UInt32($0.count), mData: $0.baseAddress) }
                    d.about = AudioStreamPacketDescription(mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: UInt32(d.packet.count))
                    withUnsafeMutablePointer(to: &d.about) { desc?.pointee = $0 }
                    return noErr
                }, me, &frames, &list, nil)
            }
            guard status == noErr || status == 1, frames > 0 else { return nil }
            return (0..<Int(frames)).map { out[$0 * 2] }
        }
    }
}
