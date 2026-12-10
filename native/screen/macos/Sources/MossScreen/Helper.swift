import AppKit
import CoreMedia
import CoreVideo
import ScreenCore

/// One helper process: it answers the engine's control messages, and while a stream runs it captures,
/// encodes, paces against the viewer's acks and writes the video onto stdout.
final class Helper: @unchecked Sendable {
    private let outLock = NSLock()
    private let reader = WireReader()
    private let ctrl = DispatchQueue(label: "moss-screen.ctrl")
    /// Encoder property changes and re-encodes run here, never inside the encoder's own output callback.
    private let work = DispatchQueue(label: "moss-screen.work")
    private let injector = InputInjector()
    private let cursors = CursorTracker()
    private var cursorTimer: DispatchSourceTimer?
    private var statsTimer: DispatchSourceTimer?

    // The running stream. Everything below is guarded by `lock`.
    private let lock = NSLock()
    private var capture: ScreenCapture?
    private var encoder: H264Encoder?
    private var pacer: Pacer?
    private var running = false
    private var startNs: UInt64 = 0
    private var nextIndex = 0
    private var tsByIndex: [Int64: Int64] = [:]
    private var wantKey = false
    private var gate = FrameGate(fps: 60)
    private var lastPB: CVPixelBuffer?
    private var lastPBNs: UInt64 = 0
    private var configSent = false
    private var width = 0, height = 0
    private var sent = 0, bytesSent = 0, keyframes = 0, busy = 0

    // MARK: wire

    func startReading() {
        send(event: ["ev": "ready", "version": 1, "pid": Int(ProcessInfo.processInfo.processIdentifier)])
        startCursorTimer()
        Thread.detachNewThread { [self] in
            var buf = [UInt8](repeating: 0, count: 65536)
            while true {
                let n = Darwin.read(0, &buf, buf.count)
                if n <= 0 { break }
                for m in reader.feed(Array(buf[0..<n])) where m.type == Wire.typeControl { handle(m.payload) }
                if reader.failed {
                    send(event: ["ev": "error", "message": "the control wire is broken"])
                    break
                }
            }
            shutdown()
        }
    }

    private func emit(_ bytes: [UInt8]) {
        outLock.lock(); defer { outLock.unlock() }
        var off = 0
        while off < bytes.count {
            let n = bytes[off...].withUnsafeBytes { Darwin.write(1, $0.baseAddress, $0.count) }
            if n <= 0 { return }
            off += n
        }
    }

    private func send(event: [String: Any]) { emit(Wire.control(event)) }

    // MARK: control

    private func handle(_ payload: [UInt8]) {
        guard let m = JSONWire.parse(payload), let op = m["op"] as? String else {
            send(event: ["ev": "error", "message": "a control message needs an op"])
            return
        }
        switch op {
        case "displays":
            send(event: ["ev": "displays", "displays": DisplayInfo.list().map { $0.json }])
        case "encoders":
            let list = H264Encoder.list().filter { $0.codec == "avc1" }
            send(event: ["ev": "encoders", "encoders": list.map { ["id": $0.id, "name": $0.name, "codec": $0.codec, "hardware": $0.hardware] as [String: Any] },
                         "hardwareId": list.first(where: { $0.hardware })?.id ?? ""])
        case "start":
            ctrl.async { [self] in start(m) }
        case "stop":
            ctrl.async { [self] in stopStream(reason: "requested") }
        case "keyframe":
            requestKeyframe()
        case "bitrate":
            if let k = JSONWire.number(m["kbps"]) { applyMax(Int(k)) }
        case "ack":
            if let ts = JSONWire.number(m["timestamp"]) {
                lock.lock()
                let a = pacer?.onAck(timestampUs: Int64(ts), needKeyframe: (m["needKeyframe"] as? Bool) ?? false, nowMs: nowMs())
                lock.unlock()
                if let a = a { apply(a) }
            }
        case "input":
            if let err = injector.handle(m) { send(event: ["ev": "error", "message": err]) }
        case "stats":
            sendStats()
        case "shutdown":
            shutdown()
        default:
            send(event: ["ev": "error", "message": "unknown op \(op)"])
        }
    }

    private func nowMs() -> Double { Double(Clock.nowNs()) / 1e6 }

    private func apply(_ a: PacerAction) {
        if let k = a.newKbps {
            work.async { [self] in lock.lock(); let e = encoder; lock.unlock(); e?.setBitrate(kbps: k) }
        }
        if a.requestKeyframe { work.async { [self] in requestKeyframe() } }
        if let f = a.newFps { lock.lock(); gate.setFps(f); lock.unlock() }
    }

