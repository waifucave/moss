#if DEBUG
import os
import SwiftUI
import UIKit

/// Tests only (`-calmWatch <file>`): what the app does in each second, as counts, a line a second into that file. Nobody has to look at the screen for it, and
/// looking keeps the app busy. `turns`: how often the main run loop woke. `layouts`, `changes`, `asks`: views laid out, properties of a layer set anew, layers
/// that were to be drawn again. `adds`: animations begun. `drew`: our own views that say so (`CalmWatch.drew`). `open`: the system's animations that began and
/// have not ended, which is what XCTest waits for before it goes on.
final class CalmWatch: NSObject, @unchecked Sendable {
    static let shared = CalmWatch()
    static let file = UserDefaults.standard.string(forKey: "calmWatch")

    fileprivate struct Tally {
        var turns = 0
        var layouts: [String: Int] = [:], changes: [String: Int] = [:], asks: [String: Int] = [:], adds: [String: Int] = [:], drew: [String: Int] = [:]
    }
    private struct Open { var count: Int; let what: String; let since: Double }
    private let tally = OSAllocatedUnfairLock(initialState: Tally())
    private let open = OSAllocatedUnfairLock(initialState: [ObjectIdentifier: Open]())
    /// By a window's `tag`: how often something in it was laid out or set anew.
    private let windows = OSAllocatedUnfairLock(initialState: [Int: Int]())
    /// A test counts what is drawn (`pictures`).
    private let asked = OSAllocatedUnfairLock(initialState: false)
    private var timer: DispatchSourceTimer?
    private var observer: CFRunLoopObserver?
    private var used = 0.0, began = 0.0, lines: FileHandle?
    @MainActor private var hears = false
    private static var now: Double { ProcessInfo.processInfo.systemUptime }

    /// One of our views was drawn anew.
    static func drew(_ name: String) { if file != nil || shared.asked.withLock({ $0 }) { shared.tally.withLock { $0.drew[name, default: 0] += 1 } } }
    fileprivate func count(_ part: WritableKeyPath<Tally, [String: Int]>, _ key: String) { tally.withLockUnchecked { $0[keyPath: part][key, default: 0] += 1 } }
    fileprivate func works(_ window: UIWindow?) { if let tag = window?.tag { windows.withLock { $0[tag, default: 0] += 1 } } }

    /// What the windows did since this was asked last, by the window's `tag`. Nothing, where its page rests.
    @MainActor static func work() -> [Int: Int] {
        shared.listens()
        return shared.windows.withLock { w in defer { w = [:] }; return w }
    }
    /// How often each of our views that say so was drawn meanwhile.
    @MainActor static func pictures(of work: () async throws -> Void) async rethrows -> [String: Int] {
        shared.asked.withLock { $0 = true }
        defer { shared.asked.withLock { $0 = false } }
        shared.tally.withLock { $0 = Tally() }
        try await work()
        return shared.tally.withLock { $0.drew }
    }

