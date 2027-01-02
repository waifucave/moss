import AppKit
import CoreVideo
import ScreenCore

/// Everything one pipeline run collects. Callbacks arrive on capture, encoder and decoder threads.
final class RunState: @unchecked Sendable {
    let lock = NSLock()
    var capNs = [UInt64](repeating: 0, count: 200_000)
    var encNs = [UInt64](repeating: 0, count: 200_000)
    var nextIndex = 0
    var g2g: [Double] = [], capMs: [Double] = [], encMs: [Double] = [], decMs: [Double] = []
    var frameBytes: [Int] = []
    var decodedTimes: [UInt64] = []
    var keyframes = 0, busyDrops = 0, unreadable = 0
    var wantKey = false, keyAsked = false
    var lastFlag: Bool? = nil
    var flipNs: UInt64 = 0
    var samples = 0
}

final class ResultBox<T>: @unchecked Sendable { var r: Result<T, Error>? }

enum Harness {
    static let runner = ProcessInfo.processInfo.environment["SCREEN_RUNNER"] ?? "macos"
    static func row(_ k: String, _ v: String) { print("[screen] \(runner) \(k)=\(v)"); fflush(stdout) }
    static let warmup = 30

    static func blocking<T>(_ f: @escaping @Sendable () async throws -> T) throws -> T {
        let box = ResultBox<T>()
        let sem = DispatchSemaphore(value: 0)
        Task.detached { do { box.r = .success(try await f()) } catch { box.r = .failure(error) }; sem.signal() }
        sem.wait()
        return try box.r!.get()
    }

    static func onMain<T>(_ f: () -> T) -> T { DispatchQueue.main.sync(execute: f) }

    static func run(mode: String) {
        let card: Card = onMain {
            let c = Card()
            c.startTimer()
            return c
        }
        usleep(500_000)
        let cur = onMain { CursorProbe.current() }
        row("cursor", "\(Int(cur.x)),\(Int(cur.y)) shape=\(cur.shape)")
        row("card_origin", onMain { "\(Int(card.origin.x)),\(Int(card.origin.y)) scale=\(card.scale)" })
        if mode == "all" || mode == "inproc" {
            for kbps in [2000, 6000, 12000] {
                do { try session(kbps: kbps, frames: 630, clicks: kbps == 6000 ? 50 : 0, card: card) }
                catch { row("session_\(kbps)kbps", "can't run: \(error)") }
            }
        }
        // `standin-silent <helper>` and `standin-stuck <helper>`: the child run's bounds against a stand-in that never answers.
        if mode == "standin-silent" || mode == "standin-stuck" {
            guard let path = CommandLine.arguments.dropFirst(2).first else { row("standin", "can't run: no helper given"); exit(2) }
            ChildHarness.standIn(card: card, helper: path, silent: mode == "standin-silent")
        }
        if mode == "all" || mode == "child" { ChildHarness.run(card: card) }
        // `codecs`: H.264 Baseline, High and HEVC through the helper, each against the same rows (CodecRun.swift).
        if mode == "codecs" { CodecRun.run(card: card) }
        // `app <launcher> <argument>…`: the helper of MOSS Screen.app, started the way the engine starts it (AppHarness).
        if mode == "app" { AppHarness.run(card: card, launch: Array(CommandLine.arguments.dropFirst(2))) }
        // `long`: the 30-minute stream and its measurements (LongRun.swift; the screen-long workflow).
        if mode == "long" { LongRun.run(card: card) }
        // `guide`: the permission window in every state, printed into the log for a reader (GuidePictures.swift).
        if mode == "guide" { onMain { card.window.orderOut(nil) }; GuidePictures.layOut(); onMain { MainActor.assumeIsolated { GuidePictures.run() } }; GuidePictures.live() }
        // `away`: the display asleep and the screen locked, watched through the helper (AwayRun.swift).
        if mode == "away" { AwayRun.run(card: card) }
        // `unlock`: MOSS Screen's unlocking on the signed-in user's lock screen, up to the last key (UnlockRun.swift).
        if mode == "unlock" { UnlockRun.run(card: card) }
        // `locked`: what macOS lets a program do with an app while the screen is locked (LockedRun.swift).
        if mode == "locked" { LockedRun.run(card: card) }
        // `leftout [<helper>]`: a window of MOSS's that stays out of pictures, and how many it is in all the same (LeftOutRun.swift).
        if mode == "leftout" { LeftOutRun.run(card: card, helper: CommandLine.arguments.dropFirst(2).first) }
        // `sound`: everything this Mac plays, the app in front, or one app (SoundRun.swift).
        if mode == "sound" { SoundRun.run(card: card) }
        // `idle`: the helper started as a child and left with no stream (LongRun.runIdle; the screen-long workflow).
        if mode == "idle" { LongRun.runIdle(card: card) }
        // `card`: the card alone, stamped with the wall clock, for a viewer in another program (scripts/acceptance/screen-joined.ts); its
        // clicks, keys and wheels are printed as they change. It ends with its stdin.
        if mode == "card" { cardAlone(card) }
        row("done", "true")
    }

