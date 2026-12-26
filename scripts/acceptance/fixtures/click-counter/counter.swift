// A made-up window for stop-click-step.ts: a button that counts its clicks and a text field. Both are written to argument 1 at each change.
import AppKit

let file = CommandLine.arguments[1]
let app = NSApplication.shared
app.setActivationPolicy(.regular)

final class Counter: NSObject, NSTextFieldDelegate {
    var clicks = 0
    let field = NSTextField(frame: NSRect(x: 20, y: 24, width: 320, height: 28))
    @objc func clicked() { clicks += 1; write() }
    func controlTextDidChange(_ note: Notification) { write() }
    func write() { try? "{\"clicks\":\(clicks),\"field\":\(field.stringValue.count)}".write(toFile: file, atomically: true, encoding: .utf8) }
}
let counter = Counter()
let window = NSWindow(contentRect: NSRect(x: 160, y: 420, width: 360, height: 140), styleMask: [.titled], backing: .buffered, defer: false)
window.title = "Click counter"
let button = NSButton(title: "Count me", target: counter, action: #selector(Counter.clicked))
button.frame = NSRect(x: 16, y: 76, width: 160, height: 32)
counter.field.setAccessibilityLabel("Words")
counter.field.delegate = counter
[button, counter.field].forEach { window.contentView?.addSubview($0) }
window.makeKeyAndOrderFront(nil)
counter.write()
app.run()
