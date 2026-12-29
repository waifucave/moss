import SwiftUI

/// The whole app on the demo's engine, under a line that says what it is and leads out.
struct DemoPhone: View {
    let app: PhoneApp
    /// Only the shops' pictures leave the line out.
    let line: Bool
    let leave: () -> Void
    @State private var engine: DemoEngineClient

    init(app: PhoneApp, line: Bool = true, leave: @escaping () -> Void) {
        self.app = app; self.line = line; self.leave = leave
        _engine = State(initialValue: DemoEngineClient(leave: { Task { @MainActor in leave() } }))
    }

    var body: some View {
        VStack(spacing: 0) {
            if line { DemoLine(leave: leave) }
            if app == .moss { MossRoot(launch: AppLaunch(), engine: engine, demo: true) } else { MossCodeRoot(launch: AppLaunch(), engine: engine, demo: true) }
        }
        .background(Theme.panel.ignoresSafeArea())
        // The demo inside has no way into another one.
        .environment(\.demoDoor, nil)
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
        // (A bot's face stands a little higher than the page it is on.)
        .padding(.horizontal, 20).padding(.bottom, 8)
    }
}
