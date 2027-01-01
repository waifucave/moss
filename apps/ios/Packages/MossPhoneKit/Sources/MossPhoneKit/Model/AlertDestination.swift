import Foundation
import Observation

/// Keep a cold-start tap until the paired environment list has been restored.
@MainActor @Observable public final class AlertDestination {
    public static let shared = AlertDestination()
    public struct Route: Identifiable {
        public let id = UUID()
        public let host: String
        public let bot: String?
        public let session: String?
        /// A card that is neither's.
        public let card: String?
    }
    public var route: Route?
    public func open(host: String, bot: String?, session: String?, card: String? = nil) {
        route = Route(host: host, bot: bot, session: session, card: card)
    }

    /// When a root looks at it: as it comes, and again once the link is back.
    struct Look: Equatable { let route: UUID?, connected: Bool }
    func look(_ connection: ConnectionState) -> Look { Look(route: route?.id, connected: connection == .connected) }

    func done(_ one: Route) { if route?.id == one.id { route = nil } }
    private func not(_ one: Route, _ why: String) {
        guard route?.id == one.id else { return }
        route = nil
        PhoneDoors.shared.note = why
    }

    /// The environment it came from, opened. `nil`: it can't be, and the person is told why.
    func host(of one: Route, _ client: any EngineClient, app: PhoneApp) async -> PairedComputer? {
        do { return try await client.selectHost(id: one.host) } catch {
            if !Task.isCancelled { not(one, await HostSwitch.words(for: error, to: one.host, client, app: app)) }
            return nil
        }
    }
    /// What it is about. `nil`: it isn't there any more, which is said, or the environment can't be asked yet: then it is kept and looked at again once the link is back.
    func find<Place: Sendable>(for one: Route, _ client: any EngineClient, gone: String, _ read: @MainActor () async throws -> Place?) async -> Place? {
        do {
            if let place = try await read() { return Task.isCancelled ? nil : place }
            if !Task.isCancelled { not(one, phoneText(gone)) }
        } catch {
            guard !Task.isCancelled, await client.connectionState() == .connected else { return nil }
            not(one, phoneText("Can't reach your environment."))
        }
        return nil
    }
}
