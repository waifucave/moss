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

    struct Tally {
        var turns = 0
        var layouts: [String: Int] = [:], changes: [String: Int] = [:], asks: [String: Int] = [:], adds: [String: Int] = [:], drew: [String: Int] = [:]
    }
    struct Open { var count: Int; let what: String; let since: Double; var from: [NSNumber] = []; var told = false }
    private let tally = OSAllocatedUnfairLock(initialState: Tally())
    fileprivate let open = OSAllocatedUnfairLock(initialState: [ObjectIdentifier: Open]())
    private let notes = OSAllocatedUnfairLock(initialState: [String]())
    private var timer: DispatchSourceTimer?
    private var observer: CFRunLoopObserver?
    private var asks = 0
    private var used = 0.0, began = 0.0, lines: FileHandle?
    private static var now: Double { ProcessInfo.processInfo.systemUptime }

    /// One of our views was drawn anew.
    static func drew(_ name: String) { if file != nil || shared.asked.withLock({ $0 }) { shared.tally.withLock { $0.drew[name, default: 0] += 1 } } }
    /// A word of its own in the file.
    static func note(_ words: String) { if file != nil { shared.notes.withLock { $0.append(words) } } }
    fileprivate func count(_ part: WritableKeyPath<Tally, [String: Int]>, _ key: String) { tally.withLockUnchecked { $0[keyPath: part][key, default: 0] += 1 } }

    fileprivate func works(_ window: UIWindow?) { if let tag = window?.tag { windows.withLock { $0[tag, default: 0] += 1 } } }

    @MainActor func start() {
        guard let file = Self.file, timer == nil else { return }
        FileManager.default.createFile(atPath: file, contents: nil)
        lines = FileHandle(forWritingAtPath: file)
        if !hears { hears = true; Self.listens() }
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

    /// What the windows did since this was asked last, by the window's `tag`: how often something in it was laid out or set anew. Nothing, where its page rests.
    @MainActor static func work() -> [Int: Int] {
        if !shared.hears { shared.hears = true; listens() }
        return shared.windows.withLock { w in defer { w = [:] }; return w }
    }
    /// How often each of our views that say so was drawn meanwhile.
    @MainActor static func pictures(of work: () async throws -> Void) async rethrows -> [String: Int] {
        shared.asked.withLock { $0 = true }
        shared.tally.withLock { $0 = Tally() }
        try await work()
        shared.asked.withLock { $0 = false }
        return shared.tally.withLock { $0.drew }
    }
    private let asked = OSAllocatedUnfairLock(initialState: false)
    @MainActor private var hears = false
    fileprivate let windows = OSAllocatedUnfairLock(initialState: [Int: Int]())

    private func says() {
        let now = Self.now, cpu = Self.processor()
        let t = tally.withLock { t in defer { t = Tally() }; return t }
        let waiting = open.withLock { Array($0.values) }
        // Temporary: one that has gone on for ten seconds says where it came from.
        let long = open.withLock { o in o.filter { !$0.value.told && now - $0.value.since > 10 }.map { id, one in o[id]?.told = true; return one } }
        if !long.isEmpty {
            for one in long.prefix(3) { Self.note("long: \(one.what) x\(one.count) from " + Self.names(one.from)) }
            DispatchQueue.main.async { Self.note("long: " + Self.shared.carriers()); Self.samples("long-\(Int(now))") }
        }
        if (cpu - used) > 0.4, t.turns < 200, now - began > 7, asks < 3 { asks += 1; Self.samples("busy-\(asks)") }
        func all(_ d: [String: Int]) -> String { "\(d.values.reduce(0, +))" }
        func most(_ d: [String: Int], _ n: Int) -> String { d.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.prefix(n).map { "\($0.key)x\($0.value)" }.joined(separator: ",") }
        var line = String(format: "t=%.0f cpu=%.1f ", now - began, (cpu - used) * 100) + "turns=\(t.turns) layouts=\(all(t.layouts)) changes=\(all(t.changes)) asks=\(all(t.asks)) adds=\(all(t.adds)) open=\(waiting.reduce(0) { $0 + $1.count })"
        if !t.drew.isEmpty { line += " drew[\(most(t.drew, 6))]" }
        if !t.layouts.isEmpty { line += " laid[\(most(t.layouts, 5))]" }
        if !t.changes.isEmpty { line += " changed[\(most(t.changes, 5))]" }
        if !t.asks.isEmpty { line += " asked[\(most(t.asks, 4))]" }
        if !t.adds.isEmpty { line += " began[\(most(t.adds, 5))]" }
        if !waiting.isEmpty { line += " waits[" + Dictionary(grouping: waiting, by: \.what).map { "\($0.key)x\($0.value.count) \(String(format: "%.0f", now - ($0.value.map(\.since).min() ?? now)))s" }.sorted().prefix(6).joined(separator: ",") + "]" }
        used = cpu
        let said = notes.withLock { n in defer { n = [] }; return n }
        for n in said { lines?.write(Data((String(format: "t=%.0f note ", now - began) + n + "\n").utf8)) }
        lines?.write(Data((line + "\n").utf8))
    }

    private static func names(_ all: [NSNumber]) -> String {
        var out: [String] = []
        for a in all {
            var i = Dl_info()
            guard let p = UnsafeRawPointer(bitPattern: a.uintValue), dladdr(p, &i) != 0 else { continue }
            let lib = i.dli_fname.map { String(cString: $0).split(separator: "/").last.map(String.init) ?? "" } ?? "", fn = i.dli_sname.map { String(cString: $0) } ?? ""
            let said = fn.isEmpty || fn.contains("redacted") ? lib : String(fn.prefix(70))
            if out.last != said { out.append(said) }
        }
        return out.prefix(40).joined(separator: " < ")
    }
    /// The app's own processor time, in seconds.
    static func processor() -> Double {
        var r = rusage()
        getrusage(RUSAGE_SELF, &r)
        return Double(r.ru_utime.tv_sec + r.ru_stime.tv_sec) + Double(r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1_000_000
    }

    /// Hears of every layout, change, drawing and animation there is.
    @MainActor private static func listens() {
        func swap(_ c: AnyClass, _ a: Selector, _ b: Selector) {
            if let x = class_getInstanceMethod(c, a), let y = class_getInstanceMethod(c, b) { method_exchangeImplementations(x, y) }
        }
        swap(UIView.self, #selector(UIView.layoutSublayers(of:)), #selector(UIView.calm_layoutSublayers(of:)))
        swap(UIView.self, #selector(UIView.action(for:forKey:)), #selector(UIView.calm_action(for:forKey:)))
        swap(CALayer.self, #selector(CALayer.setNeedsDisplay as (CALayer) -> () -> Void), #selector(CALayer.calm_setNeedsDisplay))
        swap(CALayer.self, #selector(CALayer.add(_:forKey:)), #selector(CALayer.calm_add(_:forKey:)))
        // What XCTest counts, heard at the same place: how many of UIKit's animations began, less those that ended.
        guard let state = NSClassFromString("UIViewAnimationState") else { return CalmWatch.note("no animation states to hear of") }
        let starts = NSSelectorFromString("animationDidStart:"), stops = NSSelectorFromString("animationDidStop:finished:")
        if let m = class_getInstanceMethod(state, starts) {
            typealias Was = @convention(c) (AnyObject, Selector, CAAnimation?) -> Void
            let was = unsafeBitCast(method_getImplementation(m), to: Was.self)
            let heard: @convention(block) (AnyObject, CAAnimation?) -> Void = { me, a in was(me, starts, a); shared.begins(me, a) }
            class_replaceMethod(state, starts, imp_implementationWithBlock(heard), method_getTypeEncoding(m))
        }
        if let m = class_getInstanceMethod(state, stops) {
            typealias Was = @convention(c) (AnyObject, Selector, CAAnimation?, Bool) -> Void
            let was = unsafeBitCast(method_getImplementation(m), to: Was.self)
            let heard: @convention(block) (AnyObject, CAAnimation?, Bool) -> Void = { me, a, done in shared.ends(me); was(me, stops, a, done) }
            class_replaceMethod(state, stops, imp_implementationWithBlock(heard), method_getTypeEncoding(m))
        }
    }
    private func begins(_ state: AnyObject, _ a: CAAnimation?) {
        // (The system's own engine of moving parts, which an open menu runs on, names no animation.)
        let what = a == nil ? "the system's engine" : ((a as? CAPropertyAnimation)?.keyPath ?? "?") + String(format: "/%.1fs", a!.duration) + (a!.repeatCount > 0 || a!.repeatDuration > 0 ? "/repeats" : "") + (a!.isRemovedOnCompletion ? "" : "/kept")
        let now = Self.now, from = Thread.callStackReturnAddresses
        open.withLockUnchecked { o in if let was = o[ObjectIdentifier(state)] { o[ObjectIdentifier(state)]?.count = was.count + 1 } else { o[ObjectIdentifier(state)] = Open(count: 1, what: what, since: now, from: from) } }
    }
    private func ends(_ state: AnyObject) {
        let id = ObjectIdentifier(state)
        open.withLock { o in
            guard let was = o[id] else { return }
            if was.count > 1 { o[id]?.count = was.count - 1 } else { o[id] = nil }
        }
    }
    /// The layers that still carry one of the animations that are waited for, and whose they are. One that no layer carries has nothing to draw.
    @MainActor func carriers() -> String {
        let states = open.withLock { Set($0.keys) }
        var found: [String: Int] = [:]
        func walk(_ layer: CALayer, _ owner: String) {
            let owner = (layer.delegate as? UIView).map { String(describing: type(of: $0)) } ?? owner
            for key in layer.animationKeys() ?? [] {
                if let d = layer.animation(forKey: key)?.delegate, states.contains(ObjectIdentifier(d)) { found["\(owner)/\(key)", default: 0] += 1 }
            }
            layer.sublayers?.forEach { walk($0, owner) }
        }
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) { for window in scene.windows { walk(window.layer, String(describing: type(of: window))) } }
        return "\(states.count) waited for; on layers: " + (found.isEmpty ? "none" : found.sorted { $0.key < $1.key }.prefix(12).map { "\($0.key)x\($0.value)" }.joined(separator: ","))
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

/// Opens the page's first menu by itself (`-menuByItself <times>`), leaves it open for eight seconds and closes it, and says in the file what it was like: with
/// nobody looking or pressing meanwhile.
struct MenuByItself: ViewModifier {
    private static let times = UserDefaults.standard.integer(forKey: "menuByItself")
    /// The menu's button by its name or identifier; else the first there is.
    private static let named = UserDefaults.standard.string(forKey: "menuNamed")
    func body(content: Content) -> some View {
        content.task {
            guard Self.times > 0 else { return }
            try? await Task.sleep(for: .seconds(12))
            for n in 1...Self.times {
                guard let button = Self.button() else { return CalmWatch.note("menu: no button") }
                CalmWatch.note("menu \(n) opens: \(type(of: button)) \(button.accessibilityLabel ?? "")")
                button.performPrimaryAction()
                try? await Task.sleep(for: .seconds(5))
                CalmWatch.note("menu \(n) after 5 s: \(CalmWatch.shared.carriers())")
                if n < 3 { CalmWatch.samples("menu-\(n)") }
                try? await Task.sleep(for: .seconds(3))
                CalmWatch.note("menu \(n) closes: \(CalmWatch.shared.carriers())")
                button.contextMenuInteraction?.dismissMenu()
                try? await Task.sleep(for: .seconds(4))
                CalmWatch.note("menu \(n) closed: \(CalmWatch.shared.carriers())")
            }
            CalmWatch.note("menus done")
        }
    }
    private static func button() -> UIButton? {
        var found: [UIButton] = []
        func walk(_ v: UIView) {
            if let b = v as? UIButton, b.menu != nil || b.showsMenuAsPrimaryAction, !b.isHidden, b.window != nil { found.append(b) }
            v.subviews.forEach(walk)
        }
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) { scene.windows.forEach(walk) }
        if let named { return found.first { $0.accessibilityLabel == named || $0.accessibilityIdentifier == named } }
        return found.first
    }
}

extension CalmWatch {
    /// Temporary: asks the Mac for a sample of this app.
    static func samples(_ name: String) {
        guard file != nil else { return }
        try? "\(ProcessInfo.processInfo.processIdentifier)".write(toFile: "/tmp/iw-sample/\(UserDefaults.standard.string(forKey: "calmName") ?? "app")-\(name).ask", atomically: true, encoding: .utf8)
    }
}
#endif
