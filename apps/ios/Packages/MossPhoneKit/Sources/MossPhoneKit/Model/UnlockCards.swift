import Foundation
import Observation

/// What a card that asks to unlock an environment's screen needs to be drawn (`unlock.about`). There is no password in it, and none in the model.
public struct UnlockAbout: Hashable, Sendable {
    public let computer: String
    /// The card has a field for the password.
    public let field: Bool
    /// That environment keeps one: "Always allow" can go with the field left empty.
    public let kept: Bool
    /// What the password is bound and sealed to, for the phone's core.
    public let ask: String
    public let key: String
    /// Whether that answer needs a password typed.
    func asks(for option: CardOption) -> Bool { field && option.kind == .approve && !(kept && option.id == "always") }
    public init(computer: String, field: Bool, kept: Bool = false, ask: String, key: String) { self.computer = computer; self.field = field; self.kept = kept; self.ask = ask; self.key = key }
}

/// The unlock cards on this phone: whether each has a field, and what was wrong with a password that wasn't taken.
@MainActor @Observable
final class UnlockCards {
    static let row = "opensky:unlock-screen"
    static func asks(_ card: Card) -> Bool { card.accessRow == row }

    private(set) var about: [String: UnlockAbout] = [:]
    private(set) var said: [String: String] = [:]
    /// Read, whatever the answer was: until then its Unlock waits.
    private(set) var read: Set<String> = []
    @ObservationIgnored private var asking: Set<String> = []
    @ObservationIgnored private let client: any EngineClient
    init(client: any EngineClient) { self.client = client }

    func want(_ card: Card) async {
        guard Self.asks(card), !read.contains(card.id), asking.insert(card.id).inserted else { return }
        defer { asking.remove(card.id) }
        let found = try? await client.unlockAbout(card: card.id)
        guard !Task.isCancelled else { return }
        about[card.id] = found
        read.insert(card.id)
    }

    /// The typed password, sealed to that environment, before the card's own answer. True: it was right, and the answer may go.
    func enter(_ password: String, for card: Card) async -> Bool {
        guard let about = about[card.id] else { return false }
        said[card.id] = nil
        do {
            guard let why = try await client.unlockEnter(card: card.id, about: about, password: password) else { return true }
            said[card.id] = why
        } catch { said[card.id] = "The password couldn’t be sent. Try again." }
        return false
    }

    func keepOnly(_ cards: Set<String>) {
        about = about.filter { cards.contains($0.key) }; said = said.filter { cards.contains($0.key) }; read.formIntersection(cards)
    }
}
