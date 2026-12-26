// A made-up window for stop-click-step.ts: a button that counts its clicks and a text field. The clicks, and whether a key is held down in it, are written to
// argument 1 at each change. It comes to the front when `<argument 1>.front` appears.
import AppKit

let file = CommandLine.arguments[1]
let app = NSApplication.shared
app.setActivationPolicy(.regular)

final class Counter: NSObject {
    var clicks = 0, held = false
    let field = NSTextField(frame: NSRect(x: 20, y: 24, width: 320, height: 28))
    @objc func clicked() { clicks += 1; write() }
    func write() { try? "{\"clicks\":\(clicks),\"held\":\(held)}".write(toFile: file, atomically: true, encoding: .utf8) }
}
let counter = Counter()
let window = NSWindow(contentRect: NSRect(x: 160, y: 420, width: 360, height: 140), styleMask: [.titled], backing: .buffered, defer: false)
window.title = "Click counter"
let button = NSButton(title: "Count me", target: counter, action: #selector(Counter.clicked))
button.frame = NSRect(x: 16, y: 76, width: 160, height: 32)
counter.field.setAccessibilityLabel("Words")
[button, counter.field].forEach { window.contentView?.addSubview($0) }
window.makeKeyAndOrderFront(nil)
let keys = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { event in counter.held = event.type == .keyDown; counter.write(); return event }
Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
    guard FileManager.default.fileExists(atPath: file + ".front") else { return }
    try? FileManager.default.removeItem(atPath: file + ".front")
    app.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(counter.field)
}
counter.write()
app.run()
