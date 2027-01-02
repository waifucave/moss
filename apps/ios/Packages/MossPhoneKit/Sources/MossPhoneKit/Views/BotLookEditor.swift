import SwiftUI

enum BotLook {
    static let traits = ["shape", "color", "material", "eyes", "temper"]

    static func updated(_ original: BotFaceSpec?, key: String, value: String) -> BotFaceSpec {
        var face = original ?? BotFaceSpec()
        switch key {
        case "shape": face.shape = value
        case "color": face.color = value
        case "material": face.material = value
        case "eyes": face.eyes = value
        case "temper": face.temper = value
        default: break
        }
        return face
    }
}

/// Controls come from the selected bot's owning environment. Each choice saves
/// only that trait. The draft stays local until the engine confirms the write.
struct BotLookEditor: View {
    let bot: Bot
    /// The look and the name alone; else the bot's settings without them.
    let only: Bool
    let model: SettingsModel
    let onChange: (String, String) -> Void
    let onHelp: (SettingsEntry) -> Void
    let onDone: () -> Void
    @State private var tab = ""
    @State private var instructions: BotInstructionsModel?
    @State private var asking = false
    @State private var archiving = false
    @State private var draft = ""
    @State private var pending: (key: String, value: String)?
    @State private var failure: String?
    @FocusState private var naming: Bool

    private var tabs: [SettingsSectionGroup] { model.botTabs(bot.id).filter { $0.id != "look" } }
    private var shownTab: String { tab.isEmpty || tab == "look" ? builtIns.first?.id ?? "instructions" : tab }
    private var builtIns: [SettingsSectionGroup] { tabs.filter { !$0.id.hasPrefix("plugin:") } }
    private var plugins: [SettingsSectionGroup] { tabs.filter { $0.id.hasPrefix("plugin:") } }
    private func field(_ key: String) -> SettingsEntry? {
        let prefix = "bot:" + bot.id
        guard let entry = model.entry(id: prefix + "." + key), entry.belongs == .bot(bot.id),
              entry.section == prefix, entry.shown(in: .moss) else { return nil }
        return entry
    }
    private func value(_ key: String) -> String? {
        if let pending, pending.key == key { return pending.value }
        return field(key)?.value?.editableText
    }
    private var name: String { value("name") ?? bot.name }
    private var face: BotFaceSpec {
        var current = bot.face ?? BotFaceSpec()
        for key in BotLook.traits {
            if let text = value(key), !text.isEmpty { current = BotLook.updated(current, key: key, value: text) }
        }
        return current
    }
    private var saving: Bool { pending != nil }
    private var changedName: Bool { draft != name }

