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

    func presence(_ link: ConnectionLink, front: Bool, off: Bool) async {
        guard let link = link as? ConnectionImpl, link.state() == .up else { return }
        try? await link.c.pushPresence(front: front, off: off)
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

@MainActor public final class PhonePushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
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

    public static func active(_ front: Bool) {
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

    nonisolated public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        if let (host, text) = AlertEnvelope.decode(response.notification.request.content.userInfo) {
            Task { @MainActor in AlertDestination.shared.open(host: host, bot: text.bot, session: text.session) }
        }
        done()
    }
}
