import XCTest
import UIKit

/// Each row prints what happened (`KB <way> ...`) and its picture; nothing is asserted, this only finds out.
final class ProbeTests: XCTestCase {
    func picture(_ name: String) {
        let image = XCUIScreen.main.screenshot().image
        let w: CGFloat = 402, s = CGSize(width: w, height: (image.size.height * w / image.size.width).rounded())
        let f = UIGraphicsImageRendererFormat(); f.scale = 1
        let d = UIGraphicsImageRenderer(size: s, format: f).jpegData(withCompressionQuality: 0.6) { _ in image.draw(in: CGRect(origin: .zero, size: s)) }
        try? d.write(to: URL(fileURLWithPath: (ProcessInfo.processInfo.environment["KB_OUT"] ?? "/tmp/kb-out") + "/\(name).jpg"))
    }
    func run(_ way: String, hold: Bool = false, dark: Bool = false) {
        let app = XCUIApplication(); app.launchArguments = ["-way", way] + (dark ? ["-dark"] : [])
        app.launch()
        let keys = app.keyboards.firstMatch
        let up = keys.waitForExistence(timeout: 15)
        Thread.sleep(forTimeInterval: 3)
        let k0 = keys.exists ? keys.frame : .zero
        print("KB \(way) start keyboard=\(up) \(k0)")
        let plus = app.buttons["plus"]
        if hold { plus.press(forDuration: 1.2) } else { plus.tap() }
        Thread.sleep(forTimeInterval: 1.5)
        picture("\(way)-open\(dark ? "-dark" : "")")
        let status = app.staticTexts["status"]
        print("KB \(way) open status: \(status.exists ? status.label : "gone")")
        let k1 = keys.exists ? keys.frame : .zero
        func row(_ i: Int) -> XCUIElement { let a = app.buttons["row\(i)"]; return a.exists ? a : app.buttons["Row \(i)"] }
        for i in 1...4 { let r = row(i); print("KB \(way) row\(i) \(r.exists ? "\(r.frame) hittable=\(r.isHittable)" : "missing")") }
        print("KB \(way) keyboard open=\(k1) same=\(k0 == k1)")
        // The lowest row, pressed at the point furthest down that lies in it: over the keys if it reaches them.
        let r4 = row(4)
        if r4.exists {
            let f = r4.frame, p = CGPoint(x: f.midX, y: f.maxY - 6)
            print("KB \(way) pressing \(p) overKeys=\(k1.contains(p))")
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: p.x, dy: p.y)).tap()
        }
        Thread.sleep(forTimeInterval: 1.5)
        print("KB \(way) after press: \(status.exists ? status.label : "gone") field='\((app.textViews["field"].value as? String) ?? "?")'")
        // Closed: typing goes on at the old cursor.
        if keys.exists { app.typeText("Z") }
        Thread.sleep(forTimeInterval: 0.7)
        print("KB \(way) typed: field='\((app.textViews["field"].value as? String) ?? "?")' keyboard=\(keys.exists ? "\(keys.frame)" : "gone")")
        picture("\(way)-after\(dark ? "-dark" : "")")
        app.terminate()
    }
    func test01Window() { run("window") }
    func test02WindowMax() { run("windowMax") }
    func test03Menu() { run("menu") }
    func test04MenuLong() { run("menuLong") }
    func test05Context() { run("context", hold: true) }
    func test06Popover() { run("popover") }
    func test07PopoverNoArrow() { run("popoverNoArrow") }
    func test08Over() { run("over") }
    func test09AccPresent() { run("accPresent") }
    func test10AccPopover() { run("accPopover") }
    func test11AccChild() { run("accChild") }
    func test12AccWindow() { run("accWindow") }
    func test13AccChain() { run("accChain") }
    func test14Sheet() { run("sheet") }
    func test15Action() { run("action") }
    func test16Edit() { run("edit") }
    func test17AccPresentContext() { run("accPresentContext") }
}
