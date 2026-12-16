import Foundation

public extension PhoneApp {
    /// What the person calls it.
    var displayName: String { self == .moss ? "MOSS" : "MOSS Code" }
}

/// What a scanned or opened text is, for the app that read it. The code the computer shows does not say which phone app it is
/// for (the phone says it in its hello), so the computer's pairing screen asks, and the QR it draws is a link at that app's own path.
public enum PairingInput: Equatable, Sendable {
    /// The pairing code to hand to the engine: exactly what an older computer's QR carries, or what a link carried in its
    /// fragment. The engine's own check of its shape and expiry follows, the same for both.
    case code(String)
    /// A pairing link made for the other phone app: this app does not pair with it, and says which app does.
    case otherApp(PhoneApp)
    /// A web address that is not one of MOSS's pairing links (another host, another path, no code, a garbled one).
    case unreadable
}

/// The pairing link the computer's QR carries, `https://moss.waifucave.com/pair/moss#<code>` (`/pair/code#<code>` for MOSS
/// Code), read the same way whether the in-app scanner saw it or the system opened it from the phone's own Camera. The code
/// is the link's fragment, which no web server ever sees. A text that is not a web address is passed on untouched, so the
/// raw code an older computer shows still works.
///
/// Nothing here pairs, reads the keychain or touches the network: text in, a verdict out.
public enum PairingAddress {
    public static let host = "moss.waifucave.com"
    /// The most a code's fragment may hold (the engine's own limit on a code, with room for the prefix).
    static let longest = 8192 + 64
    private static let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_:=")

    public static func resolve(_ text: String, for app: PhoneApp) -> PairingInput {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = t.lowercased()
        // Anything that is not a web address is the raw code: the engine's check of it decides.
        guard lower.hasPrefix("https:") || lower.hasPrefix("http:") else { return .code(t) }
        guard let c = URLComponents(string: t),
              c.scheme?.lowercased() == "https", c.host?.lowercased() == host,
              c.user == nil, c.password == nil, c.port == nil, c.percentEncodedQuery == nil else { return .unreadable }
        let target: PhoneApp
        switch c.percentEncodedPath {
        case "/pair/moss", "/pair/moss/": target = .moss
        case "/pair/code", "/pair/code/": target = .code
        default: return .unreadable
        }
        if target != app { return .otherApp(target) }
        guard let f = c.percentEncodedFragment, !f.isEmpty, f.count <= longest,
              f.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return .unreadable }
        return .code(f)
    }

    /// A text the SYSTEM handed over as a link (the Camera, another app): only a web address that is one of MOSS's own pairing
    /// links is read. A raw code is never taken this way (it comes only from a scan or a paste inside the app), so another app
    /// cannot hand the pairing screen a code by calling the app's URL door.
    public static func resolveOpened(_ text: String, for app: PhoneApp) -> PairingInput {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard t.hasPrefix("https://") else { return .unreadable }
        return resolve(text, for: app)
    }

    #if DEBUG
    /// A link for pictures and tests on the fake: the fake's own sample code as the fragment.
    public static func sample(for app: PhoneApp) -> String { "https://\(host)/pair/\(app == .moss ? "moss" : "code")#moss-pair:sample" }
    #endif
}
