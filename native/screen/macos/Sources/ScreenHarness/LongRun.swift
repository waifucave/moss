import AppKit
import Darwin
import ScreenCore

/// `screen-harness long` (the screen-long workflow): one stream of the harness's own test card (redrawn 60 times a second, the
/// card the child rows use) through `moss-screen` started as a child, for `SCREEN_LONG_MINUTES` minutes (30 by default), with a click
/// on the card every 2 s and a key every 10 s. The click is read back as the child rows read it (the card's block flips, seen in the
/// decoded video), so its latency is the whole way round.
///
/// Printed at minutes 1, 10, 20 and 30 (and the last minute when the run is shorter), as `long_<metric>_m<N>`: frames per second over
/// that minute, click latency p50 and p95, the helper's resident memory and CPU, the bytes queued, the frames in flight and dropped.
/// Queued bytes: the bytes still unread in the pipe from the helper to this harness (FIONREAD on that pipe, every 100 ms; the most in
/// the minute and the latest). In flight and dropped: the helper's own pacer counts from its `stats` event.
enum LongRun {
    static func row(_ k: String, _ v: String) { Harness.row(k, v) }

    /// The helper's resident memory (MB) and CPU seconds so far, from `ps` (which reads the units right on every Mac).
    static func procStats(_ pid: Int32) -> (rssMB: Double, cpuSecs: Double)? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/ps")
        p.arguments = ["-o", "rss=,time=", "-p", "\(pid)"]
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        let parts = (String(data: data, encoding: .utf8) ?? "").split(whereSeparator: { $0 == " " || $0 == "\n" })
        guard parts.count >= 2, let rssKB = Double(parts[0]) else { return nil }
        // time is [[D-]HH:]MM:SS.ss
        var secs = 0.0
        for piece in parts[1].replacingOccurrences(of: "-", with: ":").split(separator: ":") { secs = secs * 60 + (Double(piece) ?? 0) }
        return (rssKB / 1024, secs)
    }

    static let detailGroup = DispatchGroup()

    /// Every 10 minutes: the helper's physical footprint and its memory regions from `vmmap -summary <pid>` (our own child; nothing
    /// beyond what vmmap is allowed to read). Run on a thread of its own so the one-second slots are not held up. If vmmap cannot read
    /// the process the row says so.
    static func memDetail(_ minute: Int, _ pid: Int32) {
        detailGroup.enter()
        Thread {
            defer { LongRun.detailGroup.leave() }
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/vmmap")
            p.arguments = ["-summary", "\(pid)"]
            let out = Pipe(), err = Pipe()
            p.standardOutput = out
            p.standardError = err
            do { try p.run() } catch { Harness.row("long_mem_detail", "unavailable (vmmap did not start: \(error))"); return }
            DispatchQueue.global().asyncAfter(deadline: .now() + 60) { if p.isRunning { p.terminate() } }
            let data = out.fileHandleForReading.readDataToEndOfFile()
            let edata = err.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            let text = String(data: data, encoding: .utf8) ?? ""
            let etext = String(data: edata, encoding: .utf8) ?? ""
            if p.terminationStatus != 0 || text.isEmpty {
                let why = (etext.isEmpty ? text : etext).split(separator: "\n").first.map(String.init) ?? "no output"
                Harness.row("long_mem_detail", "unavailable (vmmap exit \(p.terminationStatus): \(why))")
                return
            }
            var footprint = "?"
            var picked: [String] = []
            for raw in text.split(separator: "\n") {
                let line = String(raw)
                if line.contains("Physical footprint:") { footprint = line.split(separator: ":", maxSplits: 1).last.map { $0.trimmingCharacters(in: .whitespaces) } ?? "?" }
                // A region row: a name, then virtual, resident, dirty and swapped sizes.
                guard let r = line.range(of: #"^(\S.*?)\s{2,}(\S+)\s+(\S+)\s+(\S+)\s+(\S+)"#, options: .regularExpression) else { continue }
                let cols = String(line[r]).split(omittingEmptySubsequences: true, whereSeparator: { $0 == " " }).map(String.init)
                guard cols.count >= 5, cols[cols.count - 4].first?.isNumber == true else { continue }
                Harness.row("long_vmmap_m\(minute)", line.trimmingCharacters(in: .whitespaces))
                let name = line.trimmingCharacters(in: .whitespaces)
                for key in ["MALLOC", "IOSurface", "CoreMedia", "VideoToolbox", "IOKit", "TOTAL"] where name.hasPrefix(key) {
                    picked.append("\(cols[0...(cols.count - 5)].joined(separator: " ")) resident=\(cols[cols.count - 3]) dirty=\(cols[cols.count - 2]) swapped=\(cols[cols.count - 1])")
                    break
                }
            }
            Harness.row("long_mem_detail_m\(minute)", "footprint=\(footprint) | " + (picked.isEmpty ? "no MALLOC/IOSurface/CoreMedia/VideoToolbox/IOKit region listed" : picked.joined(separator: "; ")))
        }.start()
    }

    static func unread(_ fd: Int32) -> Int {
        var n: Int32 = 0
        // FIONREAD on Darwin (_IOR('f', 127, int)).
        return ioctl(fd, UInt(0x4004667f), &n) == 0 ? Int(max(n, 0)) : 0
    }

    final class Acc: @unchecked Sendable {
        let lock = NSLock()
        var slots: [Int] = []
        var clicks: [(t: Double, ms: Double?)] = []
        var queueMax: [Int: Int] = [:], queueLast: [Int: Int] = [:], inFlightMax: [Int: Int] = [:]
        var lastCpu: (cpu: Double, wall: Double)?
        var keysSent = 0, keysSeen = 0
        var minutesDone: [Int: (p50: Double, p95: Double, rss: Double)] = [:]
    }

    static func run(card: Card) {
        let minutes = Int(ProcessInfo.processInfo.environment["SCREEN_LONG_MINUTES"] ?? "") .flatMap { $0 >= 1 ? $0 : nil } ?? 30
        row("long_minutes", "\(minutes)")
        row("long_content", "the test card redrawn 60 times a second; a click every 2 s and a key every 10 s")
        guard let exe = Bundle.main.executableURL else { row("long", "can't run: no executable path"); exit(1) }
        let helper = exe.deletingLastPathComponent().appendingPathComponent("moss-screen")
        let v: Viewer
        do { v = try Viewer(card: card, helper: helper) } catch { row("long", "can't run: \(error)"); exit(1) }
        guard v.wait("ready") != nil else { row("long", "can't run: no ready event"); _ = v.finish(); exit(1) }
        Harness.onMain { card.heavy = false; card.running = true }
        v.resetStream()
        v.send(["op": "start", "display": Int(CGMainDisplayID()), "maxKbps": 6000, "fps": 60])
        guard let st = v.wait("started", seconds: 20) else {
            row("long", "can't run: \(v.errors.first ?? "no started event")"); _ = v.finish(); exit(1)
        }
        row("long_started", "\(ChildHarness.i(st, "width"))x\(ChildHarness.i(st, "height")) encoder=\(st["encoder"] ?? "") hardware=\(st["hardware"] ?? "")")
        let begin = Date()
        while Date().timeIntervalSince(begin) < 20 {
            v.lock.lock(); let n = v.videoFrames; v.lock.unlock()
            if n >= 5 { break }
            usleep(20_000)
        }
        v.lock.lock(); let first = v.videoFrames; v.lock.unlock()
        if first < 5 { row("long", "can't run: no frames arrived"); _ = v.finish(); exit(1) }

        // Its own bound. The child harness's Watchdog (480 s for the whole run) is never started in this mode, so it does not apply; this one
        // ends the run, with a row, when the stream's minutes plus 300 s have passed.
        let bound = Double(minutes) * 60 + 300
        Thread {
            sleep(UInt32(bound))
            Harness.row("long", "can't finish: over its own bound of \(Int(bound)) s")
            exit(1)
        }.start()
        let pid = v.helperPid
        let fd = v.fromChild.fileHandleForReading.fileDescriptor
        let acc = Acc()
        let t0 = Clock.nowNs()
        func secs() -> Double { Double(Clock.nowNs() - t0) / 1e9 }
        if let s = LongRun.procStats(pid) { acc.lastCpu = (s.cpuSecs, 0) }

        // The sampler: every 100 ms the pipe's unread bytes, every second a frame slot and the pacer's counts, every minute the rest.
        let done = DispatchSemaphore(value: 0)
        let stop = ManagedFlag()
        let sampler = Thread {
            var lastFrames = first
            v.lock.lock(); lastFrames = v.videoFrames; v.lock.unlock()
            var tick = 0
            var qMax = 0
            while !stop.isSet {
                tick += 1
                let target = t0 + UInt64(tick) * 100_000_000
                let now = Clock.nowNs()
                if target > now { usleep(UInt32((target - now) / 1000)) }
                let t = Double(Clock.nowNs() - t0) / 1e9
                let q = LongRun.unread(fd)
                qMax = max(qMax, q)
                let minuteIdx = (tick - 1) / 600
                acc.lock.lock()
                acc.queueMax[minuteIdx] = max(acc.queueMax[minuteIdx] ?? 0, q)
                acc.queueLast[minuteIdx] = q
                acc.lock.unlock()
                if tick % 10 != 0 { continue }
                v.lock.lock()
                let f = v.videoFrames
                let stats = v.statsHistory.last?.s
                v.lock.unlock()
                acc.lock.lock()
                acc.slots.append(f - lastFrames)
                acc.inFlightMax[minuteIdx] = max(acc.inFlightMax[minuteIdx] ?? 0, ChildHarness.i(stats, "outstanding"))
                acc.lock.unlock()
                lastFrames = f
                if tick % 600 == 0 {
                    let minute = tick / 600
                    LongRun.minuteEnd(minute, minutes: minutes, acc: acc, pid: pid, wall: t, dropped: ChildHarness.i(stats, "dropped"))
                    if minute >= minutes { break }
                }
            }
            done.signal()
        }
        sampler.start()

        // The input: a click every 2 s (its block flips; the flip is seen in the decoded video), a key every 10 s.
        let centre = TestCard.blockCenter
        let x = Double(v.origin.x) + Double(centre.x), y = Double(v.origin.y) + Double(centre.y)
        var nextClick = 1.0
        var clicks = 0
        while secs() < Double(minutes) * 60 {
            let now = secs()
            if now < nextClick { usleep(5_000); continue }
            nextClick = now + 2.0
            let before = Harness.onMain { card.view.flag }
            v.lock.lock(); v.flipNs = 0; v.lock.unlock()
            let t1 = Clock.nowNs()
            v.send(["op": "input", "kind": "move", "x": x, "y": y])
            v.send(["op": "input", "kind": "down", "button": "left", "x": x, "y": y])
            v.send(["op": "input", "kind": "up", "button": "left", "x": x, "y": y])
            var ms: Double? = nil
            let deadline = Date().addingTimeInterval(2)
            while Date() < deadline {
                v.lock.lock(); let f = v.lastFlag; let ns = v.flipNs; v.lock.unlock()
                if f == !before && ns >= t1 { ms = Double(ns - t1) / 1e6; break }
                usleep(1000)
            }
            acc.lock.lock(); acc.clicks.append((Double(t1 - t0) / 1e9, ms)); acc.lock.unlock()
            clicks += 1
            if clicks % 5 == 0 {
                let k0 = Harness.onMain { card.view.keys }
                v.send(["op": "input", "kind": "keyDown", "code": 0, "flags": []])
                v.send(["op": "input", "kind": "keyUp", "code": 0, "flags": []])
                usleep(300_000)
                let k1 = Harness.onMain { card.view.keys }
                acc.lock.lock(); acc.keysSent += 1; if k1 > k0 { acc.keysSeen += 1 }; acc.lock.unlock()
            }
        }
        // Let the sampler close the last minute.
        if done.wait(timeout: .now() + 5) == .timedOut { stop.set(); _ = done.wait(timeout: .now() + 2) }
        stop.set()

        acc.lock.lock()
        let slots = acc.slots
        let (sent, seen) = (acc.keysSent, acc.keysSeen)
        let m = acc.minutesDone
        acc.lock.unlock()
        let zero = slots.filter { $0 == 0 }.count
        row("long_seconds_measured", "\(slots.count)")
        row("long_zero_frame_seconds", "\(zero)")
        row("long_no_second_with_0_frames", "\(zero == 0) (\(zero) of \(slots.count) one-second slots had 0 frames)")
        if minutes > 1, let a = m[1], let b = m[minutes] {
            let ok = a.p50.isFinite && b.p50.isFinite && a.p95.isFinite && b.p95.isFinite && b.p50 <= a.p50 * 1.5 && b.p95 <= a.p95 * 1.5
            row("long_latency_m\(minutes)_within_1_5x_of_m1", "\(ok) (p50 m1=\(Stats.fmt(a.p50)) m\(minutes)=\(Stats.fmt(b.p50)) ratio=\(String(format: "%.2f", b.p50 / a.p50)); p95 m1=\(Stats.fmt(a.p95)) m\(minutes)=\(Stats.fmt(b.p95)) ratio=\(String(format: "%.2f", b.p95 / a.p95)); ms)")
        } else { row("long_latency_m\(minutes)_within_1_5x_of_m1", "not evaluated (the run was \(minutes) minutes)") }
        // The memory row: held to 1.5x of m10 (the general row), or to SCREEN_LONG_MEM_RATIO when a run names a tighter one (it names itself: 1.2 -> within_1_2x).
        let ratioText = ProcessInfo.processInfo.environment["SCREEN_LONG_MEM_RATIO"].flatMap { Double($0) != nil ? $0 : nil } ?? "1.5"
        let memLimit = Double(ratioText) ?? 1.5
        let memName = "long_memory_m\(minutes)_within_\(ratioText.replacingOccurrences(of: ".", with: "_"))x_of_m10"
        if minutes > 10, let a = m[10], let b = m[minutes] {
            let ok = a.rss > 0 && b.rss > 0 && b.rss <= a.rss * memLimit
            row(memName, "\(ok) (rss m10=\(Stats.fmt(a.rss)) m\(minutes)=\(Stats.fmt(b.rss)) MB, ratio=\(String(format: "%.2f", b.rss / a.rss)))")
        } else { row(memName, "not evaluated (the run was \(minutes) minutes)") }
        _ = detailGroup.wait(timeout: .now() + 90)
        row("long_clicks_sent", "\(clicks)")
        row("long_keys_received", "\(seen)/\(sent)")
        v.lock.lock()
        row("long_helper_error_lines", "\(v.errors.count)\(v.errors.first.map { " first=\($0)" } ?? "")")
        v.lock.unlock()
        v.send(["op": "stop"])
        _ = v.wait("stopped")
        row("long_helper_exit_status", "\(v.finish())")
        row("done", "true")
        exit(0)
    }

    /// The end of minute `minute`: its numbers are printed (a trend line for every minute, the full set at minutes 1, 10, 20, 30 and
    /// the last one).
    static func minuteEnd(_ minute: Int, minutes: Int, acc: Acc, pid: Int32, wall: Double, dropped: Int) {
        let proc = LongRun.procStats(pid)
        acc.lock.lock()
        let lo = (minute - 1) * 60, hi = min(minute * 60, acc.slots.count)
        let frames = lo < hi ? acc.slots[lo..<hi].reduce(0, +) : 0
        let t0 = Double(minute - 1) * 60, t1 = Double(minute) * 60
        let inMin = acc.clicks.filter { $0.t >= t0 && $0.t < t1 }
        let seen = inMin.compactMap { $0.ms }
        var cpuPct = Double.nan
        if let p = proc, let last = acc.lastCpu, wall > last.wall { cpuPct = (p.cpuSecs - last.cpu) / (wall - last.wall) * 100 }
        if let p = proc { acc.lastCpu = (p.cpuSecs, wall) }
        let qMax = acc.queueMax[minute - 1] ?? 0, qEnd = acc.queueLast[minute - 1] ?? 0, fl = acc.inFlightMax[minute - 1] ?? 0
        acc.lock.unlock()
        let fps = Double(frames) / 60
        let p50 = seen.isEmpty ? Double.nan : Stats.percentile(seen, 0.5)
        let p95 = seen.isEmpty ? Double.nan : Stats.percentile(seen, 0.95)
        let rss = proc?.rssMB ?? 0
        acc.lock.lock(); acc.minutesDone[minute] = (p50, p95, rss); acc.lock.unlock()
        row("long_trend_m\(minute)", "fps=\(Stats.fmt(fps)) click_p50_ms=\(Stats.fmt(p50)) click_p95_ms=\(Stats.fmt(p95)) clicks_seen=\(seen.count) missed=\(inMin.count - seen.count) rss_mb=\(Stats.fmt(rss)) cpu_pct=\(Stats.fmt(cpuPct)) queued_bytes_max=\(qMax) queued_bytes_end=\(qEnd) in_flight_max=\(fl) dropped_total=\(dropped)")
        if minute % 10 == 0 {
            row("long_mem_m\(minute)", "rss_mb=\(Stats.fmt(rss))")
            memDetail(minute, pid)
        }
        if [1, 10, 20, 30].contains(minute) || minute == minutes {
            row("long_fps_m\(minute)", String(format: "%.2f", fps))
            row("long_click_p50_ms_m\(minute)", Stats.fmt(p50))
            row("long_click_p95_ms_m\(minute)", Stats.fmt(p95))
            row("long_click_seen_m\(minute)", "\(seen.count)/\(inMin.count)")
            row("long_rss_mb_m\(minute)", Stats.fmt(rss))
            row("long_cpu_pct_m\(minute)", Stats.fmt(cpuPct))
            row("long_queued_bytes_max_m\(minute)", "\(qMax)")
            row("long_queued_bytes_end_m\(minute)", "\(qEnd)")
            row("long_in_flight_frames_max_m\(minute)", "\(fl)")
            row("long_dropped_total_m\(minute)", "\(dropped)")
        }
    }
}

