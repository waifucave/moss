import AppKit
import QuartzCore
import ScreenCore

final class CardWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class CardView: NSView {
    var flag = false
    var clicks = 0
    var keys = 0
    var wheels = 0
    var lastMouseDownNs: UInt64 = 0
    var lastMouseDownMs: Int64 = 0
    /// What came, one line each (`cardAlone` prints them): which button, where a drag goes, which way it scrolls, what is typed.
    var came: [String] = []
    private var at = ""
    private func note(_ what: String, _ event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil), place = "\(Int(p.x)),\(Int(p.y))"
        // A drag is one that moved.
        if what != "drag left" || place != at { came.append(what + " " + place) }
        at = place
    }
    override func mouseUp(with event: NSEvent) { note("up left", event) }
    override func mouseDragged(with event: NSEvent) { note("drag left", event) }
    override func rightMouseDown(with event: NSEvent) { note("down right", event) }
    override func rightMouseUp(with event: NSEvent) { note("up right", event) }
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        let t = Clock.nowNs()
        let p = convert(event.locationInWindow, from: nil)
        let inBlock = p.x >= CGFloat(TestCard.blockX) && p.x < CGFloat(TestCard.blockX + TestCard.blockW)
            && p.y >= CGFloat(TestCard.blockY) && p.y < CGFloat(TestCard.blockY + TestCard.blockH)
        if inBlock { flag.toggle() }
        note("down left", event)
        clicks += 1
        lastMouseDownMs = Int64(Date().timeIntervalSince1970 * 1000)
        lastMouseDownNs = t
    }
    override func keyDown(with event: NSEvent) {
        keys += 1
        came.append(event.keyCode == 53 ? "key escape" : "key \(event.characters ?? "")")
    }
    override func scrollWheel(with event: NSEvent) {
        wheels += 1
        if event.scrollingDeltaY != 0 { came.append(event.scrollingDeltaY > 0 ? "wheel up" : "wheel down") }
    }
}

/// The window that shows the card, redrawn 60 times a second. All of it runs on the main thread.
final class Card {
    let window: CardWindow
    let view: CardView
    private let lock = NSLock()
    private var drawn = [UInt64](repeating: 0, count: 2_000_000)
    private var counter: UInt32 = 0
    private var timer: DispatchSourceTimer?
    /// Main thread only: fresh noise in the card, and whether it is redrawn at all.
    var heavy = false
    var running = true
    /// Main thread only: the counter drawn is the wall clock's milliseconds (its low 32 bits), so a viewer in another process on this
    /// computer reads how old a picture is.
    var stampClock = false

    init() {
        let screen = NSScreen.main ?? NSScreen.screens[0]
        let rect = NSRect(x: screen.frame.minX, y: screen.frame.maxY - CGFloat(TestCard.height),
                          width: CGFloat(TestCard.width), height: CGFloat(TestCard.height))
        let win = CardWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
        win.level = .screenSaver
        win.isOpaque = true
        win.hasShadow = false
        win.backgroundColor = .black
        let v = CardView(frame: NSRect(x: 0, y: 0, width: CGFloat(TestCard.width), height: CGFloat(TestCard.height)))
        v.wantsLayer = true
        v.layer?.magnificationFilter = .nearest
        win.contentView = v
        window = win
        view = v
        win.orderFrontRegardless()
        NSApp.activate(ignoringOtherApps: true)
        win.makeKey()
    }

    /// Where the card's top-left corner is, in global points with a top-left origin.
    var origin: CGPoint {
        let screen = NSScreen.main ?? NSScreen.screens[0]
        return CGPoint(x: window.frame.minX, y: screen.frame.maxY - window.frame.maxY)
    }
    var scale: Double { Double((NSScreen.main ?? NSScreen.screens[0]).backingScaleFactor) }
    var currentCounter: UInt32 { lock.lock(); defer { lock.unlock() }; return counter }

    func startTimer() {
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now(), repeating: .nanoseconds(16_666_667), leeway: .nanoseconds(0))
        t.setEventHandler { [weak self] in self?.tick() }
        timer = t
        t.resume()
    }

    private func tick() {
        if !running { return }
        let c = stampClock ? UInt32(truncatingIfNeeded: Int64(Date().timeIntervalSince1970 * 1000)) : counter
        guard let ctx = CGContext(data: nil, width: TestCard.width, height: TestCard.height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
              let data = ctx.data else { return }
        TestCard.render(counter: c, flag: view.flag, heavy: heavy, into: data, stride: ctx.bytesPerRow)
        guard let img = ctx.makeImage() else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        view.layer?.contents = img
        CATransaction.commit()
        CATransaction.flush()
        let t = Clock.nowNs()
        lock.lock()
        if Int(c) < drawn.count { drawn[Int(c)] = t }
        counter = c &+ 1
        lock.unlock()
    }

    func drawnNs(_ c: UInt32) -> UInt64 {
        lock.lock(); defer { lock.unlock() }
        return Int(c) < drawn.count ? drawn[Int(c)] : 0
    }
}