    private func applyMax(_ kbps: Int) {
        lock.lock(); let a = pacer?.setMax(kbps: kbps); lock.unlock()
        if let a = a { apply(a) }
    }

    /// A keyframe on request. A still screen sends no pictures, so the last one is encoded again.
    private func requestKeyframe() {
        lock.lock()
        wantKey = true
        let pb = lastPB
        let stale = Clock.nowNs() &- lastPBNs > 100_000_000
        lock.unlock()
        if let pb = pb, stale { submit(pb, arrivedNs: Clock.nowNs()) }
    }

    // MARK: stream

    private func start(_ m: [String: Any]) {
        stopStream(reason: "restarted")
        let infos = DisplayInfo.list()
        let wantedID = UInt32(JSONWire.number(m["display"]) ?? Double(CGMainDisplayID()))
        guard let d = infos.first(where: { $0.id == wantedID }) else {
            send(event: ["ev": "error", "message": "no display \(wantedID)"])
            return
        }
        let maxKbps = Int(JSONWire.number(m["maxKbps"]) ?? 6000)
        let fps = max(1, min(120, Int(JSONWire.number(m["fps"]) ?? 60)))
        let window = Int(JSONWire.number(m["window"]) ?? 2)
        // A narrow link asks for a smaller picture (`scale` 0.25 to 1, `maxWidth` in pixels), a lower bitrate floor
        // (`minKbps`) and a frame rate that may fall before the bitrate does (`minFps`).
        let (w, h) = OutputSize.fit(pixelWidth: d.pixelWidth, pixelHeight: d.pixelHeight, scale: JSONWire.number(m["scale"]), maxWidth: JSONWire.number(m["maxWidth"]).map { Int($0) })
        let minKbps = max(50, min(maxKbps, Int(JSONWire.number(m["minKbps"]) ?? 300)))
        let minFps = JSONWire.number(m["minFps"]).map { max(1, min(fps, Int($0))) }
        let hardwareId = H264Encoder.list().first(where: { $0.codec == "avc1" && $0.hardware })?.id
        let wantedEncoder = (m["encoderId"] as? String) ?? hardwareId
        var enc: H264Encoder
        do {
            do { enc = try H264Encoder(width: w, height: h, bitrate: maxKbps * 1000, fps: fps, encoderID: wantedEncoder) }
            catch { enc = try H264Encoder(width: w, height: h, bitrate: maxKbps * 1000, fps: fps) }
        } catch {
            send(event: ["ev": "error", "message": "the encoder could not start: \(error)"])
            send(event: ["ev": "stopped", "reason": "failed"])
            return
        }
        let cap = ScreenCapture()
        lock.lock()
        encoder = enc
        capture = cap
        pacer = Pacer(window: window, maxKbps: maxKbps, minKbps: minKbps, fps: fps, minFps: minFps, nowMs: nowMs())
        gate = FrameGate(fps: fps)
        nextIndex = 0; tsByIndex = [:]; wantKey = false; lastPB = nil; configSent = false
        width = w; height = h; sent = 0; bytesSent = 0; keyframes = 0; busy = 0
        startNs = Clock.nowNs()
        running = true
        lock.unlock()
        enc.onFrame = { [weak self] f in self?.encoded(f) }
        enc.onDropped = { [weak self] index in
            guard let self = self else { return }
            self.lock.lock(); self.tsByIndex[index] = nil; self.lock.unlock()
        }
        // The system ends the capture by itself (a display unplugged, a sleep, an error): the stream stops with `ended` and
        // `stopped`, so no viewer waits on frames that will never come. A stream already replaced is left alone.
        cap.onFailure = { [weak self, weak cap] _ in
            guard let self = self, let cap = cap else { return }
            self.ctrl.async {
                self.lock.lock(); let same = self.capture === cap; self.lock.unlock()
                if same { self.stopStream(reason: "failed") }
            }
        }
        do {
            _ = try Blocking.run { try await cap.start(displayID: d.id, fps: fps, queueDepth: 4, size: (w, h)) { [weak self] pb, arrived in
                self?.captured(pb, arrivedNs: arrived)
            } }
        } catch {
            send(event: ["ev": "error", "message": "capture could not start: \(error.localizedDescription)"])
            stopStream(reason: "failed")
            return
        }
        send(event: ["ev": "started", "display": Int(d.id), "width": w, "height": h, "scale": d.scale, "fps": fps,
                     "maxKbps": maxKbps, "window": window, "encoder": enc.encoderID, "hardware": enc.hardware,
                     "minKbps": minKbps, "minFps": minFps ?? fps, "outputScale": Double(w) / Double(max(1, d.pixelWidth))])
        startStatsTimer()
    }

