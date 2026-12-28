import MossEngineClient
import MossPhoneKit
import SwiftUI
import UIKit
import WebKit
import XCTest

extension EngineFlowTests {
    /// The same js calls as Android, with a WKWebView in this app's own window. Only the test route is pictured.
    @MainActor
    func browserOnPhone(_ harness: Harness, client: CoreEngineClient, host: PhoneBrowserHost, session: String) async throws {
        func step(_ name: String) async throws {
            do {
                let passed = try await harness.run("phoneBrowser", ["step": name, "session": session])
                XCTAssertEqual(passed as? Bool, true)
                print("IW phone browser \(name) passed")
            } catch {
                // Said here: what XCTest names in the end can be an error of the system's own, from the window going away with the test.
                // How far the tab came tells the system's late start (nothing after "asked for navigate") from a page that broke off or doesn't answer.
                XCTFail("phone browser \(name): \(error); the newest tab: \(host.backend.howFar)")
                throw error
            }
        }
        // A visible second window can still leave WebKit's input and presentation on the
        // original app window. Use the foreground scene and restore its responder on exit.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive })
        let previous = scene.keyWindow
        let window = UIWindow(windowScene: scene)
        let root = UIHostingController(rootView: Color.clear.phoneBrowserSheet(host))
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previous?.makeKey()
        }
        host.start()
        try await eventually("the phone browser has its own interactive window") {
            window.isKeyWindow && root.viewIfLoaded?.window === window && window.bounds.height > 100
        }
        try await step("foreground")
        await client.inFront(false)
        try await step("background")
        await client.inFront(true)
        try await step("open")
        let model = try XCTUnwrap(host.presented)
        let web = try XCTUnwrap(host.backend.webView(for: model.tab.id))
        try await eventually("the sheet finished presenting the tab") {
            window.isKeyWindow && web.window === window && !web.isLoading &&
                web.bounds.height > 100 && model.title == "Harbour walks" &&
                root.presentedViewController?.transitionCoordinator == nil
        }
        try await step("act")
        XCTAssertEqual(web.title, "Harbour walks")
        model.userTouched()
        try await eventually("the person's hold") { await host.backend.isHeld(tab: model.tab.id) }
        try await step("held")
        if Self.app == .moss {
            for style in [UIUserInterfaceStyle.light, .dark] {
                window.overrideUserInterfaceStyle = style
                try await eventually("the sheet and page drew the chosen appearance") {
                    let dark = try? await web.evaluateJavaScript("matchMedia('(prefers-color-scheme: dark)').matches") as? Bool
                    return web.traitCollection.userInterfaceStyle == style && dark == (style == .dark) && web.bounds.height > 100
                }
                window.layoutIfNeeded()
                let page = try await web.takeSnapshot(configuration: nil)
                let format = UIGraphicsImageRendererFormat()
                format.scale = 1
                let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
                    window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                    // The WebKit content layer is rendered out of process.
                    let rect = web.convert(web.bounds, to: window)
                    UIBezierPath(roundedRect: rect, cornerRadius: 10).addClip()
                    page.draw(in: rect)
                }
                let bytes = try XCTUnwrap(image.pngData())
                let encoded = bytes.base64EncodedString()
                let name = "iphone-browser-\(style == .dark ? "dark" : "light").png"
                // The simulator mixes framework messages into its own stdout, even halfway through a line.
                try await harness.run("browserPicture", ["name": name, "png": encoded])
            }
        }
        await model.giveBack()
        try await step("finish")
        try await eventually("the agent closed the tab") { await host.backend.listTabs().isEmpty }

        // Opened and closed again and again at once, while the person sends each sheet away as soon as it is there.
        @MainActor final class Sheets { var seen = 0 }
        let sheets = Sheets()
        let person = Task { @MainActor in
            while !Task.isCancelled {
                if host.presented != nil { sheets.seen += 1; host.presented = nil }
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
        defer { person.cancel() }
        try await step("again")
        XCTAssertGreaterThan(sheets.seen, 1, "the sheet comes again for a new tab")
        try await eventually("nothing is left open") { await host.backend.listTabs().isEmpty }
    }
}
