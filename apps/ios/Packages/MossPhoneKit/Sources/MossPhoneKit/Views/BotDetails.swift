import SwiftUI

struct BotPreferences: View {
    let bot: Bot
    let simulated: Bool
    @State private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss

    init(bot: Bot, client: any EngineClient, simulated: Bool) {
        self.bot = bot
        self.simulated = simulated
        _model = State(initialValue: SettingsModel(client: client, app: .moss))
    }

    var body: some View {
        SettingsScreen(model: model, appName: "MOSS", bot: bot, simulatedCamera: simulated,
                       onUnpaired: { dismiss() }, onDone: { dismiss() })
    }
}

/// Remote clients can read the schedule and state. Only the computer can change a routine.
struct BotRoutines: View {
    let bot: Bot
    let client: any EngineClient
    @State private var routines: [PhoneRoutine]?
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let routines, !routines.isEmpty {
                    Section {
                        ForEach(routines) { routine in
                            VStack(alignment: .leading, spacing: 5) {
                                Text(Sealed.visible(routine.name)).font(.headline).fadesWhenLong(wrapLines: 2)
                                Text(state(routine.state)).font(.subheadline).foregroundStyle(Theme.subtle)
                                ForEach(routine.triggers.indices, id: \.self) { i in
                                    Text(Sealed.visible(routine.triggers[i].summary)).font(.body)
                                }
                                if let next = routine.nextRunAt, routine.state == "active" {
                                    let date = Date(timeIntervalSince1970: Double(next) / 1000)
                                    Text("Next run \(date.formatted(date: .abbreviated, time: .shortened))")
                                        .font(.footnote).foregroundStyle(Theme.subtle)
                                }
                                if let why = routine.pausedWhy { Text(Sealed.visible(why)).font(.footnote).foregroundStyle(Theme.subtle) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    } header: { FormHeader(bot.name) } footer: {
                        Text("Run, pause or edit routines on your computer.").foregroundStyle(Theme.subtle)
                    }
                }
            }
            .overlay {
                if failed {
                    ContentUnavailableView {
                        Label("Couldn’t load routines", systemImage: "calendar")
                    } actions: { Button("Try again") { Task { await load() } } }
                } else if routines == nil { ProgressView("Loading") }
                else if routines?.isEmpty == true { ContentUnavailableView("No routines", systemImage: "calendar") }
            }
            .navigationTitle("Routines")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task(id: bot.id) { await load() }
            .refreshable { await load() }
        }
        .tint(Theme.accent)
    }

    private func state(_ value: String) -> String {
        switch value {
        case "waiting-for-ok": return "Waiting for approval"
        case "bot-removed": return "Bot removed"
        default: return Sealed.visible(value.capitalized)
        }
    }

    private func load() async {
        failed = false
        do {
            let result = try await client.routines(bot: bot.id)
            guard !Task.isCancelled else { return }
            routines = result.filter { $0.bot == bot.id }
        } catch { if !Task.isCancelled { failed = true; routines = nil } }
    }
}
