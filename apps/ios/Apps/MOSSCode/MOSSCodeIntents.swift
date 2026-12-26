import AppIntents
import MossPhoneKit

// What Siri, Spotlight and the Shortcuts app may ask of MOSS Code. Each opens the app where a tap would (`PhoneDoors`); nothing is sent.

struct SessionEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Session"
    static let defaultQuery = SessionQuery()

    let item: DoorItem
    var id: String { item.id }
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(item.name)", subtitle: "\(item.place)") }
}

struct SessionQuery: EntityStringQuery {
    func entities(for identifiers: [SessionEntity.ID]) async throws -> [SessionEntity] {
        DoorList.all().filter { identifiers.contains($0.id) }.map(SessionEntity.init)
    }
    func entities(matching string: String) async throws -> [SessionEntity] { DoorList.matching(string).map(SessionEntity.init) }
    func suggestedEntities() async throws -> [SessionEntity] { DoorList.all().map(SessionEntity.init) }
}

struct NewSession: AppIntent {
    static let title: LocalizedStringResource = "New session"
    static let description = IntentDescription("Opens the start page with your words in the message box. You send them.")
    static let supportedModes: IntentModes = .foreground

    @Parameter(title: "Message") var words: String?

    static var parameterSummary: some ParameterSummary { Summary("New session \(\.$words)") }

    @MainActor func perform() async throws -> some IntentResult {
        PhoneDoors.shared.open(.newSession(words: words?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""))
        return .result()
    }
}

struct OpenSession: OpenIntent {
    static let title: LocalizedStringResource = "Open a session"
    static let description = IntentDescription("Opens a session.")

    @Parameter(title: "Session") var target: SessionEntity

    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$target)") }

    @MainActor func perform() async throws -> some IntentResult {
        PhoneDoors.shared.open(.session(target.item.subject, host: target.item.host))
        return .result()
    }
}

struct MOSSCodeShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: NewSession(), phrases: ["New session in \(.applicationName)", "Start a session in \(.applicationName)"],
                    shortTitle: "New session", systemImageName: "square.and.pencil")
        AppShortcut(intent: OpenSession(), phrases: ["Open \(\.$target) in \(.applicationName)", "Open a session in \(.applicationName)"],
                    shortTitle: "Open a session", systemImageName: "rectangle.stack")
    }
}
