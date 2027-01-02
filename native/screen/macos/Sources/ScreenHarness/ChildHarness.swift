import AppKit
import CoreVideo
import ScreenCore
import ImageIO

/// Plays the engine and a viewer: spawns `moss-screen`, speaks the wire to it, decodes the video it
/// gets back, and acknowledges what it decodes.
final class Viewer: @unchecked Sendable {
    let card: Card
    private let proc = Process()
    private let toChild = Pipe()
    let fromChild = Pipe()
    var helperPid: Int32 { proc.processIdentifier }
    private let writeLock = NSLock()
    let lock = NSLock()
    private let cond = NSCondition()

    // events
    private var events: [[String: Any]] = []
    var statsHistory: [(ns: UInt64, s: [String: Any])] = []
    var statsCount = 0
    var cursorEvents = 0, cursorShapes = 0, cursorPngBytes = 0, errors: [String] = []

    // stream state
    var decoder: VideoDecoder?
    var frameInfo: [Int64: (ts: Int64, recvNs: UInt64)] = [:]
    var nextN: Int64 = 0
    var g2g: [Double] = [], pipeMs: [Double] = [], decMs: [Double] = [], decodedNs: [UInt64] = []
    var videoFrames = 0, videoBytes = 0, configs = 0, unreadable = 0, keyframesSeen = 0
    /// What each config said ("h264 avc1.…"), and when each keyframe and each decoded picture came.
    var said: [String] = [], sets: [[UInt8]] = [], keyNs: [UInt64] = [], pictureNs: [UInt64] = []
    var lastFlag: Bool? = nil
    var flipNs: UInt64 = 0
    var width = 0, height = 0
    var ackDelayMs: Double = 0
    /// A link that carries this many kbit/s one frame at a time: acks come when the frame has been through it (0: no such link).
    var linkKbps: Double = 0
    private var linkFreeMs = 0.0
    private var frameBytes: [Int64: Int] = [:]
    /// Stills mode: pictures are JPEG, kept as (timestamp, arrival, size, whether it decodes), and acknowledged through `linkKbps`.
    var stillsMode = false
    var stills: [(ts: Int64, recvNs: UInt64, bytes: Int, decodes: Bool)] = []
    var scale = 1.0
    var origin = CGPoint.zero
    var warmup = 30
    var samples = 0
    /// The last picture decoded.
    var lastPicture: CVPixelBuffer?
    /// Hears each picture decoded, and each packet of sound with its number.
    var onPicture: ((CVPixelBuffer) -> Void)?
    var onSound: ((Int, [UInt8]) -> Void)?

    /// `arguments` and `environment` are for a helper started through a launcher (the spawn trampoline on a Bun): `helper` is then
    /// the launcher. Left out, the helper is started as it is, with this process's environment.
    init(card: Card, helper: URL, arguments: [String] = [], environment: [String: String]? = nil) throws {
        self.card = card
        proc.executableURL = helper
        proc.arguments = arguments
        if let environment = environment { proc.environment = environment }
        proc.standardInput = toChild
        proc.standardOutput = fromChild
        try proc.run()
        Watchdog.register(proc)
        let (s, o) = Harness.onMain { (card.scale, card.origin) }
        scale = s; origin = o
        let t = Thread { [self] in readLoop() }
        t.start()
    }

    func send(_ o: [String: Any]) {
        writeLock.lock(); defer { writeLock.unlock() }
        let b = Wire.control(o)
        let fd = toChild.fileHandleForWriting.fileDescriptor
        var off = 0
        while off < b.count {
            let n = b[off...].withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
            if n <= 0 { return }
            off += n
        }
    }

    private func readLoop() {
        let reader = WireReader()
        let fd = fromChild.fileHandleForReading.fileDescriptor
        var buf = [UInt8](repeating: 0, count: 1 << 16)
        while true {
            let n = Darwin.read(fd, &buf, buf.count)
            if n <= 0 { break }
            for m in reader.feed(Array(buf[0..<n])) {
                if m.type == Wire.typeControl, let j = JSONWire.parse(m.payload) { onEvent(j) }
                else if m.type == Wire.typeVideo { onVideo(m.payload) }
            }
        }
        cond.lock(); events.append(["ev": "eof"]); cond.broadcast(); cond.unlock()
    }