    var body: some View {
        VStack(spacing: 0) {
            if model.loadedSettings, !only {
                Picker("Bot settings", selection: Binding(get: { shownTab }, set: { tab = $0 })) {
                    ForEach(builtIns) { item in Text(item.title).tag(item.id) }
                    Text("Instructions").tag("instructions")
                    Text("Memory").tag("memory")
                    if tab.hasPrefix("plugin:") { Text("Plugins").tag(tab) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal).padding(.bottom, 8)
            }
            if !only, !plugins.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(plugins) { item in
                            Button(item.title) { tab = item.id }
                                .buttonStyle(.bordered)
                                .accessibilityAddTraits(tab == item.id ? .isSelected : [])
                        }
                    }.padding(.horizontal)
                }.scrollIndicators(.hidden)
            }
            if let failure {
                Text(verbatim: failure).font(.footnote).foregroundStyle(Theme.subtle)
                    .padding(.horizontal).accessibilityIdentifier("look-error")
            }
            if !model.loadedSettings { Spacer(); DaybreakConnecting(loading: phoneText("Opening the bot’s look"), compact: true, retry: { await model.reloadSettings() }); Spacer() }
            else if model.environments.isEmpty, model.waiting != nil, only || (shownTab != "memory" && shownTab != "instructions") {
                Waits(model: model).padding(.horizontal)
                Spacer()
            }
            else if only {
                #if DEBUG
                if let sample = UserDefaults.standard.string(forKey: "materialSheet"),
                   let choices = field("material")?.choices {
                    MaterialSheet(sample: sample, choices: choices)
                } else { look }
                #else
                look
                #endif
            }
            else if shownTab == "instructions", let instructions { BotInstructionsForm(name: name, model: instructions) }
            else if shownTab == "memory" { BotMemoryPage(bot: bot.id, name: name, client: model.client) }
            else if let group = tabs.first(where: { $0.id == shownTab }) {
                CardList {
                    ForEach(group.entries) { entry in
                        SettingEntryRow(model: model, entry: entry, onHelp: { onHelp(entry) })
                    }
                    if group.id == "conversation" {
                        Section {
                            Button(phoneText("Archive")) { archiving = true }
                                .accessibilityIdentifier("archive-bot")
                                .disabled(instructions?.changed == true || model.host.busy.contains("archive:" + bot.id))
                                .confirmationDialog(phoneText("Archive {0}?", name), isPresented: $archiving, titleVisibility: .visible) {
                                    Button(phoneText("Archive")) {
                                        Task { if await model.host.archive(bot) { onDone() } }
                                    }
                                    Button("Cancel", role: .cancel) {}
                                } message: { Text(phoneText("Bring it back with its conversation, memory and routines in Settings.")) }
                            if let note = model.host.notes["archive:" + bot.id] { Text(phoneText(note)).cardNote() }
                        }
                    }
                }
            }
        }
        .background(Color.cardsPage)
        .navigationTitle(only ? phoneText("Customize") : name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    if instructions?.changed == true { asking = true } else { finish() }
                }.disabled(saving || instructions?.saving == true)
                .confirmationDialog(phoneText("Save what {0} should do?", name), isPresented: $asking, titleVisibility: .visible) {
                    Button("Save") { Task { if await instructions?.save() == true { finish() } else { tab = "instructions" } } }
                    Button("Don’t save", role: .destructive) { finish() }
                }
            }
        }
        .interactiveDismissDisabled(saving || changedName || instructions?.changed == true)
        .onAppear {
            draft = name
            if !only, instructions == nil { instructions = model.instructions(of: bot.id) }
            #if DEBUG
            if let page = UserDefaults.standard.string(forKey: "botTab") { tab = page }
            #endif
        }
        .onChange(of: name) { old, new in if draft == old && !naming && failure == nil { draft = new } }
        .onChange(of: model.environments.map(\.computer), initial: true) { _, names in
            if let computer = bot.computer, names.contains(computer) { model.selectedEnvironment = computer }
            else if let owner = model.environments.first(where: { env in env.entries.contains { $0.section == "bot:" + bot.id } }) {
                model.selectedEnvironment = owner.computer
            }
        }
    }

    private var look: some View {
        CardList {
            Section {
                HStack {
                    // (A bot with a character shows its picture here too, as in every place.)
                    Group {
                        if BotPortraits.picture(bot.portrait) != nil { BotPicture(bot: bot, size: 78) }
                        else { BotFaceView(name: name, face: face, mood: .listening, size: 78, tracksScroll: true) }
                    }
                    .padding(.trailing, 10)
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Name").font(.footnote).foregroundStyle(Theme.subtle)
                        TextField("Name", text: $draft)
                            .font(.headline).focused($naming)
                            .accessibilityIdentifier("look-name")
                            .submitLabel(.done).onSubmit { saveName(close: false) }
                            .disabled(field("name").map { !model.canEdit($0) } ?? true)
                    }
                    if changedName {
                        Button(phoneText("Save name"), moss: .check) { saveName(close: false) }
                            .labelStyle(.iconOnly).buttonStyle(.bordered).buttonBorderShape(.circle)
                    }
                }.padding(.vertical, 8)
            }
            if field("shape") == nil {
                Text(model.olderMoss ? phoneText(model.olderMossLine) : model.olderEnvironmentText() ?? model.offlineAsOfText(now: Int64(Date().timeIntervalSince1970 * 1000)) ?? phoneText("No settings available here."))
                    .foregroundStyle(Theme.subtle).cardNote()
            }
            ForEach(BotLook.traits, id: \.self) { key in
                if let entry = field(key), let choices = entry.choices {
                    Section {
                        if key == "shape" || key == "color" || key == "material" {
                            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 5), spacing: 6) {
                                ForEach(choices) { option in swatch(key, option: option) }
                            }
                            .padding(.vertical, 4)
                        } else {
                            let selection = Binding(get: { value(key) ?? "" }, set: { save(key, $0) })
                            Picker(SettingsModel.nameInTab(entry), selection: selection) {
                                ForEach(choices) { option in Text(option.title).tag(option.value.editableText) }
                            }
                            .pickerStyle(.segmented)
                            .accessibilityIdentifier("look-" + key)
                        }
                    } header: { FormHeader(SettingsModel.nameInTab(entry)) }
                    .disabled(!model.canEdit(entry))
                }
            }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        .disabled(saving)
        .accessibilityIdentifier("bot-tab-look")
    }

    private func swatch(_ key: String, option: SettingChoice) -> some View {
        let choice = option.value.editableText
        let selected = value(key) == choice || (key == "color" && CardPalette.customPin(value(key)) == choice)
        return Button {
            save(key, choice)
        } label: {
            ZStack {
                if key == "color" {
                    // The ten faces are one colour in both appearances, the palette's dark value; the neutral one follows.
                    let paint = CardPalette.uiColor(choice)
                    Circle().fill(Color(uiColor: choice == CardPalette.neutral ? paint : paint.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))))
                        .frame(width: 31, height: 31)
                } else {
                    BotFaceView(name: name, face: BotLook.updated(face, key: key, value: choice), size: 32)
                        .environment(\.drawerFacesPaused, true)
                }
                if selected { Circle().strokeBorder(.primary, lineWidth: 2).frame(width: 43, height: 43) }
            }
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(option.title)
        .accessibilityIdentifier("look-" + key + "-" + choice)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func finish() { if changedName { saveName(close: true) } else { onDone() } }

    private func saveName(close: Bool) {
        naming = false
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 80 else {
            draft = name
            failure = phoneText("Use 1 to 80 characters.")
            return
        }
        draft = text
        save("name", text, close: close)
    }

    private func save(_ key: String, _ text: String, close: Bool = false) {
        guard !saving else { return }
        guard text != value(key) else { if close { onDone() }; return }
        pending = (key, text)
        failure = nil
        Task {
            let accepted = await model.saveLook(bot: bot.id, key: key, value: text)
            pending = nil
            if accepted {
                onChange(key, text)
                if close { onDone() }
            } else {
                failure = field(key).flatMap { model.error(for: $0) } ?? phoneText("Couldn’t save. Your previous look is back.")
            }
        }
    }
}

