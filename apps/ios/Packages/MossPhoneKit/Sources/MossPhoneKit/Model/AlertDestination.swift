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
}