    private func onEvent(_ j: [String: Any]) {
        let ev = j["ev"] as? String ?? ""
        lock.lock()
        switch ev {
        case "stats": statsHistory.append((Clock.nowNs(), j)); statsCount += 1
        case "cursor": cursorEvents += 1
        case "cursorShape": cursorShapes += 1; cursorPngBytes += ((j["png"] as? String)?.count ?? 0) * 3 / 4
        case "error": errors.append((j["message"] as? String) ?? "?")
        default: break
        }
        lock.unlock()
        cond.lock(); events.append(j); cond.broadcast(); cond.unlock()
    }

    /// Waits for the next event named `ev`; events before it are passed over.
    func wait(_ ev: String, seconds: Double = 15) -> [String: Any]? {
        let deadline = Date().addingTimeInterval(seconds)
        cond.lock(); defer { cond.unlock() }
        while true {
            if let i = events.firstIndex(where: { ($0["ev"] as? String) == ev }) { let e = events[i]; events.removeFirst(i + 1); return e }
            if events.contains(where: { ($0["ev"] as? String) == "eof" }) { return nil }
            if !cond.wait(until: deadline) { return nil }
        }
    }

    /// `wait`, and when it gives up the run ends with a `child_timeout` row naming `phase` and the event.
    @discardableResult
    func require(_ ev: String, seconds: Double = 15, phase: String) -> [String: Any] {
        if let e = wait(ev, seconds: seconds) { return e }
        cond.lock()
        let ended = events.contains { ($0["ev"] as? String) == "eof" }
        cond.unlock()
        Watchdog.timedOut(phase: phase, waitingFor: ev, seconds: seconds, ended: ended)
    }

    func resetStream() {
        // The old decoder is finished before the lock is taken: finishing waits for its frames, and a frame's callback takes the lock.
        lock.lock(); let old = decoder; lock.unlock()
        old?.finish()
        lock.lock()
        frameInfo = [:]; frameBytes = [:]; linkFreeMs = 0; nextN = 0; stills = []
        g2g = []; pipeMs = []; decMs = []; decodedNs = []
        videoFrames = 0; videoBytes = 0; configs = 0; unreadable = 0; keyframesSeen = 0; samples = 0
        said = []; sets = []; keyNs = []; pictureNs = []
        lastFlag = nil; flipNs = 0
        decoder = VideoDecoder { [weak self] pb, n, decNs in self?.onDecoded(pb, n, decNs) }
        lock.unlock()
    }

