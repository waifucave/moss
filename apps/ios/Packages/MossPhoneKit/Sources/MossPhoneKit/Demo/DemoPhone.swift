import SwiftUI
import UIKit

/// The whole app on the demo's engine, under a line that says what it is and leads out.
struct DemoPhone: View {
    let app: PhoneApp
    /// Only the shops' pictures leave the line out.
    let line: Bool
    let leave: () -> Void
    @State private var examples = DemoExamples()
    @State private var engine: DemoEngineClient

    init(app: PhoneApp, line: Bool = true, leave: @escaping () -> Void) {
        self.app = app; self.line = line; self.leave = leave
        _engine = State(initialValue: DemoEngineClient(leave: { Task { @MainActor in leave() } }))
        Self.kept?.removePersistentDomain(forName: Self.name)
    }

    /// What a page arranges for itself goes to a place of the demo's own, emptied each time the demo opens and closes.
    static let name = "moss.demo"
    static var kept: UserDefaults? { UserDefaults(suiteName: name) }
    /// The line's height, which the app under it keeps free as if it were the status bar's.
    @State private var top: CGFloat = 52
    @Environment(\.locale) private var locale

    var body: some View {
        ZStack(alignment: .top) {
            // The app's page has the display's own corners: it has the whole screen here too, never a shorter one that would cut its head.
            if line { WithTopRoom(top: top) { root.environment(\.locale, locale) }.ignoresSafeArea() } else { root }
            if line { DemoLine(leave: leave).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { top = $0 } }
        }
        .background(Theme.panel.ignoresSafeArea())
    }

    // (The demo inside has no way into another one.)
    @ViewBuilder private var root: some View {
        Group {
            if app == .moss { MossRoot(launch: AppLaunch(), engine: engine, demo: true) } else { MossCodeRoot(launch: AppLaunch(), engine: engine, demo: true) }
        }
        .environment(\.demoDoor, nil)
        .environment(\.demoExamples, examples)
        .defaultAppStorage(Self.kept ?? .standard)
        .onDisappear { Self.kept?.removePersistentDomain(forName: Self.name) }
    }
}

/// `content` over the whole of its place, with `top` more of its upper edge kept free. (SwiftUI's own inset doesn't reach the bars inside a navigation.)
struct WithTopRoom<Content: View>: UIViewControllerRepresentable {
    let top: CGFloat
    @ViewBuilder let content: () -> Content

    func makeUIViewController(context: Context) -> UIHostingController<Content> {
        let host = UIHostingController(rootView: content())
        host.view.backgroundColor = .clear
        host.additionalSafeAreaInsets.top = top
        return host
    }
    func updateUIViewController(_ host: UIHostingController<Content>, context: Context) {
        host.rootView = content()
        if host.additionalSafeAreaInsets.top != top { host.additionalSafeAreaInsets.top = top }
    }
}

private struct DemoLine: View {
    let leave: () -> Void
    @Environment(\.dynamicTypeSize) private var letters

    var body: some View {
        let row = letters.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 12))
        row {
            Text("Demo. Everything here is made up.").font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("demo-line")
            Button(action: leave) { Text("Leave the demo").font(.footnote.weight(.semibold)).frame(minHeight: 44).contentShape(.rect) }
                .buttonStyle(.plain).accessibilityIdentifier("leave-demo")
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .padding(.horizontal, 20).padding(.bottom, 8)
        // What goes under it fades out, and a bot's face, which stands a little higher than its page, stays whole.
        .background { LinearGradient(stops: [.init(color: Theme.panel, location: 0.84), .init(color: Theme.panel.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom).ignoresSafeArea(edges: .top) }
    }
}
