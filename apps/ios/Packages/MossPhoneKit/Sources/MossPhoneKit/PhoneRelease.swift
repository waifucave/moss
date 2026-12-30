import Foundation

/// What the owner decides for both systems' apps: Resources/phone-release.json, which says what each is. Android reads the same file.
struct PhoneRelease: Decodable, Sendable {
    /// Where a reported answer goes: `https://` takes it from inside the app, `mailto:` opens the mail app; empty: nothing can be reported.
    var reportAddress: String
    let privacyPolicy: URL
    /// The first screen offers "Try a demo".
    let demo: Bool

    static let current: PhoneRelease = {
        let url = Bundle.module.url(forResource: "phone-release", withExtension: "json")!
        var read = try! JSONDecoder().decode(PhoneRelease.self, from: Data(contentsOf: url))
        #if DEBUG
        // Pictures and tests show the report before anybody has decided where it goes.
        if read.reportAddress.isEmpty { read.reportAddress = "https://reports.example/" }
        #endif
        return read
    }()
}
