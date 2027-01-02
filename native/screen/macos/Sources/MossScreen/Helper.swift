import AppKit
import CoreMedia
import CoreVideo
import ScreenCore

/// One helper process: it answers the engine's control messages, and while a stream runs it captures,
/// encodes, paces against the viewer's acks and writes the video onto stdout.
final class Helper: @unchecked Sendable {
    private let outLock = NSLock()
    private let reader = WireReader()
    private let ctrl = DispatchQueue(label: "moss-screen.ctrl", autoreleaseFrequency: .workItem)
    /// Encoder property changes and re-encodes run here, never inside the encoder's own output callback.
    private let work = DispatchQueue(label: "moss-screen.work", autoreleaseFrequency: .workItem)
    private let injector = InputInjector()
    private let cursors = CursorTracker()
    private let awake = Awake()
    private var cursorTimer: DispatchSourceTimer?
    private var statsTimer: DispatchSourceTimer?

    // The running stream. Everything below is guarded by `lock`.
    private let lock = NSLock()
    private var capture: ScreenCapture?
    private var encoder: VideoEncoder?
    private var pacer: Pacer?
    private var running = false
    private var startNs: UInt64 = 0
    private var nextIndex = 0
    private var tsByIndex: [Int64: Int64] = [:]
    private var wantKey = false
    /// A picture that was to be a keyframe and that the encoder left out: it is asked for again until one has come, at once and then ever less often.
    private var keyOwed = false, keyTries = 0, forced: Set<Int64> = [], keysLeftOut = 0
    /// What the encoder alone took since the last `stats`.
    private var coderNs: UInt64 = 0
    /// The better videos that failed here: none is tried again by this process. And the encoder's errors in a row.
    private var failed: Set<VideoCodec> = [], encodeErrors = 0
    /// Stills mode (a link too narrow for video): JPEG pictures at a low rate in place of H.264.
    private var stills = false
    private var stillsPlan: StillsPlan?
    private var stillsQuality = 0.6
    private var stillsTimer: DispatchSourceTimer?
    private var lastPB: CVPixelBuffer?
    private var lastPBNs: UInt64 = 0
    /// The last picture has not been encoded: as many are out as the link takes. It, or a newer one, goes when an ack makes room.
    private var waiting = false
    /// What the capture was started with, to start it again.
    private var captureFps = 60
    private var captureDisplay = CGMainDisplayID()
    private var configSent = false
    private var width = 0, height = 0
    private var sent = 0, bytesSent = 0, keyframes = 0, busy = 0
    /// Since the last `stats`: pictures encoded, and the milliseconds from the screen's change to the encoded picture, summed.
    private var encodedCount = 0, encodedMs = 0.0

    // MARK: wire

