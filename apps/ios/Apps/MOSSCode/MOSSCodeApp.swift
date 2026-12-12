import SwiftUI
import MossPhoneKit
#if MOSS_REAL_ENGINE
import MossEngineCore
#endif

@main
struct MOSSCodeApp: App {
    // The computer's bots may open tabs on this phone: the host serves them, and its sheet opens over the app.
    private let phoneBrowser: PhoneBrowserHost
    private let engine: (any EngineClient)?
    init() {
        let host = PhoneBrowserHost()
        phoneBrowser = host
        #if MOSS_REAL_ENGINE
        // The real engine (project-real.yml): the phone core over the Keychain. Pictures and UI tests still pass a screen
        // or a scenario and run on the fake.
        engine = MossEngine.client(app: .code, phoneBrowser: host.backend)
        #else
        engine = nil
        #endif
    }
    var body: some Scene {
        WindowGroup { MossCodeRoot(engine: engine).phoneBrowserSheet(phoneBrowser) }
    }
}
