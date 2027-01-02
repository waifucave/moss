import SwiftUI

/// Whether the demo is open. The first screen has the way in only where one of these stands.
@MainActor @Observable final class DemoDoor {
    private(set) var visit: DemoEngineClient?
    var isOpen: Bool {
        get { visit != nil }
        set {
            guard newValue != isOpen else { return }
            DemoPhone.kept?.removePersistentDomain(forName: DemoPhone.name)
            if newValue {
                visit = DemoEngineClient(leave: { [weak self] in Task { @MainActor in self?.isOpen = false } })
            } else if let ending = visit {
                visit = nil
                Task { await ending.endVisit() }
            }
        }
    }
}

extension EnvironmentValues {
    @Entry var demoDoor: DemoDoor? = nil
}

/// "Try a demo", small, at the foot of the first screen: below everything on it and never over it.
struct DemoLink: View {
    @Environment(\.demoDoor) private var door

    var body: some View {
        if let door {
            Button { door.isOpen = true } label: {
                Text("Try a demo").font(.footnote).foregroundStyle(Theme.subtle).underline()
                    .padding(.horizontal, 24).frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("try-demo")
        }
    }
}

public extension View {
    /// The app with the demo's way in, where phone-release.json offers one. The demo lies over the app, which stays as it is: unpaired, and hearing a pairing
    /// link, which closes the demo (`PairingScreen`).
    func offersDemo(_ app: PhoneApp) -> some View { modifier(OffersDemo(app: app)) }
}

private struct OffersDemo: ViewModifier {
    let app: PhoneApp
    @State private var door = DemoDoor()
    private static var offered: Bool {
        #if DEBUG
        // A row sees the first screen as it is with the switch off.
        if ProcessInfo.processInfo.arguments.contains("-demo-off") { return false }
        #endif
        return PhoneRelease.current.demo
    }

    func body(content: Content) -> some View {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-shop-pictures") { DemoPhone(app: app, line: false, engine: DemoEngineClient()) {} } else { offered(content) }
        #else
        offered(content)
        #endif
    }

    @ViewBuilder private func offered(_ content: Content) -> some View {
        if Self.offered {
            content.environment(\.demoDoor, door)
                .fullScreenCover(isPresented: $door.isOpen) {
                    if let visit = door.visit { DemoPhone(app: app, engine: visit) { door.isOpen = false } }
                }
        } else { content }
    }
}