    func startReading() {
        // `responsible`: whether this process is its own TCC-responsible process, which is what makes the grants it holds its own
        // (the engine starts it through the spawn trampoline, which disclaims the engine's responsibility). The engine takes
        // a `ready` with this field to be a helper that answers `permissions` and `ask`.
        send(event: ["ev": "ready", "version": 1, "pid": Int(ProcessInfo.processInfo.processIdentifier), "responsible": Responsibility.isOwn(), "clipboard": true, "sound": true, "soundApps": true])
        followApps()
        startCursorTimer()
        Thread.detachNewThread { [self] in
            var buf = [UInt8](repeating: 0, count: 65536)
            var more = true
            while more {
                // This thread never returns, so its own autorelease pool is never drained: one pool per read.
                autoreleasepool {
                    let n = Darwin.read(0, &buf, buf.count)
                    if n <= 0 { more = false; return }
                    for m in reader.feed(Array(buf[0..<n])) where m.type == Wire.typeControl { handle(m.payload) }
                    if reader.failed {
                        send(event: ["ev": "error", "message": "the control wire is broken"])
                        more = false
                    }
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
            // A Mac whose only display sleeps may list none: it is woken for the list.
            if DisplayInfo.list().isEmpty { awake.ensureAwake() }
            send(event: ["ev": "displays", "displays": DisplayInfo.list().map { $0.json }])
        case "encoders":
            let list = VideoEncoder.list().filter { $0.codec == "avc1" }
            send(event: ["ev": "encoders", "encoders": list.map { ["id": $0.id, "name": $0.name, "codec": $0.codec, "hardware": $0.hardware] as [String: Any] },
                         "hardwareId": list.first(where: { $0.hardware })?.id ?? ""])
        case "permissions":
            // What is granted now; never a prompt.
            send(event: Permissions.event(Permissions.current()))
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
                pump()
            }
        case "clipboard":
            // Here and not on another queue: the paste keys are the next input.
            guard let d = (m["data"] as? String).flatMap({ Data(base64Encoded: $0) }), let c = Clipboard.content(type: m["type"] as? String, data: d), clipboard.write(c) else {
                send(event: ["ev": "error", "message": "nothing to put on the clipboard"])
                return
            }
        case "sound":
            let on = m["on"] as? Bool == true, kbps = max(16, min(192, Int(JSONWire.number(m["kbps"]) ?? 96)))
            ctrl.async { [self] in setSounds(on ? [SoundWish(n: 0, kbps: kbps, from: .all)] : []) }
        case "sounds":
            let list = SoundWish.list(m)
            ctrl.async { [self] in setSounds(list) }
        case "clipboardRead":
            // macOS may ask the person first, and the call waits for the answer.
            DispatchQueue.global(qos: .userInitiated).async { [self] in
                if let c = clipboard.readOnce(slow: { [self] in send(event: Clipboard.event(.none("asking"))) }) { send(event: Clipboard.event(c)) }
            }
        case "input":
            if let err = injector.handle(m) { send(event: ["ev": "error", "message": err]) }
        case "stats":
            ctrl.async { [self] in sendStats() }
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
    }

    private func applyMax(_ kbps: Int) {
        lock.lock(); let a = pacer?.setMax(kbps: kbps); lock.unlock()
        if let a = a { apply(a) }
    }

    /// A keyframe on request. A still screen sends no pictures, so the last one is encoded again. In stills mode every picture
    /// is whole, so the next picture goes out at the next tick whether or not the screen changed.
    private func requestKeyframe() {
        lock.lock()
        if stills {
            stillsPlan?.forceNext()
            lock.unlock()
            return
        }
        wantKey = true
        let pb = lastPB
        let stale = Clock.nowNs() &- lastPBNs > 100_000_000
        lock.unlock()
        if let pb = pb, stale { lock.lock(); waiting = false; lock.unlock(); submit(pb, arrivedNs: Clock.nowNs()) }
    }

    // MARK: stream

    private func start(_ m: [String: Any]) {
        stopStream(reason: "restarted")
        // Without Screen Recording the capture is not started at all: ScreenCaptureKit's first call would raise macOS's prompt by
        // itself. The stream ends the way a declined one does.
        guard Permissions.current().screenRecording else {
            send(event: ["ev": "stopped", "reason": "permission"])
            return
        }
        // The display wakes for the person watching and stays on while they do.
        displaySlept = !Awake.displayAwake()
        sinceWake = nil
        recaptured = 0
        awake.ensureAwake()
        awake.hold()
        let infos = DisplayInfo.list()
        let wantedID = UInt32(JSONWire.number(m["display"]) ?? Double(CGMainDisplayID()))
        guard let d = infos.first(where: { $0.id == wantedID }) else {
            awake.release()
            send(event: ["ev": "error", "message": "no display \(wantedID)"])
            return
        }
        let maxKbps = Int(JSONWire.number(m["maxKbps"]) ?? 6000)
        let isStills = (m["codec"] as? String) == "jpeg"
        // Stills run at 0.2 to 2 pictures a second (default 1); video at 1 to 120 frames (default 60).
        let rawFps = JSONWire.number(m["fps"])
        let fps = isStills ? max(1, Int(ceil(min(StillsPlan.maxFps, rawFps ?? StillsPlan.defaultFps)))) : max(1, min(120, Int(rawFps ?? 60)))
        let window = Int(JSONWire.number(m["window"]) ?? 2)
        // A narrow link asks for a smaller picture (`scale` 0.25 to 1, `maxWidth` in pixels).
        let (w, h) = OutputSize.fit(pixelWidth: d.pixelWidth, pixelHeight: d.pixelHeight, scale: JSONWire.number(m["scale"]), maxWidth: JSONWire.number(m["maxWidth"]).map { Int($0) })
        let startKbps = min(maxKbps, Pacer.startKbps)
        // What every viewer can decode, the best first, then what anyone can.
        lock.lock(); let codecs = (m["codecs"] as? [String] ?? []).compactMap(VideoCodec.init).filter { $0 != .h264 && !failed.contains($0) } + [.h264]; lock.unlock()
        var enc: VideoEncoder?
        let began = nowMs()
        if !isStills {
            let hardwareId = VideoEncoder.list().first(where: { $0.codec == "avc1" && $0.hardware })?.id
            let wantedEncoder = (m["encoderId"] as? String) ?? hardwareId
            do {
                for codec in codecs {
                    do {
                        if codec == .hevc { enc = try VideoEncoder(codec: codec, width: w, height: h, bitrate: startKbps * 1000, fps: fps) } else {
                            do { enc = try VideoEncoder(codec: codec, width: w, height: h, bitrate: startKbps * 1000, fps: fps, encoderID: wantedEncoder) }
                            catch { enc = try VideoEncoder(codec: codec, width: w, height: h, bitrate: startKbps * 1000, fps: fps) }
                        }
                        break
                    } catch {
                        if codec == .h264 { throw error }
                        lock.lock(); failed.insert(codec); lock.unlock()
                    }
                }
            } catch {
                awake.release()
                send(event: ["ev": "error", "message": "the encoder could not start: \(error)"])
                send(event: ["ev": "stopped", "reason": "failed"])
                return
            }
        }
        let encoderMs = nowMs() - began
        let cap = ScreenCapture()
        lock.lock()
        encoder = enc
        capture = cap
        pacer = Pacer(window: window, maxKbps: maxKbps, startKbps: Pacer.startKbps, nowMs: nowMs())
        stills = isStills
        stillsPlan = isStills ? StillsPlan(fps: rawFps, nowMs: nowMs()) : nil
        stillsQuality = max(0.05, min(1.0, JSONWire.number(m["quality"]) ?? 0.6))
        nextIndex = 0; tsByIndex = [:]; wantKey = false; lastPB = nil; waiting = false; configSent = false
        keyOwed = false; keyTries = 0; forced = []; encodeErrors = 0; keysLeftOut = 0; coderNs = 0
        width = w; height = h; sent = 0; bytesSent = 0; keyframes = 0; busy = 0
        startNs = Clock.nowNs()
        refiner = Refiner(pixels: w * h)
        running = true
        lock.unlock()
        enc?.onFrame = { [weak self] f in self?.encoded(f) }
        enc?.onDropped = { [weak self, weak enc] index, error in if let enc { self?.leftOut(index, error, by: enc) } }
        captureFps = isStills ? 2 : fps
        captureDisplay = d.id
        followFailure(of: cap)
        let asked = nowMs()
        do {
            try begin(cap)
        } catch {
            let permission = Permissions.isPermissionError(error)
            if !permission { send(event: ["ev": "error", "message": "capture could not start: \(error.localizedDescription)"]) }
            stopStream(reason: permission ? "permission" : "failed")
            return
        }
        if displaySlept { nudge() }
        send(event: ["ev": "started", "display": Int(d.id), "width": w, "height": h, "scale": d.scale, "fps": isStills ? (rawFps ?? StillsPlan.defaultFps) : Double(fps),
                     "maxKbps": maxKbps, "window": window, "encoder": enc?.encoderID ?? "jpeg", "hardware": enc?.hardware ?? false,
                     "encoderMs": Int(encoderMs), "captureMs": Int(nowMs() - asked),
                     "codec": isStills ? "jpeg" : (enc?.codec ?? .h264).rawValue, "outputScale": Double(w) / Double(max(1, d.pixelWidth))])
        if isStills { startStillsTimer() } else { startRefineTimer() }
        startStatsTimer()
    }

    private func begin(_ cap: ScreenCapture) throws {
        let (display, fps, size, few) = (captureDisplay, captureFps, (width, height), stills)
        do { _ = try Blocking.run(seconds: 8) { try await cap.start(displayID: display, fps: fps, queueDepth: few ? 3 : 4, size: size) { [weak self] pb, arrived in
            self?.captured(pb, arrivedNs: arrived)
        } } } catch {
            if error is Blocking.TookTooLong { cap.leave() }
            throw error
        }
    }

    /// macOS was seen, once, not to come back from a call about a capture whose screen was just locked: it isn't waited for without end.
    private func end(_ cap: ScreenCapture) {
        do { try Blocking.run(seconds: 3) { await cap.stop() } } catch { cap.leave() }
    }

    private var sounds: [SoundCapture] = []

    /// What this Mac plays goes with the pictures while a viewer wants it: `list` is every sound wanted now, each of its own source. They last as long as the
    /// stream; a sound macOS doesn't give is said, and the pictures go on.
    private func setSounds(_ list: [SoundWish]) {
        lock.lock(); let on = running, began = startNs; lock.unlock()
        let list = on ? list : []
        for s in sounds where !list.contains(s.wish) { s.stop() }
        sounds.removeAll { !list.contains($0.wish) }
        for wish in list where !sounds.contains(where: { $0.wish == wish }) {
            guard let s = SoundCapture(wish, displayID: captureDisplay, handler: { [weak self] packet, at in
                guard let self = self else { return }
                self.lock.lock(); let same = self.running && self.startNs == began; self.lock.unlock()
                if same { self.emit(Wire.video(StreamFrame.sound(timestampUs: Int64(bitPattern: at &- began) / 1000, n: wish.n, opus: packet))) }
            }) else { send(event: ["ev": "error", "message": "the sound's encoder could not start"]); continue }
            s.onEnd = { [weak self, weak s] in self?.ctrl.async { self?.sounds.removeAll { $0 === s } } }
            s.onProblem = { [weak self] error in self?.send(event: ["ev": "error", "message": "the sound could not start: \(error.localizedDescription)"]) }
            sounds.append(s)
            s.look()
        }
    }

    /// Another app comes to the front, one opens or ends, or one starts a helper that plays: a sound that follows it does so at once. (Once a second it is looked at anyway.)
    private func followApps() {
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
                self?.ctrl.async { self?.sounds.forEach { $0.look() } }
            }
        }
        SoundingNow.onChange(ctrl) { [weak self] in self?.sounds.forEach { $0.look() } }
    }

