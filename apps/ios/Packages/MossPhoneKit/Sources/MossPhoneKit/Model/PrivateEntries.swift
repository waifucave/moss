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
    private(set) var saved: [String: String] = [:] // bot -> last confirmed request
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
        prompts = []
        sending = []
        failed = []
        saved = [:]
    }

    func load() async {
        revision += 1
        let ticket = revision
        let next = (try? await client.secretPending()) ?? []
        guard ticket == revision, !Task.isCancelled else { return }
        // The engine can announce removal before the submit response arrives.
        let inFlight = prompts.filter { sending.contains($0.id) }
        prompts = next.filter { !sending.contains($0.id) && saved[$0.bot] != $0.id } + inFlight
        failed.formIntersection(prompts.map(\.id))
    }

    func submit(_ prompt: PrivatePrompt, value: String) async {
        guard prompts.contains(prompt), !sending.contains(prompt.id),
              !value.isEmpty, value.utf16.count <= 8192 else { return }
        sending.insert(prompt.id)
        failed.remove(prompt.id)
        let confirmed = (try? await client.secretSubmit(prompt, value: value)) == true
        guard sending.remove(prompt.id) != nil else { return }
        if confirmed {
            prompts.removeAll { $0.id == prompt.id }
            saved[prompt.bot] = prompt.id
        } else {
            failed.insert(prompt.id)
        }
        reload()
    }

    func dismissReceipt(for bot: String) { saved[bot] = nil }
}
