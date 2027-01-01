import SwiftUI
import UIKit

// Settings, Account: who is signed in on the environment and the way in and out, the guide's steps, its settings file; and beside it the two pages the
// desktop keeps under Coding agent and Plugins: what other coding agents have set up, and which plugin fills a place only one can.

struct AccountTab: View {
    @Bindable var model: SettingsModel
    @Environment(\.scenePhase) private var phase
    private var host: HostSettingsModel { model.host }
    /// The environment whose account this is; "" for the one this phone is with.
    private var environment: String { model.selectedList.map { $0.isSelf ? "" : $0.computer } ?? "" }
    private var row: String { "account:" + environment }
    private var waits: Bool { host.signingIn.contains(environment) }
    var body: some View {
        if host.offers("account") {
            Section {
                if let account = host.accounts[environment] {
                    FadingDetailRow(label: phoneText("Account"), value: account.signedIn ? account.who ?? phoneText("Signed in") : phoneText("Not signed in"))
                    if account.signedIn {
                        PressRow(title: phoneText("Sign out"), disabled: host.busy.contains(row), id: "settings-account-out") { Task { await host.signOut(environment) } }
                    } else {
                        ForEach(HostAccount.Service.allCases) { service in
                            PressRow(title: phoneText(service.button), disabled: host.busy.contains(row), id: "settings-account-\(service.rawValue)") { Task { await host.signIn(service, environment) } }
                        }
                    }
                    if waits { HostNote(text: phoneText("Finish signing in in the browser on {0}.", model.selectedList?.computer ?? phoneText("your environment"))) }
                } else { FadingDetailRow(label: phoneText("Account"), value: "") }
                ReadAgain(words: host.readNotes[row]) { await host.loadAccount(environment) }
                HostNote(text: host.notes[row])
            } footer: {
                if host.accounts[environment]?.signedIn == false { Text(phoneText("Signing in links your environments and phone.")).foregroundStyle(Theme.subtle).cardNote() }
            }
            .task(id: AccountLook(environment: environment, waits: waits, active: phase == .active)) {
                guard phase == .active else { return }
                await host.loadAccount(environment)
                // The sign-in ends in the browser there: read again until it did.
                while waits, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(2))
                    if !Task.isCancelled { await host.loadAccount(environment) }
                }
            }
        }
        if host.offers("settingsFile") || host.offers("account") {
            Section {
                if model.hostHere {
                    PageRow(page: .tab("devices", focus: nil), title: phoneText("Devices"), value: host.devices.isEmpty ? "" : "\(host.devices.count)", id: "settings-account-devices")
                    if model.app == .code { PageRow(page: .usage, title: phoneText("Plan and usage"), id: "settings-account-usage") }
                    if host.offers("account"), model.app == .code { PageRow(page: .setup, title: phoneText("Setup guide"), id: "settings-setup") }
                }
                if host.offers("settingsFile") { PageRow(page: .settingsFile, title: phoneText("Settings file"), id: "settings-file") }
            }
        }
    }
}

extension EnvironmentValues {
    /// Opens the page a new session is begun on, once Settings is closed.
    @Entry var startsSession: (() -> Void)? = nil
}

private struct AccountLook: Hashable { let environment: String, waits: Bool, active: Bool }

/// The first steps on an environment, for somebody who starts with the phone: the desktop's setup guide, each step on the page it has in Settings.
struct SetupPage: View {
    @Bindable var model: SettingsModel
    /// The person is through: back to the sessions.
    let done: () -> Void
    private var steps: [(title: String, line: String, page: SettingsPage, done: Bool)] {
        let chosen = model.entry(id: "model.default").flatMap { $0.value == nil || $0.value == .null ? nil : model.valueText($0) }
        // (A provider that is signed in to, and not by a key, has no row there: a default model says as much.)
        let keys = (model.tabs.first { $0.id == "keys" }?.entries ?? []).filter { $0.knownKind == .secret && $0.set == true }
        let added = !keys.isEmpty || chosen != nil
        return [
            (phoneText("Add a provider"), keys.isEmpty ? phoneText("Whose models answer you. You paste its key once.") : keys.map(\.title).joined(separator: ", "), .provider(nil), added),
            (phoneText("Choose your default model"), chosen ?? phoneText("What a new session starts with."), .choices("model.default"), chosen != nil),
            (phoneText("Make your shard"), phoneText("Your own mark on every device."), .shard, false),
        ]
    }
    var body: some View {
        PageList(title: phoneText("Setup guide")) {
            Section {
                ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                    PageRow(page: step.page, title: "\(i + 1). " + step.title, line: step.line, whole: true, value: step.done ? phoneText("Done") : "", id: "settings-setup-\(i + 1)")
                }
            } footer: {
                Text(phoneText("Keys and sign-ins you add here also work on your other environments.")).foregroundStyle(Theme.subtle).cardNote()
            }
            Section { PressRow(title: phoneText("Start a session"), disabled: !steps[0].done || !steps[1].done, id: "settings-setup-start", press: done) }
        }
        .task { await model.host.loadProviders() }
    }
}

