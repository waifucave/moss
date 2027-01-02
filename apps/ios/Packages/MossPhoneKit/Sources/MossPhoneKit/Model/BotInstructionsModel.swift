import Foundation
import Observation

/// What a bot should do, on the Instructions tab of its settings: read from the environment, changed here and saved whole.
/// Nothing is written before the text there now has been read, so no words are replaced unseen.
@MainActor @Observable
public final class BotInstructionsModel {
    public var draft = ""
    /// The text the environment holds; nil until it is read.
    public private(set) var saved: String?
    public private(set) var saving = false
    public private(set) var note: String?
    @ObservationIgnored private let bot: String
    @ObservationIgnored private let client: EngineClient

    public init(bot: String, client: EngineClient) { self.bot = bot; self.client = client }

    public var changed: Bool { saved.map { $0 != draft } ?? false }

    public func load() async {
        guard saved == nil else { return }
        do { let text = try await client.host(HostRequest.instructions(bot)); saved = text; draft = text; note = nil }
        catch is CancellationError {}
        catch is HostSettingsNotOffered { note = HostSettingsNotOffered.line }
        catch let e as SettingsRefused { note = e.words }
        catch { note = "Couldn't read them. Try again." }
    }

    /// Whether what is written here is what the environment holds now. A refusal keeps the words.
    @discardableResult public func save() async -> Bool {
        guard changed, !saving else { return !changed }
        saving = true; note = nil; defer { saving = false }
        let text = draft
        do { _ = try await client.host(HostRequest.setInstructions(bot, text)); saved = text; return !changed }
        catch is HostSettingsNotOffered { note = HostSettingsNotOffered.line }
        catch let e as SettingsRefused { note = e.words }
        catch { note = "They weren't saved. Try again." }
        return false
    }
}
