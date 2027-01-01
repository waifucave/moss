import CryptoKit
import UIKit
import UserNotifications
import MossEngineClient
import MossPhoneKit
import MossPhoneCore

private actor PushStore: PhonePushBridge {
    static let shared = PushStore()
    private let signing = KeychainItems(service: "moss.phone.push.signing")
    private let items = KeychainItems(service: AlertEnvelope.service, group: AlertEnvelope.group)
    private let languages = KeychainItems(service: AlertEnvelope.languageService, group: AlertEnvelope.group)
    private var language: String?
    private var address: String?
    private var revision = 0

    func prepare() throws {
        let marker = "moss.push.install.v1"
        guard !UserDefaults.standard.bool(forKey: marker) else { return }
        try items.deleteAll()
        try signing.deleteAll()
        UserDefaults.standard.set(true, forKey: marker)
    }

    func setToken(_ token: Data) {
        address = token.map { String(format: "%02x", $0) }.joined()
        revision += 1
    }

    func register(_ link: ConnectionLink, host: String) async {
        guard let link = link as? ConnectionImpl, let address, let env = Bundle.main.object(forInfoDictionaryKey: "MossPushEnvironment") as? String else { return }
        let starting = revision
        do {
            let seed: Data
            if let stored = try signing.load("registration") { seed = stored }
            else {
                seed = Curve25519.Signing.PrivateKey().rawRepresentation
                try signing.save("registration", seed)
            }
            let pair = try await link.c.registerPush(seed: seed, token: address, environment: env)
            guard starting == revision else { return }
            try items.save(pair.kid, JSONEncoder().encode(AlertKey(host: host, key: pair.key)))
            try clear(host: host, keeping: pair.kid)
        } catch { /* No credentials or offline. Retry on the next link. */ }
    }

    func presence(_ link: ConnectionLink, host: String, front: Bool, off: Bool) async {
        let now = await MainActor.run { PhoneLanguage.current }
        if now != language, (try? languages.save("language", Data(now.utf8))) != nil { language = now }
        guard let link = link as? ConnectionImpl, link.state() == .up else { return }
        guard let said = try? await link.c.pushPresence(front: front, off: off) else { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(Int(said.badge))
        if let waits = said.waits { PhonePushDelegate.takeAway(host: host, waits: waits) }
    }

    private func clear(host: String, keeping: String? = nil) throws {
        for name in try items.names() where name != keeping {
            if let data = try items.load(name), try JSONDecoder().decode(AlertKey.self, from: data).host == host {
                try items.delete(name)
            }
        }
    }

    func remove(host: String, last: Bool) async {
        revision += 1
        if last {
            try? items.deleteAll()
            address = nil
            await MainActor.run { UIApplication.shared.unregisterForRemoteNotifications() }
        } else { try? clear(host: host) }
    }
}

@MainActor public final class PhonePushDelegate: PhoneAppDelegate, UNUserNotificationCenterDelegate {
    private static var client: CoreEngineClient?
    private static var pulse: Task<Void, Never>?

    public static func attach(_ client: CoreEngineClient) {
        #if !targetEnvironment(simulator)
        guard AlertEnvelope.group != nil, let env = Bundle.main.object(forInfoDictionaryKey: "MossPushEnvironment") as? String,
              ["sandbox", "production"].contains(env), !AppLaunch.fromProcess().explicit else { return }
        Self.client = client
        Task {
            do { try await PushStore.shared.prepare() } catch { return }
            await client.enablePush(PushStore.shared)
            let events = await client.events()
            if await client.pairedComputer != nil { await authorize() }
            for await event in events {
                if case .hostChanged(let active) = event, active != nil { await authorize() }
            }
        }
        #endif
    }

    private static func authorize() async {
        if (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// The notifications about what doesn't wait any more go: it was answered or read, here or on another device, or it was deleted.
    nonisolated static func takeAway(host: String, waits: [String], done: @escaping @Sendable () -> Void = {}) {
        UNUserNotificationCenter.current().getDeliveredNotifications { all in
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: AlertEnvelope.over(AlertEnvelope.shown(all), host: host, waits: waits))
            done()
        }
    }

    /// The app's number is cleared as it opens; the engine's answer then says what still waits.
    public static func active(_ front: Bool) {
        if front, client != nil { UNUserNotificationCenter.current().setBadgeCount(0) }
        pulse?.cancel()
        pulse = Task {
            repeat {
                await client?.pushPresence(front)
                if !front { break }
                try? await Task.sleep(for: .seconds(10))
            } while !Task.isCancelled
        }
    }

    public func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        Task {
            await PushStore.shared.setToken(token)
            await Self.client?.refreshPush()
        }
    }

    /// A quiet push: something is over. The system has set the number; nothing is shown.
    public func application(_ application: UIApplication, didReceiveRemoteNotification info: [AnyHashable: Any], fetchCompletionHandler done: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let (host, said) = AlertEnvelope.waits(info), let waits = said.waits else { return done(.noData) }
        Self.takeAway(host: host, waits: waits)
        done(.newData)
    }

    nonisolated public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        if let (host, text) = AlertEnvelope.decode(response.notification.request.content.userInfo) {
            Task { @MainActor in AlertDestination.shared.open(host: host, bot: text.bot, session: text.session, card: text.card) }
        }
        done()
    }
}