/// The environment's settings file, looked at and changed.
struct SettingsFilePage: View {
    @State private var edit: SettingsFileEdit
    @Environment(\.dismiss) private var dismiss
    @State private var leaving = false
    init(client: EngineClient, environment: String) { _edit = State(initialValue: SettingsFileEdit(client: client, environment: environment)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let said { Text(said).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16).padding(.vertical, 8).accessibilityIdentifier("settings-file-note") }
            if edit.loaded {
                PlainText(text: $edit.text).id(edit.version).overlay(alignment: .top) { if edit.busy { ProgressView().padding(8).allowsHitTesting(false) } }
            } else if edit.problem == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Button("Try again") { Task { await edit.load() } }.buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).padding(.horizontal, 16)
                Spacer()
            }
        }
        .background(Color.cardsPage)
        .navigationTitle(phoneText("Settings file"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(edit.dirty)
        .interactiveDismissDisabled(edit.dirty)
        .toolbar {
            if edit.dirty {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { leaving = true }.accessibilityIdentifier("settings-file-cancel")
                        .confirmationDialog(phoneText("Save your changes to {0}?", phoneText("Settings file")), isPresented: $leaving, titleVisibility: .visible) {
                            Button("Save") { Task { if await edit.save(), !edit.dirty { dismiss() } } }
                            Button("Don’t save", role: .destructive) { dismiss() }
                            Button("Keep editing", role: .cancel) {}
                        }
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { Task { await edit.save() } }.disabled(!edit.maySave).keyboardShortcut("s").accessibilityIdentifier("settings-file-save")
            }
        }
        .alert(phoneText("This file changed since you opened it"), isPresented: $edit.clash) {
            Button("Replace with mine", role: .destructive) { Task { await edit.save(replace: true) } }
            Button("Drop mine and load the new one", role: .destructive) { Task { await edit.load() } }
            Button("Keep editing", role: .cancel) {}
        } message: { Text("Your changes aren’t saved yet.") }
        .task { if !edit.loaded { await edit.load() } }
    }

    private var said: String? {
        switch edit.problem {
        case .unread: return phoneText("The settings file didn't open.")
        case .unsaved: return phoneText("The environment didn’t confirm the save. Your changes are still here.")
        case .tooLong: return phoneText("This text is too long to save here.")
        case .refused(let words): return engineWords(words)
        case .invalid(let why): return phoneText("MOSS can't read this as its settings, so nothing was saved.") + (why.map { " " + $0 } ?? "")
        case nil: return edit.loaded && edit.hidden > 0 ? phoneText("Keys stay on {0}. Leave the dots where they are, or type a new key over them.", edit.environment) : nil
        }
    }
}

/// The system's text view for a file: nothing is corrected or replaced as it is typed, and Command-F finds in it.
private struct PlainText: UIViewRepresentable {
    @Binding var text: String
    func makeCoordinator() -> Writer { Writer($text) }
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.autocorrectionType = .no; view.autocapitalizationType = .none; view.spellCheckingType = .no
        view.smartQuotesType = .no; view.smartDashesType = .no; view.smartInsertDeleteType = .no; view.inlinePredictionType = .no
        view.isFindInteractionEnabled = true
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.backgroundColor = .clear; view.tintColor = .label; view.textColor = .label
        view.textContainerInset = UIEdgeInsets(top: 8, left: 11, bottom: 24, right: 11)
        let size = UIFont.preferredFont(forTextStyle: .footnote).pointSize
        view.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular), maximumPointSize: max(13, size))
        view.adjustsFontForContentSizeCategory = true
        view.text = text
        view.accessibilityLabel = phoneText("File text"); view.accessibilityIdentifier = "settings-file-text"
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {}
    @MainActor final class Writer: NSObject, UITextViewDelegate {
        private let text: Binding<String>
        init(_ text: Binding<String>) { self.text = text }
        func textViewDidChange(_ view: UITextView) { text.wrappedValue = view.text }
    }
}