    @MainActor func start() {
        guard let file = Self.file, timer == nil else { return }
        FileManager.default.createFile(atPath: file, contents: nil)
        lines = FileHandle(forWritingAtPath: file)
        listens()
        observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.afterWaiting.rawValue, true, 0) { [weak self] _, _ in self?.tally.withLock { $0.turns += 1 } }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        began = Self.now; used = Self.processor()
        // On a queue of its own: a clock on the main thread would wake what is to be seen at rest.
        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "calm-watch"))
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in self?.says() }
        t.resume()
        timer = t
    }
    private func says() {
        let now = Self.now, cpu = Self.processor()
        let t = tally.withLock { t in defer { t = Tally() }; return t }
        let waiting = open.withLock { Array($0.values) }
        func all(_ d: [String: Int]) -> String { "\(d.values.reduce(0, +))" }
        func most(_ name: String, _ d: [String: Int]) -> String {
            d.isEmpty ? "" : " \(name)[" + d.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.prefix(5).map { "\($0.key)x\($0.value)" }.joined(separator: ",") + "]"
        }
        var line = String(format: "t=%.0f cpu=%.1f ", now - began, (cpu - used) * 100) + "turns=\(t.turns) layouts=\(all(t.layouts)) changes=\(all(t.changes)) asks=\(all(t.asks)) adds=\(all(t.adds)) open=\(waiting.reduce(0) { $0 + $1.count })"
        line += most("drew", t.drew) + most("laid", t.layouts) + most("changed", t.changes) + most("asked", t.asks) + most("began", t.adds)
        if !waiting.isEmpty { line += " waits[" + Dictionary(grouping: waiting, by: \.what).map { "\($0.key)x\($0.value.count) \(String(format: "%.0f", now - ($0.value.map(\.since).min() ?? now)))s" }.sorted().prefix(6).joined(separator: ",") + "]" }
        line += Self.threads()
        used = cpu
        lines?.write(Data((line + "\n").utf8))
    }
    static func note(_ s: String) { shared.lines?.write(Data(("note " + s + "\n").utf8)) }
    /// Temporary: each thread's time since the last second, in hundredths of a core: user+system.
    nonisolated(unsafe) private static var before: [UInt64: (Double, Double)] = [:]
    private static func threads() -> String {
        var list: thread_act_array_t?, n = mach_msg_type_number_t()
        guard task_threads(mach_task_self_, &list, &n) == KERN_SUCCESS, let list else { return "" }
        var now: [UInt64: (Double, Double)] = [:], out: [(Double, String)] = []
        for i in 0..<Int(n) {
            let t = list[i]
            var id = thread_identifier_info(), c = mach_msg_type_number_t(MemoryLayout<thread_identifier_info>.size / 4)
            _ = withUnsafeMutablePointer(to: &id) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(c)) { thread_info(t, thread_flavor_t(THREAD_IDENTIFIER_INFO), $0, &c) } }
            var e = thread_extended_info(); c = mach_msg_type_number_t(MemoryLayout<thread_extended_info>.size / 4)
            _ = withUnsafeMutablePointer(to: &e) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(c)) { thread_info(t, thread_flavor_t(THREAD_EXTENDED_INFO), $0, &c) } }
            let name = withUnsafeBytes(of: e.pth_name) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
            let u = Double(e.pth_user_time) / 1e9, s = Double(e.pth_system_time) / 1e9, was = before[id.thread_id] ?? (0, 0)
            now[id.thread_id] = (u, s)
            let d = (u - was.0 + s - was.1) * 100
            if d > 4 { out.append((d, "\(i == 0 ? "main" : name.isEmpty ? "worker" : name)#\(String(id.thread_id, radix: 16)):\(Int((u - was.0) * 100))+\(Int((s - was.1) * 100))")) }
            mach_port_deallocate(mach_task_self_, t)
        }
        vm_deallocate(mach_task_self_, vm_address_t(UInt(bitPattern: list)), vm_size_t(Int(n) * MemoryLayout<thread_t>.stride))
        before = now
        return " threads=\(n)[" + out.sorted { $0.0 > $1.0 }.prefix(8).map(\.1).joined(separator: ",") + "]"
    }
    /// The app's own processor time, in seconds.
    private static func processor() -> Double {
        var r = rusage()
        getrusage(RUSAGE_SELF, &r)
        return Double(r.ru_utime.tv_sec + r.ru_stime.tv_sec) + Double(r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1_000_000
    }

    /// Hears of every layout, change, drawing and animation there is, from the first time on.
    @MainActor private func listens() {
        guard !hears else { return }
        hears = true
        func swap(_ c: AnyClass, _ a: Selector, _ b: Selector) {
            if let x = class_getInstanceMethod(c, a), let y = class_getInstanceMethod(c, b) { method_exchangeImplementations(x, y) }
        }
        swap(UIView.self, #selector(UIView.layoutSublayers(of:)), #selector(UIView.calm_layoutSublayers(of:)))
        swap(UIView.self, #selector(UIView.action(for:forKey:)), #selector(UIView.calm_action(for:forKey:)))
        swap(CALayer.self, #selector(CALayer.setNeedsDisplay as (CALayer) -> () -> Void), #selector(CALayer.calm_setNeedsDisplay))
        swap(CALayer.self, #selector(CALayer.add(_:forKey:)), #selector(CALayer.calm_add(_:forKey:)))
        // What XCTest counts, heard at the same place: how many of UIKit's animations began, less those that ended.
        guard let state = NSClassFromString("UIViewAnimationState") else { return }
        let starts = NSSelectorFromString("animationDidStart:"), stops = NSSelectorFromString("animationDidStop:finished:")
        if let m = class_getInstanceMethod(state, starts) {
            typealias Was = @convention(c) (AnyObject, Selector, CAAnimation?) -> Void
            let was = unsafeBitCast(method_getImplementation(m), to: Was.self)
            let heard: @convention(block) (AnyObject, CAAnimation?) -> Void = { [self] me, a in was(me, starts, a); begins(me, a) }
            class_replaceMethod(state, starts, imp_implementationWithBlock(heard), method_getTypeEncoding(m))
        }
        if let m = class_getInstanceMethod(state, stops) {
            typealias Was = @convention(c) (AnyObject, Selector, CAAnimation?, Bool) -> Void
            let was = unsafeBitCast(method_getImplementation(m), to: Was.self)
            let heard: @convention(block) (AnyObject, CAAnimation?, Bool) -> Void = { [self] me, a, done in ends(me); was(me, stops, a, done) }
            class_replaceMethod(state, stops, imp_implementationWithBlock(heard), method_getTypeEncoding(m))
        }
    }
    private func begins(_ state: AnyObject, _ a: CAAnimation?) {
        // (The system's own engine of moving parts, which an open menu runs on, names no animation.)
        let what = a.map { ((($0 as? CAPropertyAnimation)?.keyPath) ?? "?") + String(format: "/%.1fs", $0.duration) } ?? "the system's engine", now = Self.now
        open.withLock { $0[ObjectIdentifier(state), default: Open(count: 0, what: what, since: now)].count += 1 }
    }
    private func ends(_ state: AnyObject) {
        let id = ObjectIdentifier(state)
        open.withLock { o in
            guard let was = o[id] else { return }
            if was.count > 1 { o[id]?.count = was.count - 1 } else { o[id] = nil }
        }
    }
}

private func kind(_ o: Any?) -> String { o.map { String(String(describing: type(of: $0)).prefix(44)) } ?? "none" }

private extension UIView {
    @objc func calm_layoutSublayers(of layer: CALayer) { CalmWatch.shared.count(\.layouts, kind(self)); CalmWatch.shared.works(window); calm_layoutSublayers(of: layer) }
    @objc func calm_action(for layer: CALayer, forKey event: String) -> (any CAAction)? { CalmWatch.shared.count(\.changes, "\(kind(self)).\(event)"); CalmWatch.shared.works(window); return calm_action(for: layer, forKey: event) }
}
private extension CALayer {
    @objc func calm_setNeedsDisplay() { CalmWatch.shared.count(\.asks, kind((delegate as Any?) ?? self)); calm_setNeedsDisplay() }
    @objc func calm_add(_ animation: CAAnimation, forKey key: String?) { CalmWatch.shared.count(\.adds, "\(kind((delegate as Any?) ?? self)).\(key ?? "-")"); calm_add(animation, forKey: key) }
}
#endif