    private func stopStream(reason: String) {
        lock.lock()
        let was = running
        running = false
        let cap = capture, enc = encoder
        capture = nil; encoder = nil; pacer = nil; lastPB = nil
        lock.unlock()
        statsTimer?.cancel(); statsTimer = nil
        guard was else { return }
        if let cap = cap { _ = try? Blocking.run { await cap.stop() } }
        enc?.finish()
        emit(Wire.video(StreamFrame.ended(reason: reason == "failed" ? "failed" : "stopped")))
        send(event: ["ev": "stopped", "reason": reason])
    }

    private func captured(_ pb: CVPixelBuffer, arrivedNs: UInt64) {
        lock.lock()
        lastPB = pb
        lastPBNs = arrivedNs
        let take = gate.take(nowNs: arrivedNs)
        lock.unlock()
        // Over the stream's frame rate: not encoded at all, so nothing after it needs a keyframe.
        if take { submit(pb, arrivedNs: arrivedNs) }
    }

    private func submit(_ pb: CVPixelBuffer, arrivedNs: UInt64) {
        lock.lock()
        guard running, let enc = encoder else { lock.unlock(); return }
        let idx = nextIndex
        nextIndex += 1
        tsByIndex[Int64(idx)] = Int64((arrivedNs &- startNs) / 1000)
        let force = idx == 0 || wantKey
        wantKey = false
        lock.unlock()
        if !enc.encode(pb, index: Int64(idx), forceKey: force) {
            lock.lock()
            busy += 1
            tsByIndex[Int64(idx)] = nil
            if force { wantKey = true }
            lock.unlock()
        }
    }

    private func encoded(_ f: EncodedFrame) {
        lock.lock()
        guard running, let p = pacer else { lock.unlock(); return }
        let ts = tsByIndex.removeValue(forKey: f.index) ?? 0
        let act = p.onFrame(timestampUs: ts, key: f.keyframe, nowMs: nowMs())
        var out: [UInt8] = []
        if act.send {
            if f.keyframe && !configSent, let cs = f.codecString {
                out += Wire.video(StreamFrame.config(width: width, height: height, codecString: cs))
                configSent = true
            }
            out += Wire.video(StreamFrame.frame(timestampUs: ts, key: f.keyframe, annexB: f.bytes))
            sent += 1
            bytesSent += f.bytes.count
            if f.keyframe { keyframes += 1 }
        }
        lock.unlock()
        apply(act)
        if !out.isEmpty { emit(out) }
    }

    // MARK: stats, cursor

    private func startStatsTimer() {
        let t = DispatchSource.makeTimerSource(queue: ctrl)
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in self?.sendStats() }
        statsTimer = t
        t.resume()
    }

    private func sendStats() {
        lock.lock()
        guard let p = pacer, let c = capture else { lock.unlock(); return }
        let e: [String: Any] = ["ev": "stats", "kbps": p.kbps, "fps": p.fps, "maxKbps": p.maxKbps, "sent": sent, "bytes": bytesSent,
                                "keyframes": keyframes, "dropped": p.dropped, "lowered": p.lowered, "raised": p.raised,
                                "rttMs": p.rttMs, "outstanding": p.outstanding, "busy": busy,
                                "captured": c.delivered, "skippedEmpty": c.skippedEmpty, "dirty": c.lastDirty, "statuses": c.statusCounts]
        lock.unlock()
        send(event: e)
    }

    private func startCursorTimer() {
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now(), repeating: .milliseconds(33), leeway: .milliseconds(5))
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            let r = self.cursors.poll()
            if let s = r.newShape {
                self.send(event: ["ev": "cursorShape", "shapeId": s.id, "png": Data(s.png).base64EncodedString(),
                                  "hotspot": ["x": s.hotspotX, "y": s.hotspotY]])
            }
            if let m = r.move { self.send(event: ["ev": "cursor", "x": m.x, "y": m.y, "shapeId": m.shapeId]) }
        }
        cursorTimer = t
        t.resume()
    }

    private func shutdown() {
        stopStream(reason: "shutdown")
        exit(0)
    }
}
