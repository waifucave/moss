import SwiftUI

struct BotPreferences: View {
    let bot: Bot
    let simulated: Bool
    let onLookSaved: (String, String) -> Void
    @State private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss

    init(bot: Bot, client: any EngineClient, simulated: Bool, onLookSaved: @escaping (String, String) -> Void) {
        self.onLookSaved = onLookSaved
        self.bot = bot
        self.simulated = simulated
        _model = State(initialValue: SettingsModel(client: client, app: .moss))
    }

    var body: some View {
        SettingsScreen(model: model, appName: "MOSS", bot: bot, onLookSaved: onLookSaved, simulatedCamera: simulated,
                       onUnpaired: { dismiss() }, onDone: { dismiss() })
    }
}

/// Remote clients can read the schedule and state. Only the computer can change a routine.
struct BotRoutines: View {
    let bot: Bot
    let client: any EngineClient
    @State private var routines: [PhoneRoutine]?
    @State private var failed = false
    @State private var sending = false
    @State private var sendFailed = false
    let onChat: () -> Void
    @Environment(\.botControls) private var controls

    var body: some View {
        NavigationStack {
            PhoneList {
                if let routines, !routines.isEmpty {
                    Section {
                        ForEach(routines) { routine in
                            HStack(alignment: .center, spacing: 12) {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(Sealed.visible(routine.name)).font(.headline).fadesWhenLong(wrapLines: 2)
                                    Text(state(routine.state)).font(.subheadline).foregroundStyle(Theme.subtle)
                                    ForEach(routine.triggers.indices, id: \.self) { i in
                                        Text(Sealed.visible(routine.triggers[i].summary)).font(.body)
                                    }
                                    if let last = routine.lastRunAt {
                                        let date = Date(timeIntervalSince1970: Double(last) / 1000)
                                        Text("Last run \(date.formatted(date: .abbreviated, time: .shortened))")
                                            .font(.footnote).foregroundStyle(Theme.subtle)
                                    }
                                    if let next = routine.nextRunAt, routine.state == "active" {
                                        let date = Date(timeIntervalSince1970: Double(next) / 1000)
                                        Text("Next run \(date.formatted(date: .abbreviated, time: .shortened))")
                                            .font(.footnote).foregroundStyle(Theme.subtle)
                                    }
                                    if let why = routine.pausedWhy { Text(Sealed.visible(why)).font(.footnote).foregroundStyle(Theme.subtle) }
                                }
                                .accessibilityElement(children: .combine)
                                Spacer(minLength: 0)
                                Menu("Ask \(bot.name)", moss: .chat) {
                                    Button("Ask \(bot.name) to run it now") { ask(routine, pause: false) }
                                    if routine.state == "active" {
                                        Button("Ask \(bot.name) to pause it") { ask(routine, pause: true) }
                                    }
                                }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.bordered)
                                .buttonBorderShape(.circle)
                                .controlSize(.large)
                                .disabled(sending)
                                .accessibilityLabel("Ask \(bot.name) about \(Sealed.visible(routine.name))")
                            }
                        }
                    } header: { FormHeader(bot.name) } footer: {
                        Text("Asking sends a message in this conversation. Edit routines on your computer.").foregroundStyle(Theme.subtle)
                    }
                }
            }
            .overlay {
                if failed {
                    ContentUnavailableView {
                        Label("Couldn’t load routines", moss: .calendar)
                    } actions: { Button("Try again") { Task { await load() } } }
                } else if routines == nil { DaybreakConnecting(loading: "Opening routines", compact: true, retry: { await load() }) }
                else if routines?.isEmpty == true { ContentUnavailableView { Label("No routines", moss: .calendar, size: 48) } }
            }
            .scrollEdgeEffectStyle(.soft, for: .bottom)
            .navigationTitle("Routines")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton(rail: true) { controls?.open() } } }
            .alert("Couldn’t send the request", isPresented: $sendFailed) { Button("OK") {} }
            .task(id: bot.id) { await load() }
            .refreshable { await load() }
        }
        .tint(Theme.accent)
    }

    private func ask(_ routine: PhoneRoutine, pause: Bool) {
        guard !sending, routine.bot == bot.id else { return }
        let name = String(decoding: (try? JSONEncoder().encode(Sealed.visible(routine.name))) ?? Data(), as: UTF8.self)
        guard !name.isEmpty else { return }
        let text = pause ? "Please pause the routine named \(name)." : "Please run the routine named \(name) now."
        sending = true
        Task {
            defer { sending = false }
            do {
                try await client.send(session: bot.mainSession, text: text, clientMessageId: UUID().uuidString)
                onChat()
            } catch { sendFailed = true }
        }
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