    private func onVideo(_ payload: [UInt8]) {
        let recv = Clock.nowNs()
        guard let f = StreamFrame.parse(payload) else { return }
        if f.kind == StreamFrame.kindSound { onSound?(Int(payload[2]), f.payload); return }
        lock.lock()
        if f.kind == StreamFrame.kindConfig {
            configs += 1
            if let c = JSONWire.parse(f.payload) { said.append("\(c["codec"] ?? "?") \(c["codecString"] ?? "?")") }
            lock.unlock()
            return
        }
        if stillsMode {
            guard f.kind == StreamFrame.kindFrame else { lock.unlock(); return }
            let size = f.payload.count
            let decodes = CGImageSourceCreateWithData(Data(f.payload) as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) } != nil
            stills.append((f.timestampUs, recv, size, decodes))
            var delay = ackDelayMs
            if linkKbps > 0 {
                let nowMs = Double(Clock.nowNs()) / 1e6
                linkFreeMs = max(nowMs, linkFreeMs) + Double(size) * 8 / linkKbps
                delay = (linkFreeMs - nowMs) + ackDelayMs
            }
            let ack: [String: Any] = ["op": "ack", "timestamp": f.timestampUs, "needKeyframe": false]
            lock.unlock()
            DispatchQueue.global().asyncAfter(deadline: .now() + delay / 1000) { [weak self] in self?.send(ack) }
            return
        }
        guard f.kind == StreamFrame.kindFrame, let dec = decoder else { lock.unlock(); return }
        let n = nextN
        nextN += 1
        frameInfo[n] = (f.timestampUs, recv)
        frameBytes[n] = f.payload.count
        videoFrames += 1
        videoBytes += f.payload.count
        if f.key { keyframesSeen += 1; keyNs.append(recv); if sets.isEmpty { sets = AnnexB.split(f.payload).filter { $0.count < 200 } } }
        lock.unlock()
        dec.feed(f.payload, index: n)
    }

    private func onDecoded(_ pb: CVPixelBuffer, _ n: Int64, _ decNs: UInt64) {
        CVPixelBufferLockBaseAddress(pb, .readOnly)
        guard let base = CVPixelBufferGetBaseAddress(pb) else { CVPixelBufferUnlockBaseAddress(pb, .readOnly); return }
        let r = TestCard.read(base: base, stride: CVPixelBufferGetBytesPerRow(pb), bufferWidth: CVPixelBufferGetWidth(pb),
                              bufferHeight: CVPixelBufferGetHeight(pb), scale: scale,
                              originX: Double(origin.x), originY: Double(origin.y))
        CVPixelBufferUnlockBaseAddress(pb, .readOnly)
        onPicture?(pb)
        let now = card.currentCounter
        lock.lock()
        let info = frameInfo.removeValue(forKey: n)
        lastPicture = pb
        pictureNs.append(decNs)
        if let f = r.flag, f != lastFlag { lastFlag = f; flipNs = decNs }
        if let info = info, let c = r.counter, c <= now, now - c < 5000 {
            let drawn = card.drawnNs(c)
            if drawn > 0, decNs > drawn, info.recvNs >= drawn {
                samples += 1
                if samples > warmup {
                    g2g.append(Double(decNs - drawn) / 1e6)
                    pipeMs.append(Double(info.recvNs - drawn) / 1e6)
                    decMs.append(Double(decNs - info.recvNs) / 1e6)
                    decodedNs.append(decNs)
                }
            } else { unreadable += 1 }
        } else { unreadable += 1 }
        var delay = ackDelayMs
        if linkKbps > 0, let b = frameBytes.removeValue(forKey: n) {
            let nowMs = Double(Clock.nowNs()) / 1e6
            linkFreeMs = max(nowMs, linkFreeMs) + Double(b) * 8 / linkKbps
            delay = (linkFreeMs - nowMs) + ackDelayMs
        }
        lock.unlock()
        if let info = info {
            let ack: [String: Any] = ["op": "ack", "timestamp": info.ts, "needKeyframe": false]
            if delay > 0 { DispatchQueue.global().asyncAfter(deadline: .now() + delay / 1000) { [weak self] in self?.send(ack) } }
            else { send(ack) }
        }
    }

    func freshStats() -> [String: Any]? {
        lock.lock(); let before = statsCount; lock.unlock()
        send(["op": "stats"])
        let end = Date().addingTimeInterval(3)
        while Date() < end {
            lock.lock(); let c = statsCount; let last = statsHistory.last?.s; lock.unlock()
            if c > before { return last }
            usleep(20_000)
        }
        return nil
    }

    func finish() -> Int32 {
        send(["op": "shutdown"])
        let end = Date().addingTimeInterval(8)
        while proc.isRunning && Date() < end { usleep(50_000) }
        defer { Watchdog.unregister(proc) }
        if proc.isRunning { proc.terminate(); return -1 }
        return proc.terminationStatus
    }
}

enum ChildHarness {
    static func row(_ k: String, _ v: String) { Harness.row(k, v) }
    static func i(_ d: [String: Any]?, _ k: String) -> Int { Int(JSONWire.number(d?[k]) ?? 0) }

    /// The whole child run is bound to this many seconds (a green run takes about two minutes); each phase has its own budget.
    static let runBoundSeconds = 480.0

    /// A stand-in for the helper that never answers (`/bin/cat` echoes the harness's own lines and never sends `ready`): the
    /// run must end with a `child_timeout` row and a non-zero exit, inside its bound.
    static func standIn(card: Card, helper: String, silent: Bool) {
        Watchdog.start(runSeconds: runBoundSeconds)
        Watchdog.enter("phase 0 (start)", seconds: 20)
        let v: Viewer
        do { v = try Viewer(card: card, helper: URL(fileURLWithPath: helper)) } catch { row("child", "can't run: \(error)"); exit(2) }
        if silent {
            // Waits for the helper's `ready`, which a stand-in never sends.
            v.require("ready", seconds: 4, phase: "phase 0 (start)")
        } else {
            // Blocks where no wait is: only the phase budget ends it.
            Watchdog.enter("phase 0 (stand-in, no wait)", seconds: 3)
            Watchdog.step("a call that never returns")
            while true { sleep(60) }
        }
        _ = v.finish()
    }