    /// Who plays something now, and which of the apps asked for aren't open, for the viewers' menus.
    private func soundsNow() -> [String: Any] {
        let here = AppsHere.now()
        let gone = sounds.compactMap { s -> Int? in if case .app(let id) = s.wish.from, here.programs(of: id).isEmpty { return Int(s.wish.n) }; return nil }
        return ["soundApps": here.apps(of: SoundingNow.pids()).map { ["app": $0.id, "name": $0.name] }, "soundGone": gone]
    }

    /// The system ends the capture by itself (a display unplugged, a sleep, an error): it is started again for a while, in the same stream, so a
    /// display that slept or a screen that was being locked goes on for its viewers. When that fails the stream stops with `ended` and
    /// `stopped`, so no viewer waits on frames that will never come. A stream already replaced is left alone.
    /// A declined or still pending permission (macOS asks again about once a month) is its own reason, `permission`, and is not tried again.
    private func followFailure(of cap: ScreenCapture) {
        cap.onFailure = { [weak self, weak cap] error in
            guard let self = self, let cap = cap else { return }
            self.ctrl.async { self.again(after: error, of: cap, tries: 0) }
        }
    }

    private static let captureTries = 10

    /// A display that woke without anyone at it may stay undrawn: macOS then hands a capture nothing at all, not even that nothing changed, and a new
    /// capture gets as little, until the pointer moves (measured: 12 s and three new captures without a picture, then pictures with the first move; a move
    /// to the same place doesn't count). So the pointer is moved by one point and back, at the start and each second until pictures come. The capture is
    /// begun anew a few times as well, should it be the capture that hangs.
    private var displaySlept = false
    /// Seconds since the display woke, while its pictures are waited for.
    private var sinceWake: Int?
    /// How often the capture was begun anew in this stream.
    private var recaptured = 0
    private static let recaptureAt: Set<Int> = [2, 5, 10, 18]
    private static let wakeWait = 30
    private var deliveredBefore = 0

