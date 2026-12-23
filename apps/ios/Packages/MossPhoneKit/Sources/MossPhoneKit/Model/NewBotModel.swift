import Foundation
import Observation

/// The new-bot sheet: a name, what the bot should do if the person says it, and a model with the computer's default preselected.
@MainActor @Observable
public final class NewBotModel {
    public var name = ""
    /// What the bot should do, in the person's words: its instructions, changed later in its settings.
    public var task = ""
    public var model: String?
    public private(set) var options: NewBotOptions?
    public private(set) var loading = true
    public private(set) var errorText: String?
    public private(set) var creating = false
    @ObservationIgnored private let client: EngineClient

    public init(client: EngineClient) { self.client = client }

    public var canCreate: Bool { !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !creating }

    public func load() async {
        loading = true
        do {
            let o = try await client.newBotOptions()
            options = o
            if model == nil { model = o.defaultModel ?? o.models.first?.id }
            errorText = nil
        } catch { errorText = "Can't reach your environment." }
        loading = false
    }

    /// Makes the bot; returns it so its conversation can open. A refusal leaves the sheet as it was.
    public func create() async -> Bot? {
        guard canCreate else { return nil }
        creating = true; defer { creating = false }
        let words = task.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let b = try await client.createBot(name: name.trimmingCharacters(in: .whitespacesAndNewlines), model: model, instructions: words.isEmpty ? nil : words)
            // The next one starts empty.
            errorText = nil; name = ""; task = ""
            return b
        }
        catch let e as BotCreateRefused { errorText = e.message; return nil }
        catch is MayHaveReached { errorText = "Your environment didn't answer, so the bot may have been made. Check your bots before trying again."; return nil }
        catch { errorText = "The bot wasn't made. Check that your environment is on and try again."; return nil }
    }
}