    static func run(card: Card) {
        guard let exe = Bundle.main.executableURL else { row("child", "can't run: no executable path"); return }
        let helper = exe.deletingLastPathComponent().appendingPathComponent("moss-screen")
        Watchdog.start(runSeconds: runBoundSeconds)
        Watchdog.enter("phase 0 (start)", seconds: 60)
        Watchdog.step("starting the helper")
        let v: Viewer
        do { v = try Viewer(card: card, helper: helper) } catch { row("child", "can't run: \(error)"); return }
        guard v.wait("ready") != nil else {
            row("child", "can't run: no ready event")
            Watchdog.timedOut(phase: "phase 0 (start)", waitingFor: "ready", seconds: 15, ended: false)
        }
        row("child_ready", "true")
        Watchdog.step("asking for permissions, displays, encoders")
        // The grants as the helper sees them, read only (the `permissions` op never prompts).
        v.send(["op": "permissions"])
        if let p = v.wait("permissions", seconds: 5) {
            row("child_permissions", "screenRecording=\(p["screenRecording"] as? Bool ?? false) accessibility=\(p["accessibility"] as? Bool ?? false)")
        } else {
            row("child_permissions", "no answer")
            Watchdog.timedOut(phase: "phase 0 (start)", waitingFor: "permissions", seconds: 5, ended: false)
        }

        v.send(["op": "displays"])
        let d = v.require("displays", phase: "phase 0 (start)")
        if let list = d["displays"] as? [[String: Any]] {
            row("helper_displays", "\(list.count)")
            for x in list { row("helper_display_\(i(x, "id"))", "\(Int(JSONWire.number(x["width"]) ?? 0))x\(Int(JSONWire.number(x["height"]) ?? 0)) scale=\(JSONWire.number(x["scale"]) ?? 0) main=\(x["main"] as? Bool ?? false)") }
        }
        v.send(["op": "encoders"])
        let e = v.require("encoders", phase: "phase 0 (start)")
        if let list = e["encoders"] as? [[String: Any]] {
            row("encoders_h264_listed", "\(list.count)")
            for (k, x) in list.enumerated() { row("encoder_\(k)", "\(x["id"] ?? "") | \(x["name"] ?? "") | hardware=\(x["hardware"] as? Bool ?? false)") }
            row("encoder_hardware_id", (e["hardwareId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "none listed")
        }
        // Each listed encoder asked for by name, with and without low-latency rate control, and what it reads back.
        for info in VideoEncoder.list().filter({ $0.codec == "avc1" }) {
            for ll in [true, false] {
                let tag = "encoder_try_\(info.id)_lowlatency=\(ll)"
                do {
                    let enc = try VideoEncoder(width: 1280, height: 720, bitrate: 4_000_000, fps: 60, encoderID: info.id, lowLatency: ll)
                    row(tag, "created, EncoderID=\(enc.encoderID) hardware=\(enc.hardware) prepare=\(enc.propertyStatus["prepare"] ?? -1)")
                    enc.finish()
                } catch { row(tag, "can't create: \(error)") }
            }
        }
        // The default session without a name, as the stream would make it.
        if let enc = try? VideoEncoder(width: 1280, height: 720, bitrate: 4_000_000, fps: 60) {
            row("encoder_default_lowlatency=true", "EncoderID=\(enc.encoderID) hardware=\(enc.hardware)")
            enc.finish()
        }
        if let enc = try? VideoEncoder(width: 1280, height: 720, bitrate: 4_000_000, fps: 60, lowLatency: false) {
            row("encoder_default_lowlatency=false", "EncoderID=\(enc.encoderID) hardware=\(enc.hardware)")
            enc.finish()
        }

        // 1. Glass to glass across the process boundary, simple picture, then clicks and keys.
        Watchdog.enter("phase 1 (glass to glass)", seconds: 260)
        Watchdog.step("waiting for \"started\"")
        Harness.onMain { card.heavy = false; card.running = true }
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 6000, "fps": 60])
        guard let st = v.wait("started", seconds: 20) else {
            row("child_start", "can't run: \(v.errors.first ?? "no started event")")
            Watchdog.timedOut(phase: "phase 1 (glass to glass)", waitingFor: "started", seconds: 20, ended: false)
        }
        Watchdog.step("collecting frames and sending input")
        row("child_started", "\(i(st, "width"))x\(i(st, "height")) encoder=\(st["encoder"] ?? "") hardware=\(st["hardware"] ?? "") window=\(i(st, "window"))")
        let begin = Date()
        while Date().timeIntervalSince(begin) < 70 {
            v.lock.lock(); let n = v.g2g.count; v.lock.unlock()
            if n >= 630 { break }
            usleep(50_000)
        }
        report(v, "child_g2g")

        clickTest(v, card: card, clicks: 50)

        Watchdog.step("waiting for \"stopped\"")
        v.send(["op": "stop"])
        v.require("stopped", phase: "phase 1 (glass to glass)")

        // 2. Rate control under a heavy picture: a good viewer, a slow one, a good one again.
        Watchdog.enter("phase 2 (rate control)", seconds: 140)
        Watchdog.step("waiting for \"started\"")
        Harness.onMain { card.heavy = true }
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 4000, "fps": 60, "window": 2])
        guard v.wait("started", seconds: 20) != nil else {
            row("abr", "can't run: no started event")
            Watchdog.timedOut(phase: "phase 2 (rate control)", waitingFor: "started", seconds: 20, ended: false)
        }
        Watchdog.step("under three viewers")
        for (name, delay, seconds) in [("A_prompt_acks", 0.0, 8.0), ("B_acks_250ms", 250.0, 10.0), ("C_prompt_acks_again", 0.0, 16.0)] {
            v.lock.lock(); v.ackDelayMs = delay; v.lock.unlock()
            let s0 = v.freshStats()
            let t0 = Date()
            var minK = i(s0, "kbps"), maxK = minK
            while Date().timeIntervalSince(t0) < seconds {
                usleep(1_000_000)
                v.lock.lock(); let last = v.statsHistory.last?.s; v.lock.unlock()
                let k = i(last, "kbps")
                if k > 0 { minK = min(minK, k); maxK = max(maxK, k) }
                row("abr_trace_\(name.prefix(1))", "kbps=\(k) sent=\(i(last, "sent")) dropped=\(i(last, "dropped")) out=\(i(last, "outstanding")) busy=\(i(last, "busy")) captured=\(i(last, "captured")) bytes=\(i(last, "bytes"))")
            }
            let s1 = v.freshStats()
            let dur = Date().timeIntervalSince(t0)
            let sent = i(s1, "sent") - i(s0, "sent"), bytes = i(s1, "bytes") - i(s0, "bytes"), dropped = i(s1, "dropped") - i(s0, "dropped")
            let p = "abr_\(name)"
            row("\(p)_kbps_start_end", "\(i(s0, "kbps")) -> \(i(s1, "kbps"))")
            row("\(p)_kbps_min_max", "\(minK) / \(maxK)")
            row("\(p)_sent_fps", Stats.fmt(Double(sent) / dur))
            row("\(p)_achieved_kbps", Stats.fmt(Double(bytes) * 8 / dur / 1000))
            row("\(p)_dropped", "\(dropped)")
            row("\(p)_lowered_raised_total", "\(i(s1, "lowered")) / \(i(s1, "raised"))")
            row("\(p)_rtt_ms", Stats.fmt(JSONWire.number(s1?["rttMs"]) ?? 0))
        }
        v.lock.lock(); v.ackDelayMs = 0; v.lock.unlock()
        Watchdog.step("waiting for \"stopped\"")
        v.send(["op": "stop"])
        v.require("stopped", phase: "phase 2 (rate control)")