    private func afterWake() {
        guard Awake.displayAwake() else { displaySlept = true; return }
        lock.lock(); let cap = running ? capture : nil; lock.unlock()
        guard let cap = cap else { return }
        if displaySlept { displaySlept = false; sinceWake = 0; deliveredBefore = cap.delivered; nudge(); return }
        guard let waited = sinceWake.map({ $0 + 1 }) else { return }
        guard waited <= Helper.wakeWait, cap.delivered - deliveredBefore < 3 else { sinceWake = nil; return }
        sinceWake = waited
        awake.wake()
        nudge()
        guard Helper.recaptureAt.contains(waited) else { return }
        deliveredBefore = 0
        recaptured += 1
        cap.onFailure = nil
        end(cap)
        let next = ScreenCapture()
        followFailure(of: next)
        lock.lock(); capture = next; wantKey = true; lock.unlock()
        do { try begin(next) } catch { again(after: error, of: next, tries: 0) }
    }

    /// The pointer moved by one point and back, as someone at a dark screen does.
    private func nudge() {
        guard Permissions.current().accessibility, let at = CGEvent(source: nil)?.location else { return }
        for x in [at.x >= 1 ? at.x - 1 : at.x + 1, at.x] {
            CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: at.y), mouseButton: .left)?.post(tap: .cghidEventTap)
            usleep(20_000)
        }
    }

    private func again(after error: Error, of cap: ScreenCapture, tries: Int) {
        lock.lock(); let same = running && capture === cap; lock.unlock()
        guard same else { return }
        if Permissions.isPermissionError(error) { stopStream(reason: "permission"); return }
        guard tries < Helper.captureTries else {
            send(event: ["ev": "error", "message": "the capture ended: \(error.localizedDescription)"])
            stopStream(reason: "failed")
            return
        }
        awake.ensureAwake(seconds: 1)
        let next = ScreenCapture()
        followFailure(of: next)
        lock.lock(); capture = next; wantKey = true; lock.unlock()
        do { try begin(next) } catch {
            // Off this queue meanwhile, so a stop is taken between two tries.
            ctrl.asyncAfter(deadline: .now() + 1) { [self] in again(after: error, of: next, tries: tries + 1) }
        }
    }

    private func stopStream(reason: String) {
        lock.lock()
        let was = running
        running = false
        let cap = capture, enc = encoder
        capture = nil; encoder = nil; pacer = nil; lastPB = nil; stills = false; stillsPlan = nil
        lock.unlock()
        sounds.forEach { $0.stop() }; sounds = []
        statsTimer?.cancel(); statsTimer = nil
        stillsTimer?.cancel(); stillsTimer = nil
        refineTimer?.cancel(); refineTimer = nil
        if reason != "restarted" { awake.release() }
        guard was else { return }
        if let cap = cap { end(cap) }
        enc?.finish()
        // A stream the system ended for want of permission says so first, with no `ended` frame after it: the engine ends its
        // viewers with the words for it, and a frame of ours behind that would find them gone.
        if reason == "permission" {
            send(event: ["ev": "stopped", "reason": reason])
            return
        }
        // A stream replaced by a new `start` is not ended: its viewers go on, from the new stream's config.
        if reason != "restarted" { emit(Wire.video(StreamFrame.ended(reason: reason == "failed" ? "failed" : "stopped"))) }
        send(event: ["ev": "stopped", "reason": reason])
    }

    private func captured(_ pb: CVPixelBuffer, arrivedNs: UInt64) {
        lock.lock()
        lastPB = pb
        lastPBNs = arrivedNs
        if stills { stillsPlan?.markChanged(); lock.unlock(); return }
        waiting = true
        let back = refiner.onPicture(nowMs: nowMs()) ? pacer?.kbps : nil
        lock.unlock()
        if let k = back { apply(PacerAction(send: false, requestKeyframe: false, newKbps: k)) }
        pump()
    }

    // MARK: a screen that stands still

    private var refiner = Refiner(pixels: 0)
    private var refineTimer: DispatchSourceTimer?

    private func startRefineTimer() {
        let t = DispatchSource.makeTimerSource(queue: work)
        t.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(50), leeway: .milliseconds(10))
        t.setEventHandler { [weak self] in self?.refine() }
        refineTimer = t
        t.resume()
    }

    private func refine() {
        lock.lock()
        guard running, !stills, !waiting, let pb = lastPB, let p = pacer, let enc = encoder else { lock.unlock(); return }
        let was = refiner.on
        let due = refiner.due(idle: tsByIndex.isEmpty && p.outstanding == 0, kbps: p.kbps, nowMs: nowMs())
        let over = !due && refiner.finished()
        let own = p.kbps
        lock.unlock()
        if due, !was, own < Refiner.kbps { enc.setBitrate(kbps: Refiner.kbps) }
        if over { enc.setBitrate(kbps: own) }
        if due { submit(pb, arrivedNs: Clock.nowNs()) }
    }

    /// Encodes the newest picture when one waits and the link takes another; asked when a picture comes, when one leaves the encoder, at each
    /// ack, and once a second (acks that stopped).
    private func pump() {
        lock.lock()
        guard running, !stills, waiting, let pb = lastPB, let act = pacer?.gate(inEncoder: tsByIndex.count, nowMs: nowMs()) else { lock.unlock(); return }
        if act.requestKeyframe { wantKey = true }
        if act.send { waiting = false }
        let arrived = lastPBNs
        lock.unlock()
        if let k = act.newKbps { apply(PacerAction(send: false, requestKeyframe: false, newKbps: k)) }
        if act.send { submit(pb, arrivedNs: arrived) }
    }

    private func submit(_ pb: CVPixelBuffer, arrivedNs: UInt64) {
        lock.lock()
        guard running, let enc = encoder else { lock.unlock(); return }
        let idx = nextIndex
        nextIndex += 1
        tsByIndex[Int64(idx)] = Int64((arrivedNs &- startNs) / 1000)
        let force = idx == 0 || wantKey
        wantKey = false
        if force { forced.insert(Int64(idx)) }
        lock.unlock()
        if !enc.encode(pb, index: Int64(idx), timestampUs: Int64((arrivedNs &- startNs) / 1000), forceKey: force) {
            lock.lock()
            busy += 1
            tsByIndex[Int64(idx)] = nil
            forced.remove(Int64(idx))
            if force { wantKey = true }
            lock.unlock()
        }
    }

    /// The encoder gave nothing for a picture: for want of bits (`error` 0), or because it failed.
    private func leftOut(_ index: Int64, _ error: OSStatus, by enc: VideoEncoder) {
        lock.lock()
        guard running, encoder === enc else { lock.unlock(); return }
        tsByIndex[index] = nil
        refiner.onLeftOut()
        encodeErrors = error == noErr ? 0 : encodeErrors + 1
        if encodeErrors == 3, enc.codec != .h264 {
            // Not this one again: the engine begins anew, and the next one is taken.
            failed.insert(enc.codec)
            lock.unlock()
            send(event: ["ev": "codecFailed", "codec": enc.codec.rawValue, "status": Int(error)])
            return
        }
        if forced.remove(index) != nil {
            // The bits for a keyframe gather with the time: the first try is the next picture's, and in between the pictures go on as they are.
            keyOwed = true
            keysLeftOut += 1
            let after = min(0.1, pow(2, Double(min(keyTries, 8))) / Double(max(1, captureFps)))
            keyTries += 1
            let stream = startNs
            work.asyncAfter(deadline: .now() + after) { [self] in
                lock.lock()
                let pb = running && startNs == stream && keyOwed ? lastPB : nil
                if pb != nil { wantKey = true; waiting = false }
                lock.unlock()
                if let pb = pb { submit(pb, arrivedNs: Clock.nowNs()) }
            }
        }
        lock.unlock()
        // It is out of the encoder: a picture that waited for that goes.
        work.async { [self] in pump() }
    }

    private func encoded(_ f: EncodedFrame) {
        lock.lock()
        guard running, let p = pacer, let enc = encoder else { lock.unlock(); return }
        let ts = tsByIndex.removeValue(forKey: f.index) ?? 0
        forced.remove(f.index)
        encodeErrors = 0
        if f.keyframe { keyOwed = false; keyTries = 0 }
        encodedCount += 1
        coderNs += f.doneNs &- f.submittedNs
        encodedMs += Double(Int64((Clock.nowNs() &- startNs) / 1000) - ts) / 1000
        p.onBytes(f.bytes.count, nowMs: nowMs())
        let act = p.onFrame(timestampUs: ts, key: f.keyframe, nowMs: nowMs())
        var out: [UInt8] = []
        if act.send {
            if f.keyframe && !configSent, let cs = f.codecString {
                out += Wire.video(StreamFrame.config(width: width, height: height, codecString: cs, codec: enc.codec.stream))
                configSent = true
            }
            out += Wire.video(StreamFrame.frame(timestampUs: ts, key: f.keyframe, annexB: f.bytes))
            sent += 1
            bytesSent += f.bytes.count
            refiner.onSent(bytes: f.bytes.count, kbps: p.kbps, nowMs: nowMs())
            if f.keyframe { keyframes += 1 }
        }
        lock.unlock()
        apply(act)
        if !out.isEmpty { emit(out) }
        pump()
    }

    // MARK: stills

    /// A tick at the pictures' interval (a tenth of it at least, so a change is not held for long): the last picture goes when
    /// the plan says so and the viewer's window has room.
    private func startStillsTimer() {
        let t = DispatchSource.makeTimerSource(queue: work)
        t.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100), leeway: .milliseconds(20))
        t.setEventHandler { [weak self] in self?.stillsTick() }
        stillsTimer = t
        t.resume()
    }

    private func stillsTick() {
        let now = nowMs()
        lock.lock()
        guard running, stills, let pb = lastPB, let plan = stillsPlan, plan.due(nowMs: now) else { lock.unlock(); return }
        // A window that is full holds the picture back; the plan stays due and asks again at the next tick.
        if let p = pacer, !p.hasRoom { lock.unlock(); return }
        let quality = stillsQuality
        let ts = Int64((Clock.nowNs() &- startNs) / 1000)
        stillsPlan?.consumeChange()
        lock.unlock()
        guard let jpeg = StillEncoder.jpeg(pb, quality: quality) else {
            lock.lock(); busy += 1; stillsPlan?.markChanged(); lock.unlock()
            return
        }
        lock.lock()
        guard running, stills, let p = pacer else { lock.unlock(); return }
        let act = p.onFrame(timestampUs: ts, key: true, nowMs: nowMs())
        var out: [UInt8] = []
        if act.send {
            if !configSent {
                out += Wire.video(StreamFrame.config(width: width, height: height, codecString: "jpeg", codec: "jpeg"))
                configSent = true
            }
            out += Wire.video(StreamFrame.frame(timestampUs: ts, key: true, annexB: jpeg))
            sent += 1
            bytesSent += jpeg.count
            keyframes += 1
            stillsPlan?.sent(nowMs: nowMs())
        } else {
            stillsPlan?.markChanged()
        }
        lock.unlock()
        if !out.isEmpty { emit(out) }
    }

    // MARK: stats, cursor

    private func startStatsTimer() {
        let t = DispatchSource.makeTimerSource(queue: ctrl)
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in self?.sounds.forEach { $0.look() }; self?.sendStats(); self?.afterWake() }
        statsTimer = t
        t.resume()
    }

    private func sendStats() {
        pump()
        let heard = soundsNow()
        lock.lock()
        guard let p = pacer, let c = capture else { lock.unlock(); return }
        var e: [String: Any] = ["ev": "stats", "kbps": p.kbps, "maxKbps": p.maxKbps, "sent": sent, "bytes": bytesSent,
                                "keyframes": keyframes, "dropped": p.dropped, "lowered": p.lowered, "raised": p.raised,
                                "rttMs": p.rttMs, "outstanding": p.outstanding, "busy": busy,
                                "captured": c.delivered, "skippedEmpty": c.skippedEmpty, "dirty": c.lastDirty, "statuses": c.statusCounts, "recaptured": recaptured, "refilters": c.refilters]
        // What a viewer sees may be the lock screen, or nothing of this session while another user's is on the screen.
        let session = LoginSession.current()
        if session.locked { e["locked"] = true }
        if !session.onScreen { e["away"] = true }
        if encodedCount > 0 { e["encodeMs"] = (encodedMs / Double(encodedCount) * 10).rounded() / 10 }
        if encodedCount > 0 { e["coderMs"] = (Double(coderNs) / 1e5 / Double(encodedCount)).rounded() / 10 }
        if keysLeftOut > 0 { e["keysLeftOut"] = keysLeftOut }
        encodedCount = 0; encodedMs = 0; coderNs = 0
        lock.unlock()
        send(event: e.merging(heard) { $1 })
    }

    private let clipboard = Clipboard()
    private var ticks = 0

    /// Whether a stream runs. Without one the clipboard's changes are nobody's here.
    private func watched() -> Bool {
        lock.lock(); let on = running; lock.unlock()
        if !on { clipboard.look() }
        return on
    }

    private func startCursorTimer() {
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now(), repeating: .milliseconds(33), leeway: .milliseconds(5))
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            // The tick runs all session on the main queue (a queue's work on the run loop may share one pool): its CGEvent and NSCursor objects are freed per tick.
            autoreleasepool {
                let r = self.cursors.poll()
                if let s = r.newShape {
                    self.send(event: ["ev": "cursorShape", "shapeId": s.id, "png": Data(s.picture.png).base64EncodedString(),
                                      "hotspot": ["x": s.picture.hotspotX, "y": s.picture.hotspotY],
                                      "sharp": ["png": Data(s.picture.sharp).base64EncodedString(), "scale": CursorPicture.sharpScale] as [String: Any]])
                }
                self.ticks += 1
                if self.ticks % 5 == 0, self.watched(), self.clipboard.changed() { self.send(event: ["ev": "clipboardChanged"]) }
                if let m = r.move { self.send(event: ["ev": "cursor", "x": m.x, "y": m.y, "shapeId": m.shapeId]) }
            }
        }
        cursorTimer = t
        t.resume()
    }

    /// SIGTERM or SIGINT: the same as `shutdown` (what a viewer held down is let go first).
    func terminate() { shutdown() }

    /// The exit scheduled at the start of every way the helper ends (a test sets it to see that it was; left alone, it exits the process).
    var backstop: () -> Void = { _exit(0) }

    private func shutdown() {
        // Bounded first: the engine may be gone (stdin closed) or the capture may never finish stopping, and no kill is coming.
        ExitBackstop.schedule(run: backstop)
        // The engine is gone or going (stdin closed, or `shutdown`): whatever it held down for a viewer is let go first.
        injector.releaseAll()
        stopStream(reason: "shutdown")
        exit(0)
    }
}
