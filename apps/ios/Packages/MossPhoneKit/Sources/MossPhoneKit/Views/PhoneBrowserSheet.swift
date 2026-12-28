import SwiftUI
import UIKit
import WebKit

/// The phone's own tab, live and tappable. Plain and neutral, on Apple's own components.
public struct PhoneBrowserSheet: View {
    @Bindable var model: PhoneBrowserModel
    let webView: WKWebView
    @State private var icon: String?
    @Environment(\.dismiss) private var dismiss

    public init(model: PhoneBrowserModel, webView: WKWebView) { self.model = model; self.webView = webView }

    public var body: some View {
        VStack(spacing: 8) {
            if let host = model.host {
                HStack {
                    SiteMark(icon: icon)
                    Text(host).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if model.closed {
                Text("The tab was closed.").font(.callout).foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                TabWebView(webView: webView, onTouch: { model.userTouched() })
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityIdentifier("phone-tab")
            }
            if model.held {
                VStack(spacing: 6) {
                    Text(phoneText(PhoneBrowserModel.holdingWords)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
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
        .task(id: model.tab) {
            icon = nil
            guard !model.tab.loading, !model.closed else { return }
            // Read only a declared same-origin icon, in the tab's own isolated
            // web view. Do not send credentials, referrers or follow redirects.
            let script = """
            const link = document.querySelector('link[rel~="icon" i]');
            if (!link || !link.href) return null;
            const url = new URL(link.href);
            if (url.protocol === 'data:') return url.href.length <= 16384 ? url.href : null;
            if (url.origin !== location.origin || url.protocol !== 'https:') return null;
            const response = await fetch(url.href, {credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', mode:'same-origin'});
            if (!response.ok || !response.headers.get('Content-Type')?.startsWith('image/')) return null;
            const reader = response.body.getReader();
            let bytes = '';
            while (true) {
              const {value, done} = await reader.read();
              if (done) break;
              if (bytes.length + value.length > 12200) { await reader.cancel(); return null; }
              bytes += String.fromCharCode(...value);
            }
            return 'data:' + response.headers.get('Content-Type').split(';')[0] + ';base64,' + btoa(bytes);
            """
            let result = await Self.asked(webView, script)
            if !Task.isCancelled { icon = result as? String }
        }
        .onDisappear { Task { await model.leave() } }
    }
}

private extension PhoneBrowserSheet {
    /// The page's answer, waited for no longer than the sheet is there: a page that never answers doesn't keep its web view.
    static func asked(_ web: WKWebView, _ script: String) async -> Any? {
        @MainActor final class Once {
            var waits: CheckedContinuation<Any?, Never>?
            var over = false
            func end(_ value: Any?) { over = true; let was = waits; waits = nil; was?.resume(returning: value) }
        }
        let once = Once()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { k in
                if once.over { k.resume(returning: nil); return }
                once.waits = k
                web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .defaultClient) { once.end(try? $0.get()) }
            }
        } onCancel: { Task { @MainActor in once.end(nil) } }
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