        // 3. A screen that does not change: the dirty-rect skip.
        Watchdog.enter("phase 3 (static screen)", seconds: 60)
        Watchdog.step("waiting for \"started\"")
        Harness.onMain { card.heavy = false; card.running = false }
        usleep(1_500_000)
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 6000, "fps": 60])
        if v.wait("started", seconds: 20) != nil {
            sleep(6)
            let s = v.freshStats()
            row("static_6s_frames_sent", "\(i(s, "sent"))")
            row("static_6s_bytes_sent", "\(i(s, "bytes"))")
            row("static_6s_captured", "\(i(s, "captured"))")
            row("static_6s_skipped_empty", "\(i(s, "skippedEmpty"))")
            v.lock.lock()
            let dirties = v.statsHistory.suffix(6).map { ($0.s["dirty"] as? String) ?? "?" }
            v.lock.unlock()
            row("static_dirty_samples", dirties.joined(separator: " | "))
            row("static_frame_statuses", (s?["statuses"] as? String) ?? "?")
            // A keyframe asked for on a still screen is made from the last picture.
            let sentBefore = i(s, "sent")
            v.send(["op": "keyframe"])
            usleep(800_000)
            let s2 = v.freshStats()
            row("static_keyframe_on_request", "\(i(s2, "sent") > sentBefore && i(s2, "keyframes") >= 2)")
        } else {
            row("static", "can't run: no started event")
            Watchdog.timedOut(phase: "phase 3 (static screen)", waitingFor: "started", seconds: 20, ended: false)
        }
        Watchdog.step("waiting for \"stopped\"")
        Harness.onMain { card.running = true }
        v.send(["op": "stop"])
        v.require("stopped", phase: "phase 3 (static screen)")

        // 4. A relayed link carries about 92 KB/s (0.74 Mbit/s) and no video: the engine asks for still pictures, JPEG at half
        // the size, one a second, a window of one. The viewer's acks come only when each picture has been through a 740 kbps
        // link and a 30 ms round trip. Pictures must arrive at about one a second with no delay that keeps growing.
        Watchdog.enter("phase 4 (stills)", seconds: 90)
        Watchdog.step("resetting the stream")
        Harness.onMain { card.heavy = true; card.running = true }
        v.resetStream()
        Watchdog.step("waiting for \"started\"")
        v.lock.lock(); v.stillsMode = true; v.linkKbps = 740; v.ackDelayMs = 30; v.lock.unlock()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "codec": "jpeg", "scale": 0.5, "fps": 1, "window": 1, "quality": 0.6, "maxKbps": 450])
        if let st = v.wait("started", seconds: 20) {
            row("stills_started", "\(i(st, "width"))x\(i(st, "height")) codec=\(st["codec"] ?? "") outputScale=\(Stats.fmt(JSONWire.number(st["outputScale"]) ?? 0)) fps=\(Stats.fmt(JSONWire.number(st["fps"]) ?? 0)) window=\(i(st, "window"))")
            let t0 = Date()
            usleep(20_000_000)
            let dur = Date().timeIntervalSince(t0)
            v.lock.lock(); let pics = v.stills; v.lock.unlock()
            let s1 = v.freshStats()
            row("stills_pictures", "\(pics.count)")
            row("stills_per_second", Stats.fmt(Double(pics.count) / dur))
            row("stills_all_decode", "\(!pics.isEmpty && pics.allSatisfy { $0.decodes })")
            if !pics.isEmpty {
                let sizes = pics.map { Double($0.bytes) }
                row("stills_bytes_p50_max", "\(Int(Stats.percentile(sizes, 0.5))) / \(Int(sizes.max() ?? 0))")
                row("stills_achieved_kbps", Stats.fmt(Double(pics.reduce(0) { $0 + $1.bytes }) * 8 / dur / 1000))
                // Delay of each picture: when it arrived, against when it was taken (the stream's clock starts at `start`).
                let first = pics[0]
                let lateness = pics.map { Double($0.recvNs - first.recvNs) / 1e6 - Double($0.ts - first.ts) / 1e3 }
                let half = lateness.count / 2
                if half >= 2 {
                    let early = Stats.percentile(Array(lateness[..<half]), 0.5), late = Stats.percentile(Array(lateness[half...]), 0.5)
                    row("stills_lateness_early_late_ms", "\(Stats.fmt(early)) / \(Stats.fmt(late))")
                    row("stills_no_growing_delay", "\(late - early < 1500)")
                }
                let gaps = zip(pics.dropFirst(), pics).map { Double($0.0.recvNs - $0.1.recvNs) / 1e9 }
                if !gaps.isEmpty { row("stills_gap_p50_max_s", "\(Stats.fmt(Stats.percentile(gaps, 0.5))) / \(Stats.fmt(gaps.max() ?? 0))") }
            }
            row("stills_dropped_by_window", "\(i(s1, "dropped"))")
        } else {
            row("stills", "can't run: no started event")
            Watchdog.timedOut(phase: "phase 4 (stills)", waitingFor: "started", seconds: 20, ended: false)
        }
        Watchdog.step("waiting for \"stopped\"")
        v.lock.lock(); v.stillsMode = false; v.linkKbps = 0; v.ackDelayMs = 0; v.lock.unlock()
        v.send(["op": "stop"])
        v.require("stopped", phase: "phase 4 (stills)")
        Watchdog.enter("phase 5 (end)", seconds: 30)
        Watchdog.step("waiting for the helper to exit")

        v.lock.lock()
        row("cursor_events", "\(v.cursorEvents)")
        row("cursor_shapes_sent", "\(v.cursorShapes) png_bytes=\(v.cursorPngBytes)")
        row("helper_errors", "\(v.errors.count)\(v.errors.first.map { " first=\($0)" } ?? "")")
        v.lock.unlock()
        row("helper_exit_status", "\(v.finish())")
        Watchdog.disarm()
    }

    static func report(_ v: Viewer, _ tag: String) {
        v.lock.lock()
        let g = v.g2g, p = v.pipeMs, d = v.decMs, t = v.decodedNs
        let frames = v.videoFrames, bytes = v.videoBytes, keys = v.keyframesSeen, unread = v.unreadable
        v.lock.unlock()
        row("\(tag)_frames", "\(g.count)")
        if g.isEmpty { row(tag, "can't run: no frame with a readable time code"); return }
        row("\(tag)_p50_ms", Stats.fmt(Stats.percentile(g, 0.5)))
        row("\(tag)_p95_ms", Stats.fmt(Stats.percentile(g, 0.95)))
        row("\(tag)_p99_ms", Stats.fmt(Stats.percentile(g, 0.99)))
        if t.count > 1 { row("\(tag)_fps", Stats.fmt(Double(t.count - 1) / max(Double(t.last! - t.first!) / 1e9, 0.001))) }
        row("\(tag)_to_viewer_p50_ms", Stats.fmt(Stats.percentile(p, 0.5)))
        row("\(tag)_decode_p50_ms", Stats.fmt(Stats.percentile(d, 0.5)))
        row("\(tag)_wire_frames_bytes_keys", "\(frames) \(bytes) \(keys)")
        row("\(tag)_unreadable", "\(unread)")
    }

    static func clickTest(_ v: Viewer, card: Card, clicks: Int) {
        let centre = TestCard.blockCenter
        let x = Double(v.origin.x) + Double(centre.x), y = Double(v.origin.y) + Double(centre.y)
        var seen: [Double] = []
        for _ in 0..<clicks {
            let before = Harness.onMain { card.view.flag }
            v.lock.lock(); v.flipNs = 0; v.lock.unlock()
            let t0 = Clock.nowNs()
            v.send(["op": "input", "kind": "move", "x": x, "y": y])
            v.send(["op": "input", "kind": "down", "button": "left", "x": x, "y": y])
            v.send(["op": "input", "kind": "up", "button": "left", "x": x, "y": y])
            let deadline = Date().addingTimeInterval(2)
            while Date() < deadline {
                v.lock.lock(); let f = v.lastFlag; let ns = v.flipNs; v.lock.unlock()
                if f == !before && ns >= t0 { seen.append(Double(ns - t0) / 1e6); break }
                usleep(1000)
            }
            usleep(150_000)
        }
        row("child_input_click_seen", "\(seen.count)/\(clicks)")
        if !seen.isEmpty {
            row("child_input_click_p50_ms", Stats.fmt(Stats.percentile(seen, 0.5)))
            row("child_input_click_p95_ms", Stats.fmt(Stats.percentile(seen, 0.95)))
        }
        let k0 = Harness.onMain { card.view.keys }
        v.send(["op": "input", "kind": "keyDown", "code": 0, "flags": []])
        v.send(["op": "input", "kind": "keyUp", "code": 0, "flags": []])
        usleep(400_000)
        let k1 = Harness.onMain { card.view.keys }
        row("child_input_key_received", "\(k1 > k0)")
        v.send(["op": "input", "kind": "text", "text": "é日本"])
        usleep(400_000)
        let k2 = Harness.onMain { card.view.keys }
        row("child_input_text_received", "\(k2 > k1)")
        let w0 = Harness.onMain { card.view.wheels }
        v.send(["op": "input", "kind": "wheel", "dx": 0, "dy": -20])
        usleep(400_000)
        let w1 = Harness.onMain { card.view.wheels }
        row("child_input_wheel_received", "\(w1 > w0)")
    }
}
