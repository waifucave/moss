import Foundation
import Observation

/// Display metadata only. There is deliberately no field for the answer.
public struct PrivatePrompt: Identifiable, Hashable, Sendable {
    public let id: String
    public let bot: String
    public let name: String
    public let purpose: String
    public let replacing: Bool
    public init(request: String, bot: String, name: String, purpose: String, replacing: Bool) {
        id = request
        self.bot = bot
        self.name = name
        self.purpose = purpose
        self.replacing = replacing
    }
}

public struct PrivateEntryUnavailable: Error, Sendable { public init() {} }

/// Scoped to the same paired environment as CardsModel. Nothing here goes
/// through the message sender, the draft store or the approval answer queue.
@MainActor @Observable
final class PrivateEntries {
    private(set) var prompts: [PrivatePrompt] = []
    private(set) var sending: Set<String> = []
    private(set) var failed: Set<String> = []
    /// The environment was asked over the link there is now, and answered. Until then a card stays, takes what is typed and sends nothing.
    private(set) var reached = false
    /// Only ids. The actual saved blocks come from the conversation, including other devices' saves.
    @ObservationIgnored private var answered: Set<String> = []
    @ObservationIgnored private let client: any EngineClient
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var refresh: Task<Void, Never>?

    init(client: any EngineClient) { self.client = client }

    func reload() {
        refresh?.cancel()
        refresh = Task { [weak self] in await self?.load() }
    }

    func clear() {
        revision += 1
        refresh?.cancel()
        reached = false
        prompts = []
        sending = []
        failed = []
        answered = []
    }

    /// The link is down: nobody says that a request is over, so its card stays.
    func lost() {
        revision += 1
        refresh?.cancel()
        reached = false
    }

    func load() async {
        revision += 1
        let ticket = revision
        let answer = try? await client.secretPending()
        guard ticket == revision, !Task.isCancelled else { return }
        reached = answer != nil
        guard let next = answer else {
            // No answer over a link that stands: nothing else would ask again.
            guard !prompts.isEmpty, await client.connectionState() == .connected, ticket == revision, !Task.isCancelled else { return }
            refresh = Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                await self?.load()
            }
            return
        }
        // The engine can announce removal before the submit response arrives.
        let inFlight = prompts.filter { sending.contains($0.id) }
        prompts = next.filter { !sending.contains($0.id) && !answered.contains($0.id) } + inFlight
        failed.formIntersection(prompts.map(\.id))
    }

    func submit(_ prompt: PrivatePrompt, value: String) async {
        guard reached, prompts.contains(prompt), !sending.contains(prompt.id),
              !value.isEmpty, value.utf16.count <= 8192 else { return }
        sending.insert(prompt.id)
        failed.remove(prompt.id)
        let confirmed = (try? await client.secretSubmit(prompt, value: value)) == true
        guard sending.remove(prompt.id) != nil else { return }
        if confirmed {
            prompts.removeAll { $0.id == prompt.id }
            answered.insert(prompt.id)
        } else {
            failed.insert(prompt.id)
        }
        reload()
    }

    /// "Not now": the bot is told, and the card goes.
    func refuse(_ prompt: PrivatePrompt) async {
        guard reached, prompts.contains(prompt), !sending.contains(prompt.id) else { return }
        sending.insert(prompt.id)
        failed.remove(prompt.id)
        let confirmed = (try? await client.secretRefuse(prompt)) == true
        guard sending.remove(prompt.id) != nil else { return }
        if confirmed {
            answered.insert(prompt.id)
            prompts.removeAll { $0.id == prompt.id }
        } else { failed.insert(prompt.id) }
        reload()
    }
}
