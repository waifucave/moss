import SwiftUI
import MossPhoneKit
#if MOSS_REAL_ENGINE
import MossEngineCore
#endif

@main
struct MOSSCodeApp: App {
    // The computer's bots may open tabs on this phone: the host serves them, and its sheet opens over the app.
    #if MOSS_REAL_ENGINE
    @UIApplicationDelegateAdaptor(PhonePushDelegate.self) private var pushDelegate
    @Environment(\.scenePhase) private var phase
    #endif
    private let phoneBrowser: PhoneBrowserHost
    private let engine: (any EngineClient)?
    init() {
        let host = PhoneBrowserHost()
        phoneBrowser = host
        #if MOSS_REAL_ENGINE
        // The real engine (project-real.yml): the phone core over the Keychain. Pictures and UI tests still pass a screen
        // or a scenario and run on the fake.
        let client = MossEngine.client(app: .code, phoneBrowser: host.backend)
        engine = client
        PhonePushDelegate.attach(client)
        #else
        engine = nil
        #endif
    }
    var body: some Scene {
        WindowGroup { MossCodeRoot(engine: engine).phoneBrowserSheet(phoneBrowser)
            #if MOSS_REAL_ENGINE
            .onChange(of: phase, initial: true) { _, value in PhonePushDelegate.active(value == .active) }
            #endif
        }
    }
}
