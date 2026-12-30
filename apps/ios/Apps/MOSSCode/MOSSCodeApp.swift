import SwiftUI
import MossPhoneKit
#if MOSS_REAL_ENGINE
import MossEngineCore
#endif

@main
struct MOSSCodeApp: App {
    #if MOSS_PHONE_PUSH
    @UIApplicationDelegateAdaptor(PhonePushDelegate.self) private var pushDelegate
    @Environment(\.scenePhase) private var phase
    #else
    @UIApplicationDelegateAdaptor(PhoneAppDelegate.self) private var appDelegate
    #endif
    // The computer's bots may open tabs on this phone: the host serves them, and its sheet opens over the app.
    private let phoneBrowser: PhoneBrowserHost
    private let engine: (any EngineClient)?
    init() {
        PhoneOrientation.useTabletWindow()
        // Before any keyboard shows: its window announces itself the first time (the composer's menu stands over the keys).
        KeyboardOverlay.start()
        let host = PhoneBrowserHost()
        phoneBrowser = host
        #if MOSS_REAL_ENGINE
        // The real engine (project-real.yml): the phone core over the Keychain. Pictures and UI tests still pass a screen
        // or a scenario and run on the fake.
        let client = MossEngine.client(app: .code, phoneBrowser: host.backend)
        engine = client
        #if MOSS_PHONE_PUSH
        PhonePushDelegate.attach(client)
        #endif
        #else
        engine = nil
        #endif
        // Siri may start the app without a window: what it asks goes over this client.
        PhoneDoors.shared.client = engine
        PhoneDoors.shared.namesChanged = { MOSSCodeShortcuts.updateAppShortcutParameters() }
    }
    var body: some Scene {
        WindowGroup { MossCodeRoot(engine: engine).offersDemo(.code).phoneBrowserSheet(phoneBrowser).phoneLanguage()
            #if MOSS_PHONE_PUSH
            .onChange(of: phase, initial: true) { _, value in PhonePushDelegate.active(value == .active) }
            #endif
        }
        .commands { CodeKeyCommands() }
        // On an iPad a session can have a window of its own; links and files go to the app's.
        WindowGroup(id: CodeWindows.session, for: String.self) { $session in
            if let session { MossCodeRoot(engine: engine, window: session).phoneLanguage().id(session) }
        }
        .handlesExternalEvents(matching: [])
    }
}
