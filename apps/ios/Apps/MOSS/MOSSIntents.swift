import AppIntents
import MossPhoneKit
import UIKit

// What Siri, Spotlight and the Shortcuts app may ask of MOSS. Each goes the way a tap in the app goes (`PhoneAsk`, `PhoneDoors`).

struct BotEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Bot"
    static let defaultQuery = BotQuery()

    let item: DoorItem
    var id: String { item.id }
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(item.name)", subtitle: "\(item.place)") }
}

struct BotQuery: EntityStringQuery {
    func entities(for identifiers: [BotEntity.ID]) async throws -> [BotEntity] {
        DoorList.all().filter { identifiers.contains($0.id) }.map(BotEntity.init)
    }
    func entities(matching string: String) async throws -> [BotEntity] { DoorList.matching(string).map(BotEntity.init) }
    func suggestedEntities() async throws -> [BotEntity] { DoorList.all().map(BotEntity.init) }
}

struct AskBot: AppIntent {
    static let title: LocalizedStringResource = "Ask a bot"
    static let description = IntentDescription("Sends your words to a bot and says its answer when it comes in time.")
    // As in the app: the phone is unlocked.
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Bot", description: "MOSS, if you choose none.") var bot: BotEntity?
    @Parameter(title: "Message", requestValueDialog: "What should I ask?") var words: String

    static var parameterSummary: some ParameterSummary { Summary("Ask \(\.$bot) \(\.$words)") }

    @MainActor func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let (name, outcome) = try await PhoneAsk.ask(bot?.item, words, client: PhoneDoors.shared.client,
                                                     wake: UIApplication.shared.applicationState != .active, agreed: PhoneAsk.agreed)
        let said = outcome.words(name)
        return .result(value: said, dialog: "\(said)")
    }
}

struct OpenBot: OpenIntent {
    static let title: LocalizedStringResource = "Open a bot"
    static let description = IntentDescription("Opens the chat with a bot.")

    @Parameter(title: "Bot") var target: BotEntity

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

    @MainActor func perform() async throws -> some IntentResult {
        PhoneDoors.shared.open(.bot(target.item.subject, host: target.item.host))
        return .result()
    }
}

struct MOSSShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskBot(), phrases: ["Ask \(.applicationName)", "Ask \(\.$bot) in \(.applicationName)", "Send a message with \(.applicationName)"],
                    shortTitle: "Ask a bot", systemImageName: "bubble.left")
        AppShortcut(intent: OpenBot(), phrases: ["Open \(\.$target) in \(.applicationName)", "Open a bot in \(.applicationName)"],
                    shortTitle: "Open a bot", systemImageName: "face.smiling")
    }
}
