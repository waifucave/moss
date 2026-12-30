import SwiftUI

/// Before anything can be sent: what a person writes goes to the AI company they chose on their environment. Once per app on a phone; it says yes for this
/// phone only, so it is kept with the app and not with the pairing. The demo sends nothing and doesn't ask.
enum WhereMessagesGo {
    private static let key = "moss.messagesGo.agreed"

    static func agreed(_ store: UserDefaults = .standard) -> Bool { store.bool(forKey: key) }
    static func agree(_ store: UserDefaults = .standard) { store.set(true, forKey: key) }

    /// `keeps`: the app on a real environment. The sample builds ask only for a picture.
    static func asks(_ keeps: Bool) -> Bool {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-messages-go") { return true }
        #endif
        return keeps && !agreed()
    }
}

struct WhereMessagesGoPage: View {
    let app: PhoneApp
    let agreed: () -> Void

    var body: some View {
        DaybreakPage(app: app, phase: .welcome, title: phoneText("Where your messages go"),
                     detail: phoneText("What you write, say or attach goes to your environment. From there it goes to the AI company you chose on it.")) {
            DaybreakAction(title: phoneText("Agree and continue")) { WhereMessagesGo.agree(); agreed() }
            Link("Privacy policy", destination: PhoneRelease.current.privacyPolicy).frame(minHeight: 44)
        }
    }
}

/// The privacy policy's page, in Settings, About.
struct PrivacyPolicyRow: View {
    var body: some View {
        Link(destination: PhoneRelease.current.privacyPolicy) {
            HStack { Text("Privacy policy").foregroundStyle(Color.primary); Spacer(minLength: 8); MossGlyph(.browser, size: 18).foregroundStyle(Theme.subtle) }.contentShape(.rect)
        }
        .accessibilityIdentifier("settings-privacy-policy")
    }
}
