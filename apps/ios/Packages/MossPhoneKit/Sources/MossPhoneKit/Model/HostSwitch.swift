import Foundation

/// Why another environment wasn't opened, as the person is told it. That it isn't paired any more is said only where it isn't.
enum HostSwitch {
    static func words(for error: any Error, to id: String, _ client: any EngineClient, app: PhoneApp) async -> String {
        if let refused = error as? EnvironmentRefused { return refused.words }
        guard let host = await client.hosts().first(where: { $0.id == id }) else { return phoneText("That environment isn't paired with this phone any more.") }
        if let trouble = (error as? EntryNotOpened)?.trouble { return trouble.title(app: app, environment: host.shown) + "\n" + trouble.help(app: app) }
        return phoneText("Couldn't switch environment.")
    }
}