/// What Claude Code, Codex and OpenCode have set up on the environment. Nothing is read before the press, and only what is ticked is taken.
struct OtherAgentsPage: View {
    @Bindable var model: SettingsModel
    @State private var found: [OtherAgentFound]?
    @Environment(\.settingsOpensAt) private var opensAt
    @State private var ticked: Set<String> = []
    @State private var taken: [String: TakenOver] = [:]
    @State private var busy = false
    @State private var failed = false
    var body: some View {
        PageList(title: phoneText("From other agents")) {
            if let found {
                if found.isEmpty { Text("Nothing found here").foregroundStyle(Theme.subtle) }
                ForEach(found) { agent in
                    Section {
                        ForEach(agent.items) { item in row(item) }
                    } header: { FormHeader(agent.name) } footer: { if let mode = modeLine(agent) { Text(mode).foregroundStyle(Theme.subtle).cardNote() } }
                    if !agent.left.isEmpty {
                        Section {
                            ForEach(Array(agent.left.enumerated()), id: \.offset) { _, left in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(left.kind == "deny" ? phoneText("Refuses: {0}", left.what) : left.kind == "ask" ? phoneText("Asks first: {0}", left.what) : left.what).fixedSize(horizontal: false, vertical: true)
                                    Text(engineWords(left.why)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                                }
                                .padding(.vertical, 6)
                                .accessibilityElement(children: .combine)
                            }
                        } header: { FormHeader(phoneText("Not taken over")) }
                    }
                }
                Section {
                    if found.contains(where: { !$0.items.isEmpty }) {
                        PressRow(title: ticked.isEmpty ? phoneText("Take them over") : phoneText("Take over {0}", ticked.count), disabled: busy || ticked.isEmpty, id: "settings-others-take") { during { try await take() } }
                    }
                    PressRow(title: phoneText("Look again"), disabled: busy, id: "settings-others-look") { during { try await look() } }
                    if failed { HostNote(text: phoneText("That didn't work. Try again.")) }
                }
            } else {
                Section {
                    PressRow(title: phoneText("Look for them"), disabled: busy, id: "settings-others-look") { during { try await look() } }
                    if failed { HostNote(text: phoneText("That didn't work. Try again.")) }
                } footer: {
                    Text(phoneText("Instructions, connectors, read rules, skills, commands and agents you set up in Claude Code, Codex or OpenCode.")
                        + (PhoneWords.current.language == "ja" ? "" : " ") + phoneText("MOSS looks once in these files of yours. You tick what it takes over; nothing changes there.")).foregroundStyle(Theme.subtle).cardNote()
                }
            }
        }
        // A picture asks for what is found.
        .task { if opensAt?.hasSuffix("|look") == true { during { try await look() } } }
    }

    @ViewBuilder private func row(_ item: OtherAgentFound.Item) -> some View {
        let words = [phoneText(OtherAgentFound.kindWords(item.kind)), item.about, item.asksForKey ? phoneText("asks for its key") : nil].compactMap { $0 }.joined(separator: " · ")
        let name = VStack(alignment: .leading, spacing: 2) {
            Text(item.name).foregroundStyle(Color.primary).fixedSize(horizontal: false, vertical: true)
            Text(words).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
        }
        if let said = state(item) {
            VStack(alignment: .leading, spacing: 2) { name; Text(said).font(.footnote).foregroundStyle(Theme.subtle) }
                .padding(.vertical, 6).accessibilityElement(children: .combine)
        } else {
            Toggle(isOn: Binding(get: { ticked.contains(item.id) }, set: { on in if on { ticked.insert(item.id) } else { ticked.remove(item.id) } })) { name.padding(.vertical, 6) }
                .tint(Theme.switchTint).disabled(busy).accessibilityIdentifier("settings-others-\(item.id)")
        }
    }
    /// What became of a row, or that it is here already.
    private func state(_ item: OtherAgentFound.Item) -> String? {
        guard let t = taken[item.id] else { return item.here ? phoneText("Here already") : nil }
        return !t.ok ? t.why.map(engineWords) ?? phoneText("Not taken over") : t.card != nil ? phoneText(HostSettingsModel.cardNote) : phoneText("Taken over")
    }
    private func modeLine(_ agent: OtherAgentFound) -> String? {
        guard let was = agent.mode else { return nil }
        let near = agent.near.flatMap { level in model.entry(id: "computer.level")?.choices?.first { $0.value == .text(level) }?.title }
        return near.map { phoneText("{0} runs at “{1}”. The nearest here is “{2}”; you set it under Approval level.", agent.name, was, phoneText($0)) } ?? phoneText("{0} runs at “{1}”.", agent.name, was)
    }
    private func during(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true; failed = false
        Task {
            defer { busy = false }
            do { try await work() } catch { failed = true }
        }
    }
    private func look() async throws { found = try await model.client.host(.otherAgents); ticked = []; taken = [:] }
    private func take() async throws {
        let done = try await model.client.host(.takeOver(Array(ticked)))
        for t in done { taken[t.id] = t }
        ticked = []
        // The first card comes up over Settings, as after any press that needs one.
        if let card = done.compactMap(\.card).first { model.host.raisedCard = card }
    }
}

/// Under Plugins: a picker for each place that several could fill.
struct OnePicksSection: View {
    @Bindable var model: SettingsModel
    var body: some View {
        if let picks = model.host.onePicks, !picks.isEmpty {
            Section {
                ForEach(picks) { pick in
                    let title = phoneText(pick.title)
                    VStack(alignment: .leading, spacing: 4) {
                        FadingLabeledControl(label: title) {
                            FadingMenuPicker(accessibilityLabel: title, currentTitle: pick.fillers.first { $0.id == pick.active }?.name ?? "",
                                             options: pick.fillers.map { .init(id: $0.id, title: $0.name, selected: $0.id == pick.active) },
                                             onSelect: { id in if let filler = pick.fillers.first(where: { $0.id == id }) { Task { await model.host.choose(filler, for: pick) } } })
                        }
                        HostNote(text: model.host.notes["pick:" + pick.id])
                    }
                }
            } header: { FormHeader(phoneText("One at a time")) }
        }
    }
}
