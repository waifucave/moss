import SwiftUI

/// Hands the pairing links the system opens to the pairing flow: a universal link from the phone's own Camera (the app's
/// associated domain, `applinks:moss.waifucave.com`) arrives here as a URL, and a Debug build's pictures drive the same
/// call. A link acts only where the in-app scanner would be on screen: once the check "is this phone paired" has answered
/// (at the start, and each time the app comes to the front), and only while it is not. It goes on like a scan then. A phone
/// that is already paired is told to unpair first, so a link can never replace the paired computer; a link reaches no screen
/// other than the pairing one, and what it carries is held in memory and logged nowhere.
struct PairingLinkOpening: ViewModifier {
    let pairing: PairingModel
    let appName: String
    /// The check "is this phone paired" has answered.
    let checked: Bool
    let paired: Bool
    /// The demo: the app under it hears the link.
    var off = false
    @State private var waiting: String?
    @State private var alreadyPaired = false

    func body(content: Content) -> some View {
        if off { content } else { listening(content) }
    }

    private func listening(_ content: Content) -> some View {
        content
            .onOpenURL {
                // (MOSS opening MOSS Code: the app is in front, and that is all. No other link of that kind is read either.)
                if MossCodeApp.isLink($0) { return }
                if $0.isFileURL { PhoneDoors.shared.take($0) } else { hold($0.absoluteString) }
            }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { if let u = $0.webpageURL { hold(u.absoluteString) } }
            .onChange(of: checked) { _, _ in drain() }
            .onChange(of: pairing.restoring) { _, _ in drain() }
            .alert("Already paired", isPresented: $alreadyPaired) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("\(appName) is already paired. To add another environment, open Settings and choose Add an environment.")
            }
    }

    /// Only the newest link matters (a second tap replaces the first).
    private func hold(_ link: String) { waiting = link; drain() }

    private func drain() {
        guard checked, !pairing.restoring, let link = waiting else { return }
        waiting = nil
        if paired { alreadyPaired = true; return }
        Task {
            // The check began again in the meantime: the link waits for it.
            if pairing.restoring { waiting = waiting ?? link; return }
            if await !pairing.opened(link) { alreadyPaired = true }
        }
    }
}

extension View {
    func opensPairingLinks(_ pairing: PairingModel, appName: String, checked: Bool, paired: Bool, off: Bool = false) -> some View {
        modifier(PairingLinkOpening(pairing: pairing, appName: appName, checked: checked, paired: paired, off: off))
    }
}
