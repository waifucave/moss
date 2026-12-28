import SwiftUI
import UIKit
import WebKit
import XCTest

private enum Marker: Error { case primary, cleanup }
private func cleaned() throws { throw Marker.cleanup }
private func request() async throws {
    try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
        DispatchQueue.main.async { reply.resume(throwing: Marker.primary) }
    }
}

final class ThrowTests: XCTestCase {
    @MainActor func testAControl() async throws { try await request() }

    @MainActor func testBCaughtDuringUnwind() async throws {
        defer { try? cleaned() }
        try await request()
    }

    @MainActor func testCWindow() async throws {
        let w = UIWindow(windowScene: scene)
        defer { w.isHidden = true }
        try await request()
    }

    @MainActor func testDController() async throws { try await example(.controller) }
    @MainActor func testEHosting() async throws { try await example(.hosting) }
    @MainActor func testFPresented() async throws { try await example(.presented) }
    @MainActor func testGWeb() async throws { try await example(.web) }
    @MainActor func testHSheet() async throws { try await example(.sheet) }
    @MainActor func testIWebSheet() async throws { try await example(.webSheet) }
    @MainActor func testJGesture() async throws {
        let recognizer = UITapGestureRecognizer()
        defer { withExtendedLifetime(recognizer) {} }
        try await request()
    }
    @MainActor func testKDirectThrow() async throws {
        defer { try? cleaned() }
        throw Marker.primary
    }
    @MainActor func testLSettledSheet() async throws { try await example(.settled) }
    @MainActor func testMBareView() async throws {
        let view = UIView()
        defer { withExtendedLifetime(view) {} }
        try await request()
    }
    @MainActor func testNReissueAfterTeardown() async throws {
        let result: Result<Void, Error>
        do { try await example(.controller); result = .success(()) }
        catch { result = .failure(error) }
        try result.get()
    }

    @MainActor private var scene: UIWindowScene {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
    }

    private enum Sample: CaseIterable { case controller, hosting, presented, web, sheet, webSheet, settled }
    @MainActor private func example(_ sample: Sample) async throws {
        let previous = scene.keyWindow
        let w = UIWindow(windowScene: scene)
        let root: UIViewController
        switch sample {
        case .controller, .presented, .web: root = UIViewController()
        case .hosting: root = UIHostingController(rootView: Color.clear)
        case .sheet: root = UIHostingController(rootView: Color.clear.sheet(isPresented: .constant(true)) { Text("Sheet") })
        case .webSheet, .settled: root = UIHostingController(rootView: Color.clear.sheet(isPresented: .constant(true)) { NavigationStack { Page() } })
        }
        w.rootViewController = root
        w.makeKeyAndVisible()
        if sample == .presented { root.present(UIViewController(), animated: false) }
        if sample == .web { root.view.addSubview(WKWebView(frame: w.bounds)) }
        defer {
            print("PROBE hiding \(sample) presented=\(root.presentedViewController != nil)")
            w.isHidden = true
            previous?.makeKey()
        }
        // Give the presentation a turn, just as a suspended request does.
        await Task.yield()
        if sample == .settled { try await Task.sleep(for: .seconds(1)) }
        try await request()
    }

    // Separate from the uncaught tests above: during teardown record the throwing type and its frames.
    @MainActor func testZWhichDeinit() async {
        startTrace()
        defer { stopTrace() }
        for sample in Sample.allCases {
            do { try await example(sample); XCTFail("Missing primary error") }
            catch { print("PROBE caught \(sample): \(error)"); XCTAssertTrue(error is Marker) }
        }
    }
}

private struct Page: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { WKWebView() }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