/// The Instructions tab: what the bot should do, as the environment holds it now, edited in place.
private struct BotInstructionsForm: View {
    let name: String
    @Bindable var model: BotInstructionsModel

    var body: some View {
        CardList {
            Section {
                if model.saved != nil {
                    TextField(phoneText("What should {0} do?", name), text: $model.draft, prompt: Text(phoneText("What should {0} do?", name)).foregroundStyle(Theme.subtle), axis: .vertical).lineLimit(6...20).padding(.vertical, 8)
                        .accessibilityLabel(phoneText("What should {0} do?", name)).accessibilityIdentifier("bot-instructions")
                        .disabled(model.saving)
                } else if model.note == nil {
                    DaybreakConnecting(loading: phoneText("Reading the instructions"), compact: true, retry: { await model.load() })
                } else {
                    // What the line under it asks for.
                    Button("Try again") { Task { await model.load() } }.accessibilityIdentifier("bot-instructions-again")
                }
                if model.saved != nil {
                    Button("Save instructions") { Task { await model.save() } }.disabled(!model.changed || model.saving)
                }
            } footer: {
                if let note = model.note { Text(phoneText(note)).foregroundStyle(Theme.subtle).accessibilityIdentifier("bot-instructions-note").cardNote() }
                else if model.saved != nil { Text(phoneText("{0} follows this from the next message.", name)).foregroundStyle(Theme.subtle).cardNote() }
            }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        .task { await model.load() }
    }
}

#if DEBUG
/// Two bodies per phone-width page. Use the same settled instant as the desktop gallery.
private struct MaterialSheet: View {
    let sample: String
    let choices: [SettingChoice]
    /// The neutral bot between two others (`idle-ink`), else two of the four.
    private var neutral: Bool { sample.hasSuffix("-ink") }
    private var mood: String { String(sample.prefix { $0 != "-" }) }
    private var shapes: [String] { neutral ? ["tile", "dome", "drop"] : sample.hasSuffix("-a") ? ["tile", "drop"] : ["dome", "loaf"] }
    private var size: CGFloat { neutral ? 84 : 120 }

    var body: some View {
        VStack(spacing: 6) {
            Text(phoneText("Living bots · {0} · {1} + 24", mood, Int(size))).font(.headline)
            ForEach(choices) { choice in
                HStack(spacing: 6) {
                    Text(choice.title).font(.caption).frame(width: 40, alignment: .leading)
                    ForEach(shapes, id: \.self) { shape in
                        let color = neutral ? ["tile": "coral", "dome": "ink", "drop": "sky"][shape] : ["tile": "coral", "drop": "gold", "dome": "mint", "loaf": "orchid"][shape]
                        let face = BotFaceSpec(shape: shape, color: color, eyes: "round", temper: "steady", material: choice.value.editableText)
                        MaterialSample(name: shape, face: face, mood: mood, size: size)
                        MaterialSample(name: shape, face: face, mood: mood, size: 24)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
    }
}

private struct MaterialSample: View {
    let name: String
    let face: BotFaceSpec
    let mood: String
    let size: CGFloat
    @Environment(\.colorScheme) private var scheme
    @State private var frame: FaceAnimator.Frame?

    var body: some View {
        Canvas { context, bounds in frame?.draw(in: &context, bounds: bounds) }
            .frame(width: size * BotFaceView.canvasScale, height: size * BotFaceView.canvasScale)
            .frame(width: size, height: size)
            .task(id: scheme) {
                let key = UUID().uuidString
                let look = BotFaceView.look(name: name, face: face)
                let animator = FaceAnimator.shared
                var sample: FaceAnimator.Frame?
                for _ in 0..<82 {
                    if Task.isCancelled { break }
                    sample = await animator.frame(key: key, look: look, name: name, face: face, mood: mood,
                                                  size: size, dark: scheme == .dark, dt: 1.0 / 30)
                }
                await animator.drop(key)
                if !Task.isCancelled { frame = sample }
            }
    }
}
#endif