    static func cardAlone(_ card: Card) {
        onMain { card.stampClock = true }
        row("card_screen", onMain { let s = (NSScreen.main ?? NSScreen.screens[0]).frame; return "\(Int(s.width))x\(Int(s.height))" })
        row("card_up", "true")
        Thread.detachNewThread {
            while let line = readLine() {
                if line == "heavy" { onMain { card.heavy = true } }
                if line == "light" { onMain { card.heavy = false } }
                if line == "still" { onMain { card.running = false } }
                if line == "moving" { onMain { card.running = true } }
            }
            exit(0)
        }
        var last = ""
        while true {
            let now = onMain { "clicks:\(card.view.clicks) keys:\(card.view.keys) wheels:\(card.view.wheels) click_at:\(card.view.lastMouseDownMs)" }
            if now != last { row("card", now); last = now }
            for one in onMain({ () -> [String] in defer { card.view.came = [] }; return card.view.came }) { row("came", one) }
            usleep(50_000)
        }
    }

    static func session(kbps: Int, frames: Int, clicks: Int, card: Card) throws {
        let tag = "\(kbps)kbps"
        let st = RunState()
        let w = Int(CGDisplayPixelsWide(CGMainDisplayID())) & ~1
        let h = Int(CGDisplayPixelsHigh(CGMainDisplayID())) & ~1
        let (scale, origin) = onMain { (card.scale, card.origin) }
        let enc = try VideoEncoder(width: w, height: h, bitrate: kbps * 1000, fps: 60)
        if kbps == 2000 {
            row("encoder_hardware", enc.hardware)
            for (k, v) in enc.propertyStatus.sorted(by: { $0.key < $1.key }) { row("encoder_prop_\(k)", "\(v)") }
        }
        let dec = VideoDecoder { pb, idx, decNs in
            CVPixelBufferLockBaseAddress(pb, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
            guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
            let r = TestCard.read(base: base, stride: CVPixelBufferGetBytesPerRow(pb), bufferWidth: CVPixelBufferGetWidth(pb),
                                  bufferHeight: CVPixelBufferGetHeight(pb), scale: scale,
                                  originX: Double(origin.x), originY: Double(origin.y))
            let now = card.currentCounter
            st.lock.lock(); defer { st.lock.unlock() }
            if let f = r.flag, f != st.lastFlag { st.lastFlag = f; st.flipNs = decNs }
            guard let c = r.counter, c <= now, now - c < 5000 else { st.unreadable += 1; return }
            let drawn = card.drawnNs(c)
            let i = Int(idx)
            guard drawn > 0, decNs > drawn, i >= 0, i < st.capNs.count, st.capNs[i] > 0, st.encNs[i] > 0 else { st.unreadable += 1; return }
            st.samples += 1
            if st.samples > warmup {
                st.g2g.append(Double(decNs - drawn) / 1e6)
                st.capMs.append(Double(Int64(st.capNs[i]) - Int64(drawn)) / 1e6)
                st.encMs.append(Double(st.encNs[i] - st.capNs[i]) / 1e6)
                st.decMs.append(Double(decNs - st.encNs[i]) / 1e6)
                st.decodedTimes.append(decNs)
            }
            if st.samples == 200 { st.wantKey = true }
        }
        enc.onFrame = { f in
            st.lock.lock()
            let i = Int(f.index)
            if i >= 0 && i < st.encNs.count { st.encNs[i] = f.doneNs }
            if f.keyframe { st.keyframes += 1 }
            st.frameBytes.append(f.bytes.count)
            st.lock.unlock()
            dec.feed(f.bytes, index: f.index)
        }
        let cap = ScreenCapture()
        let size = try blocking { try await cap.start(fps: 60, queueDepth: 4) { pb, arrived in
            st.lock.lock()
            let idx = st.nextIndex
            st.nextIndex += 1
            if idx < st.capNs.count { st.capNs[idx] = arrived }
            let force = idx == 0 || st.wantKey
            if st.wantKey { st.wantKey = false; st.keyAsked = true }
            st.lock.unlock()
            if idx >= st.capNs.count { return }
            if !enc.encode(pb, index: Int64(idx), forceKey: force) {
                st.lock.lock(); st.busyDrops += 1; if force { st.wantKey = true }; st.lock.unlock()
            }
        } }
        if kbps == 2000 { row("capture_size", "\(size.width)x\(size.height) pixel_format=420v cursor_in_frame=false") }

        let start = Date()
        while Date().timeIntervalSince(start) < 70 {
            st.lock.lock(); let n = st.g2g.count; st.lock.unlock()
            if n >= frames { break }
            usleep(50_000)
        }

        if clicks > 0 { clickTest(clicks: clicks, card: card, st: st, origin: origin) }

        try blocking { await cap.stop() }
        enc.finish()
        dec.finish()

        st.lock.lock()
        let g = st.g2g, cm = st.capMs, em = st.encMs, dm = st.decMs, times = st.decodedTimes
        let bytes = st.frameBytes, keys = st.keyframes, busy = st.busyDrops, unread = st.unreadable, asked = st.keyAsked
        st.lock.unlock()
        row("g2g_\(tag)_frames", "\(g.count)")
        if g.isEmpty { row("g2g_\(tag)", "can't run: no frame with a readable time code"); return }
        row("g2g_\(tag)_p50_ms", Stats.fmt(Stats.percentile(g, 0.50)))
        row("g2g_\(tag)_p95_ms", Stats.fmt(Stats.percentile(g, 0.95)))
        row("g2g_\(tag)_p99_ms", Stats.fmt(Stats.percentile(g, 0.99)))
        if times.count > 1 {
            let secs = Double(times.last! - times.first!) / 1e9
            row("fps_\(tag)", Stats.fmt(Double(times.count - 1) / max(secs, 0.001)))
        }
        row("stage_\(tag)_capture_p50_ms", Stats.fmt(Stats.percentile(cm, 0.5)))
        row("stage_\(tag)_encode_p50_ms", Stats.fmt(Stats.percentile(em, 0.5)))
        row("stage_\(tag)_encode_p95_ms", Stats.fmt(Stats.percentile(em, 0.95)))
        row("stage_\(tag)_decode_p50_ms", Stats.fmt(Stats.percentile(dm, 0.5)))
        row("stage_\(tag)_decode_p95_ms", Stats.fmt(Stats.percentile(dm, 0.95)))
        let total = bytes.reduce(0, +)
        row("bytes_\(tag)_per_frame_avg", "\(bytes.isEmpty ? 0 : total / bytes.count)")
        row("keyframes_\(tag)", "\(keys)")
        row("keyframe_on_request_\(tag)", "\(asked && keys >= 2)")
        row("busy_drops_\(tag)", "\(busy)")
        row("unreadable_\(tag)", "\(unread)")
        row("capture_delivered_\(tag)", "\(cap.delivered)")
        row("capture_skipped_empty_\(tag)", "\(cap.skippedEmpty)")
        row("decoder_errors_\(tag)", "\(dec.errors)")
    }

    static func clickTest(clicks: Int, card: Card, st: RunState, origin: CGPoint) {
        let centre = TestCard.blockCenter
        let pt = CGPoint(x: origin.x + CGFloat(centre.x), y: origin.y + CGFloat(centre.y))
        let move = Input.moveMouse(to: pt)
        row("input_move", "\(move)")
        var seen: [Double] = [], received: [Double] = []
        for _ in 0..<clicks {
            let before = onMain { card.view.flag }
            st.lock.lock(); st.flipNs = 0; st.lock.unlock()
            let t0 = Clock.nowNs()
            _ = Input.click(at: pt)
            let deadline = Date().addingTimeInterval(2)
            while Date() < deadline {
                st.lock.lock(); let f = st.lastFlag; let ns = st.flipNs; st.lock.unlock()
                if f == !before && ns >= t0 { seen.append(Double(ns - t0) / 1e6); break }
                usleep(1000)
            }
            let md = onMain { card.view.lastMouseDownNs }
            if md >= t0 { received.append(Double(md - t0) / 1e6) }
            usleep(150_000)
        }
        row("input_click_seen", "\(seen.count)/\(clicks)")
        if !seen.isEmpty {
            row("input_click_p50_ms", Stats.fmt(Stats.percentile(seen, 0.5)))
            row("input_click_p95_ms", Stats.fmt(Stats.percentile(seen, 0.95)))
        }
        if !received.isEmpty { row("input_click_received_p50_ms", Stats.fmt(Stats.percentile(received, 0.5))) }
        let keysBefore = onMain { card.view.keys }
        let injected = Input.key(0)
        usleep(400_000)
        let keysAfter = onMain { card.view.keys }
        row("input_key_injected", "\(injected)")
        row("input_key_received", "\(keysAfter > keysBefore)")
    }
}
