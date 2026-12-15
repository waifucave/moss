import SwiftUI
import UIKit
import WebKit

/// The phone's own tab, live and tappable. Plain and neutral, on Apple's own components.
public struct PhoneBrowserSheet: View {
    @Bindable var model: PhoneBrowserModel
    let webView: WKWebView
    @Environment(\.dismiss) private var dismiss

    public init(model: PhoneBrowserModel, webView: WKWebView) { self.model = model; self.webView = webView }

    public var body: some View {
        VStack(spacing: 8) {
            if let host = model.host { Text(host).font(.footnote).foregroundStyle(Theme.subtle).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading) }
            if model.closed {
                Text("The tab was closed.").font(.callout).foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                TabWebView(webView: webView, onTouch: { model.userTouched() })
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityIdentifier("phone-tab")
            }
            if model.held {
                VStack(spacing: 6) {
                    Text(PhoneBrowserModel.holdingWords).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .accessibilityIdentifier("phone-tab-holding-note")
                    Button("Give back") { Task { await model.giveBack() } }
                        .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
                        .accessibilityIdentifier("phone-tab-give-back")
                }
            }
        }
        .padding(.horizontal, 16).padding(.top, 8)
        .navigationTitle(model.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } } }
        .task { model.start() }
        .onDisappear { Task { await model.leave() } }
    }
}

/// The tab's web view, with a recogniser that only hears that a finger went down on it (the page gets the touch as ever).
struct TabWebView: UIViewRepresentable {
    let webView: WKWebView
    var onTouch: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView {
        webView.removeFromSuperview()
        let observer = TouchObserver(target: nil, action: nil)
        let coordinator = context.coordinator
        observer.onTouch = { [weak coordinator] in coordinator?.onTouch() }
        observer.cancelsTouchesInView = false
        observer.delaysTouchesBegan = false
        webView.addGestureRecognizer(observer)
        return webView
    }
    func updateUIView(_ v: WKWebView, context: Context) { context.coordinator.onTouch = onTouch }
    static func dismantleUIView(_ v: WKWebView, coordinator: Coordinator) {
        for g in v.gestureRecognizers ?? [] where g is TouchObserver { v.removeGestureRecognizer(g) }
    }

    final class Coordinator: NSObject {
        var onTouch: () -> Void = {}
    }

    /// Fires on the first touch and then fails, so no other recogniser waits on it.
    final class TouchObserver: UIGestureRecognizer {
        var onTouch: () -> Void = {}
        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            onTouch()
            state = .failed
        }
    }
}