extension LongRun {
    /// `screen-harness idle`: the helper started as a child and left with NO stream for `SCREEN_IDLE_MINUTES` minutes (10 by default). Its resident memory is
    /// printed every minute (`idle_rss_m<N>`) and, at the end, the slope of a least-squares line through minutes 2 to N, in MB a minute
    /// (`idle_slope_mb_per_min`; minute 1 is start-up). `SCREEN_IDLE_HELPER` names another `moss-screen` to run in place of the one built beside this
    /// harness (the workflow runs the base commit's helper this way, to tell a leak that grows with no stream from one that needs a stream).
    static func runIdle(card: Card) {
        let minutes = Int(ProcessInfo.processInfo.environment["SCREEN_IDLE_MINUTES"] ?? "").flatMap { $0 >= 3 ? $0 : nil } ?? 10
        guard let exe = Bundle.main.executableURL else { row("idle", "can't run: no executable path"); exit(1) }
        var helper = exe.deletingLastPathComponent().appendingPathComponent("moss-screen")
        if let other = ProcessInfo.processInfo.environment["SCREEN_IDLE_HELPER"], !other.isEmpty { helper = URL(fileURLWithPath: other) }
        let label = ProcessInfo.processInfo.environment["SCREEN_IDLE_LABEL"] ?? "helper"
        row("idle_helper", "\(label) \(helper.path)")
        row("idle_minutes", "\(minutes)")
        let v: Viewer
        do { v = try Viewer(card: card, helper: helper) } catch { row("idle", "can't run: \(error)"); exit(1) }
        guard v.wait("ready") != nil else { row("idle", "can't run: no ready event"); _ = v.finish(); exit(1) }
        let pid = v.helperPid
        var samples: [(minute: Int, rss: Double)] = []
        for minute in 1...minutes {
            sleep(60)
            guard let s = LongRun.procStats(pid) else { row("idle", "can't read the helper's memory at minute \(minute)"); break }
            samples.append((minute, s.rssMB))
            row("idle_rss_m\(minute)", "\(label) \(Stats.fmt(s.rssMB)) MB")
        }
        let fit = samples.filter { $0.minute >= 2 }
        if fit.count >= 2 {
            let n = Double(fit.count)
            let mx = fit.map { Double($0.minute) }.reduce(0, +) / n, my = fit.map { $0.rss }.reduce(0, +) / n
            let num = fit.map { (Double($0.minute) - mx) * ($0.rss - my) }.reduce(0, +)
            let den = fit.map { (Double($0.minute) - mx) * (Double($0.minute) - mx) }.reduce(0, +)
            row("idle_slope_mb_per_min", "\(label) \(String(format: "%.3f", num / den)) (m2 to m\(minutes): \(Stats.fmt(fit.first!.rss)) to \(Stats.fmt(fit.last!.rss)) MB)")
        } else { row("idle_slope_mb_per_min", "\(label) not evaluated") }
        row("idle_helper_exit_status", "\(label) \(v.finish())")
    }
}

final class ManagedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
    func set() { lock.lock(); value = true; lock.unlock() }
}
