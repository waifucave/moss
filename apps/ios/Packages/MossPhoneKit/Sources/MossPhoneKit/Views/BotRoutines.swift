import SwiftUI

/// Every bot's routines, a card for each bot: when each runs and how it stands, and what the person does with it.
struct BotRoutines: View {
    /// The bot whose conversation is open.
    let bot: Bot
    let client: any EngineClient
    /// The app's pending cards, for a service that is connected from a routine's form.
    let cards: CardsModel?
    let onChat: () -> Void
    /// In the strip beside the page, which has the name and the buttons itself.
    let plain: Bool
    /// With a navigation stack of its own; none where the page it is on has one.
    let own: Bool
    @State private var models: [RoutinesModel]?
    @State private var failed = false
    @State private var editing: RoutineEditModel?
    /// One that goes, once the person says yes.
    @State private var going: PhoneRoutine?
    @Environment(\.settingsOpensAt) private var opensAt

    init(bot: Bot, client: any EngineClient, cards: CardsModel? = nil, plain: Bool = false, own: Bool = true, onChat: @escaping () -> Void) {
        self.bot = bot; self.client = client; self.cards = cards; self.onChat = onChat; self.plain = plain; self.own = own
    }

    /// Which of them are shown, by how they stand.
    private enum Shown: String, CaseIterable { case all = "All", active = "Active", paused = "Paused", done = "Completed" }
    @State private var shown = Shown.all
    @State private var words = ""
    @FocusState private var typing: Bool
    private var looked: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// A bot's own name finds all of its routines.
    private func finds(_ r: PhoneRoutine, _ bot: Bot) -> Bool {
        looked.isEmpty || bot.name.localizedStandardContains(looked) || r.name.localizedStandardContains(looked) || r.triggers.contains { $0.words.localizedStandardContains(looked) }
    }
    private func stands(_ r: PhoneRoutine) -> Shown { r.didntRun ? .done : r.state == "paused" ? .paused : ["active", "waiting-for-ok"].contains(r.state) ? .active : .done }

    var body: some View {
        if own { NavigationStack { page }.tint(Theme.accent) } else { page }
    }
    private var page: some View {
        let all = models ?? [], any = all.contains { $0.routines?.isEmpty == false }
        let cards = all.map { m in (model: m, rows: (m.routines ?? []).filter { (plain || shown == .all || stands($0) == shown) && finds($0, m.bot) }) }.filter { !$0.rows.isEmpty || ((plain || shown == .all) && (looked.isEmpty || $0.model.bot.name.localizedStandardContains(looked))) }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if any, !plain { PageTabs(items: Shown.allCases.map { ($0, phoneText($0.rawValue)) }, picked: $shown).padding(.top, 6) }
                ForEach(cards, id: \.model.bot.id) { card($0.model, $0.rows) }
                if !all.isEmpty, cards.isEmpty { EmptyLine(!looked.isEmpty ? phoneText("Nothing found.") : shown == .active ? phoneText("None is active.") : shown == .paused ? phoneText("None is paused.") : phoneText("None is completed.")).padding(.top, 40) }
                if plain, models?.isEmpty == true, !failed { SideNone(more: phoneText("Ask a bot to do something every day or every week.")) }
            }
            .frame(maxWidth: plain ? .infinity : ReadingColumn.width).frame(maxWidth: .infinity)
            .padding(.top, plain ? 8 : 0).padding(.bottom, 24).padding(.horizontal, plain ? 0 : 20)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .overlay {
            if failed {
                ContentUnavailableView {
                    Label(phoneText("Couldn’t load routines"), moss: .calendar)
                } actions: { Button("Try again") { Task { await load() } } }
            } else if models == nil { DaybreakConnecting(loading: phoneText("Opening routines"), compact: true, retry: { await load() }) }
            else if all.isEmpty, !plain { EmptyLine(phoneText("Ask a bot to do something every day or every week.")) }
        }
        .background { if !plain { Color.cardsPage.ignoresSafeArea() } }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .safeAreaBar(edge: .bottom, spacing: 0) {
            if !all.isEmpty {
                let search = PageSearch(words: $words, prompt: phoneText("Search routines"), id: "routines-search", typing: $typing)
                if plain { search.padding(.bottom, 16) } else { PhoneBar { search.padding(.horizontal, 22).padding(.vertical, 8).frame(maxWidth: ReadingColumn.width) } }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Routines")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(plain ? .hidden : .automatic, for: .navigationBar)
        .containerBackground(plain ? Color.clear : Color.cardsPage, for: .navigation)
        .task { await load(); await opens() }
        .refreshable { await load() }
        .confirmationDialog(going.map { phoneText("Remove “{0}”?", Sealed.visible($0.name)) } ?? "", isPresented: Binding(get: { going != nil }, set: { if !$0 { going = nil } }), titleVisibility: .visible, presenting: going) { r in
            Button("Remove", role: .destructive) { Task { await models?.first { $0.bot.id == r.bot }?.remove(r) } }
        } message: { _ in Text(RoutineEditor.goes) }
        .sheet(item: $editing) { editor($0) }
    }
    private func editor(_ e: RoutineEditModel) -> some View {
        RoutineEditor(model: e, bot: models?.first { $0.bot.id == e.routine.bot }?.bot ?? bot, client: client, cards: cards, onNow: { act in
            let r = e.routine, list = models?.first { $0.bot.id == r.bot }
            editing = nil
            Task { switch act { case .run: await list?.run(r); case .pause: await list?.pause(r, true); case .resume: await list?.pause(r, false); case .remove: await list?.remove(r) } }
        }) { editing = nil }
    }
    /// For pictures and tests: the form the app opens at.
    private func opens() async {
        if let opensAt, opensAt.hasPrefix("routine-edit"), editing == nil, let m = models?.first(where: { $0.bot.id == bot.id }),
           let one = m.routines?.first(where: { opensAt.hasSuffix(":" + $0.id) }) ?? m.routines?.first { editing = RoutineEditModel(one, in: m) }
        #if DEBUG
        // For a picture: a change that is still checked, and one that was refused.
        if let opensAt, let e = editing, let typed = opensAt.hasPrefix("routine-edit-asks") ? ("words", "parcel") : opensAt.hasPrefix("routine-edit-refused") ? ("in", "Anna") : nil {
            while e.loaded == nil, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
            e.values[typed.0] = typed.1
            _ = await e.save()
        }
        #endif
        if let opensAt, opensAt.hasPrefix("routine-new"), editing == nil, let m = models?.first(where: { $0.bot.id == bot.id }) {
            let e = RoutineEditModel(newIn: m)
            editing = e
            #if DEBUG
            // For a picture: one that something else starts (`routine-new:page`), as far as it is filled in; `-refused` and `-asks` press Create, `-connect` Connect.
            let part = opensAt.split(separator: ":").map(String.init)
            if part.count == 2 {
                while e.starts.isEmpty, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
                e.name = "Morning mail"; e.instructions = "Tell me what it is about."
                e.start(by: part[1])
                if part[1] == "page" { e.values = ["url": "https://example.com/tickets", "browser": "bot"] }
                if part[1] == "slack" { e.values = ["in": part[0] == "routine-new-refused" ? "Anna" : "Anna Example"] }
                if ["routine-new-refused", "routine-new-asks"].contains(part[0]) { _ = await e.save() }
            }
            #endif
        }
    }

    /// The bots as the person has them beside the chat; one that is there already keeps its rows while they are read again.
    private func load() async {
        failed = false
        async let summaries = try? client.botSummaries(), order = try? client.botOrder()
        guard let all = try? await client.bots() else { failed = models == nil; return }
        let said = await summaries ?? [], now = (await order ?? nil ?? BotOrder()).arrange(all.map { b in BotRow(bot: b, summary: said.first { $0.id == b.id }) })
        let bots = (now.pinned + now.others).map(\.bot)
        let next = bots.map { b in models?.first { $0.bot == b } ?? RoutinesModel(bot: b, client: client) }
        await withTaskGroup(of: Void.self) { all in for m in next { all.addTask { await m.load() } } }
        guard !Task.isCancelled else { return }
        failed = !next.isEmpty && next.allSatisfy(\.failed)
        models = next
    }

    private func card(_ model: RoutinesModel, _ rows: [PhoneRoutine]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous), bot = model.bot
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                BotFaceView(name: bot.name, face: bot.face, mood: (bot.state ?? .idle).faceMood, size: 28).frame(width: 32)
                Text(bot.name).font(.body.weight(.semibold)).fadesWhenLong(wrapLines: nil).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button { editing = RoutineEditModel(newIn: model) } label: { MossGlyph(.plus, size: 22).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44).contentShape(.rect) }
                    .buttonStyle(.plain).hoverEffect(.highlight).accessibilityLabel(phoneText("New routine for {0}", bot.name)).accessibilityIdentifier("routine-new-\(bot.id)")
            }
            .padding(.leading, 14).padding(.trailing, 4).padding(.top, 6)
            ForEach(rows) { r in
                row(r, model)
                if r.id != rows.last?.id { BubbleRim.colour.frame(height: 1).padding(.leading, 58) }
            }
            if let why = model.notMade { Text(verbatim: why).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).padding(.leading, 58).padding(.trailing, 14).padding(.vertical, 6).accessibilityIdentifier("routine-not-made") }
            if let away = model.away { Text(away).font(.footnote).foregroundStyle(Theme.subtle).padding(.leading, 58).padding(.trailing, 14).padding(.vertical, 6).accessibilityIdentifier("routines-away") }
        }
        .padding(.bottom, 6)
        .background(plain ? Color(uiColor: .secondarySystemGroupedBackground) : Theme.botBubble, in: shape).clipShape(shape).cardRim(24)
    }

    private func row(_ r: PhoneRoutine, _ model: RoutinesModel) -> some View {
        let bot = model.bot, on = r.state == "active"
        return HStack(spacing: 12) {
            MossGlyph(r.state == "paused" && !r.didntRun ? .pause : r.schedule != nil ? .clock : .bolt, size: 22).foregroundStyle(Color.primary).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(Sealed.visible(r.name)).font(plain ? .subheadline : .body).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: nil)
                let said = [r.triggers.map { Sealed.visible($0.type == "schedule" ? RoutineSchedule($0.summary).words(locale: PhoneWords.current.locale, zone: r.zone) : $0.words) }.joined(separator: ", "), r.zoneWords ?? ""] + (on || r.didntRun ? [] : [state(r.state)])
                // Where the two don't fit side by side the state stands on a line of its own: none begins with the dot between them.
                ViewThatFits(in: .horizontal) {
                    Text(said.filter { !$0.isEmpty }.joined(separator: " · ")).fixedSize()
                    VStack(alignment: .leading, spacing: 2) { ForEach(said.filter { !$0.isEmpty }, id: \.self) { Text($0) } }
                }
                .font(.footnote).foregroundStyle(Theme.subtle)
                if let made = r.madeWords { Text(made).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("routine-made-\(r.id)") }
                if let did = r.lately { Text(phoneText("{0} of {1} runs brought something", did.brought, did.runs)).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("routine-lately-\(r.id)") }
                if let why = r.pausedWhy { Text(Sealed.visible(why)).font(.footnote).foregroundStyle(Theme.subtle) }
                if let note = model.notes[r.id] { Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("routine-note-\(r.id)") }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { if r.editable, !model.asks, model.busy != r.id { editing = RoutineEditModel(r, in: model) } }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(r.editable && !model.asks ? .isButton : [])
            // Its room is the label's own: the button and what the system draws in it are then one element with one name.
            let sign = MossGlyph(.edit, size: 22).foregroundStyle(Theme.subtle).dynamicTypeSize(...ComposerMetrics.iconCap).frame(width: 44, height: 44).contentShape(.rect)
            if !model.asks, r.state == "duplicate", bot.id != self.bot.id { EmptyView() } else if model.asks || !r.editable {
                // An older MOSS changes none from here, and a copy can't be changed: its bot is asked.
                Menu {
                    if model.asks {
                        Button(phoneText("Ask {0} to run it now", bot.name)) { ask(r, "run", model) }
                        if on { Button(phoneText("Ask {0} to pause it", bot.name)) { ask(r, "pause", model) } }
                        if r.state == "paused" { Button(phoneText("Ask {0} to resume it", bot.name)) { ask(r, "resume", model) } }
                        Button(phoneText("Ask {0} to remove it", bot.name)) { ask(r, "remove", model) }
                    } else {
                        if bot.id == self.bot.id { Button(phoneText("Ask {0} about it", bot.name)) { onChat() } }
                        if r.state != "duplicate" { Button("Remove", role: .destructive) { going = r } }
                    }
                } label: { sign }
                    .buttonStyle(.plain).disabled(model.busy != nil).accessibilityLabel(phoneText("Options for {0}", Sealed.visible(r.name)))
            } else {
                Button { editing = RoutineEditModel(r, in: model) } label: { sign }
                    .buttonStyle(.plain).hoverEffect(.highlight).disabled(model.busy != nil).accessibilityLabel(phoneText("Edit {0}", Sealed.visible(r.name))).accessibilityIdentifier("routine-edit-\(r.id)")
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.leading, 14).padding(.trailing, 4).padding(.vertical, 8).frame(minHeight: 60)
    }

    /// The open bot is asked in the conversation behind this page; another one's row says that it was asked.
    private func ask(_ r: PhoneRoutine, _ what: String, _ model: RoutinesModel) { Task { if await model.ask(r, what), model.bot.id == bot.id { onChat() } } }
    private func moment(_ ms: Int64) -> String { Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .abbreviated, time: .shortened) }
    private func state(_ value: String) -> String {
        switch value {
        case "active": return phoneText("On")
        case "waiting-for-ok": return phoneText("Waiting for approval")
        case "bot-removed": return phoneText("Bot removed")
        case "duplicate": return phoneText("A copy of another routine")
        default: return phoneText(Sealed.visible(value.capitalized))
        }
    }
}

/// A routine's name, when it runs and what it does.
struct RoutineEditor: View {
    @Bindable var model: RoutineEditModel
    @Environment(\.dynamicTypeSize) private var letters
    let bot: Bot
    let client: any EngineClient
    let cards: CardsModel?
    /// The page a service is connected on, over the form: what was typed stays under it.
    @State private var setUp: SetUpPlace?
    @Environment(\.settingsOpensAt) private var opensAt
    /// What is done with the routine as it stands; the sheet closes for it.
    enum Now { case run, pause, resume, remove }
    var onNow: ((Now) -> Void)?
    static var goes: String { phoneText("It doesn’t run any more. What its runs did stays.") }
    @State private var asking = false
    @ScaledMetric(relativeTo: .subheadline) private var letter: CGFloat = 15
    /// How wide the row of days is.
    @State private var week: CGFloat = 0
    /// Which of the trigger's fields is written in.
    @FocusState private var writing: String?
    let onDone: () -> Void

    var body: some View {
        NavigationStack {
            ScrollViewReader { page in CardList {
                if model.loaded == nil {
                    if let why = model.why { note(phoneText(why)); Button("Try again") { Task { await model.load() } } }
                    else { DaybreakConnecting(loading: phoneText("Opening the routine"), compact: true, retry: { await model.load() }) }
                } else {
                    Section {
                        TextField("Name", text: $model.name, axis: letters.isAccessibilitySize ? .vertical : .horizontal)
                            .modifier(FadesInField(words: model.name, wraps: letters.isAccessibilitySize))
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("routine-name").disabled(model.checking)
                    } header: { FormHeader(model.isNew ? phoneText("New for {0}", bot.name) : phoneText("Name")) }
                    if let hook = model.webhook { address(hook.url) }
                    whatStarts
                    Section {
                        TextField("What it does", text: $model.instructions, axis: .vertical).lineLimit(4...).padding(.vertical, 8).accessibilityIdentifier("routine-instructions").disabled(model.checking)
                    } header: { FormHeader(phoneText("What it does")) }
                    if model.thread != nil { whereItRuns.disabled(model.checking) }
                    if !model.isNew, let onNow {
                        // (One whose only time passed without a run has nothing to resume: another time starts it.)
                        if !model.routine.didntRun { now(onNow) }
                        remove(onNow)
                    }
                    if let why = model.why, model.trigger == nil { note(why) }
                }
            }
            // Save stands over the page: what it comes to is brought into sight, wherever the page is.
            .onChange(of: model.checking || model.why != nil) { _, says in if says, model.trigger != nil { withAnimation { page.scrollTo("routine-says", anchor: .center) } } }
            }
            .tint(Theme.accent)
            .navigationTitle(model.isNew ? phoneText("New routine") : phoneText("Edit routine"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    let title = model.checking ? phoneText("Close") : phoneText("Cancel")
                    Button(action: onDone) { actionLabel(title, .close) }
                        .buttonStyle(BarButtonStyle()).accessibilityLabel(title)
                }
                .sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .confirmationAction) {
                    let title = model.isNew ? phoneText("Create") : phoneText("Save")
                    Button { Task { if await model.save() { onDone() } } } label: { actionLabel(title, .check) }
                        .buttonStyle(BarButtonStyle(main: true)).accessibilityLabel(title).disabled(!model.canSave)
                }
                .sharedBackgroundVisibility(.hidden)
            }
            .task { await model.load() }
            // Connecting ends outside the form: on the service's page here, or at the environment.
            .task(id: model.connect != nil) {
                #if DEBUG
                if model.connect != nil, opensAt?.hasPrefix("routine-new-connect") == true { setUp = await model.connectPlace() }
                #endif
                while model.connect != nil, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(4))
                    await model.look()
                }
            }
        }
        .sheet(item: $setUp, onDismiss: { Task { await model.look() } }) { SetUpThereSheet(client: client, app: .moss, place: $0, cards: cards, onDone: { setUp = nil }) }
        .interactiveDismissDisabled(model.loaded != nil && !model.patch.isEmpty && !model.checking)
        .onDisappear { model.close() }
        .presentationDetents([.large])
    }

    /// The system bar cannot grow with the text. Keep the spoken action on the button at every size.
    @ViewBuilder private func actionLabel(_ title: String, _ icon: MossIcon) -> some View {
        if letters.isAccessibilitySize { MossGlyph(icon, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap) }
        else { Text(verbatim: title) }
    }

    /// Not while something changed isn't saved: it would be lost.
    private func now(_ act: @escaping (Now) -> Void) -> some View {
        Section {
            if model.routine.state == "active" { Button { act(.run) } label: { step(phoneText("Run now"), .play) }.accessibilityIdentifier("routine-run") }
            if model.routine.state == "paused" { Button { act(.resume) } label: { step(phoneText("Resume"), .play) }.accessibilityIdentifier("routine-resume") }
            else { Button { act(.pause) } label: { step(phoneText("Pause"), .pause) }.accessibilityIdentifier("routine-pause") }
        }
        .disabled(!model.patch.isEmpty || model.saving)
    }
    private func remove(_ act: @escaping (Now) -> Void) -> some View {
        Section {
            Button("Remove", role: .destructive) { asking = true }.disabled(model.saving).accessibilityIdentifier("routine-remove")
                .confirmationDialog(phoneText("Remove “{0}”?", Sealed.visible(model.routine.name)), isPresented: $asking, titleVisibility: .visible) { Button("Remove", role: .destructive) { act(.remove) } } message: { Text(Self.goes) }
        }
    }
    private func step(_ words: String, _ icon: MossIcon) -> some View {
        HStack(spacing: 12) { MossGlyph(icon, size: 20); Text(words) }.foregroundStyle(model.patch.isEmpty ? Color.primary : Theme.subtle)
    }

    /// What a plugin's trigger waits for: its fields under its title, as the plugin names them, and under them what came of a change.
    private func starts(_ t: RoutineTrigger) -> some View {
        Section { fields(t) } header: { FormHeader(phoneText(Sealed.visible(t.title))) } footer: { says(t.note.map { phoneText(Sealed.visible($0)) }) }
    }
    @ViewBuilder private var whatStarts: some View {
        if model.isNew {
            if !model.starts.isEmpty || model.missing { whatStartsIt }
            if model.kind == RoutineEditModel.time { when }
        } else {
            if let connect = model.connect { Section { connecting(connect) } }
            if let t = model.trigger { starts(t) } else if model.routine.schedule != nil { when } else if model.webhook == nil { Section { ForEach(model.routine.triggers.indices, id: \.self) { Text(Sealed.visible(model.routine.triggers[$0].words)) } } header: { FormHeader(phoneText("When")) } }
        }
    }
    /// What starts a new one: a time, or anything else its environment offers, with its fields or its service that has to be connected first.
    private var whatStartsIt: some View {
        let kinds = [(id: RoutineEditModel.time, title: phoneText("Schedule"))] + model.starts.map { (id: $0.type, title: phoneText(Sealed.visible($0.title))) }, title = phoneText("What starts it")
        return Section {
            FadingMenuPicker(accessibilityLabel: title, currentTitle: kinds.first { $0.id == model.kind }?.title ?? phoneText("This trigger is no longer available here."),
                             options: kinds.map { MenuOption(id: $0.id, title: $0.title, selected: $0.id == model.kind) }, whole: true) { model.start(by: $0) }
                .disabled(model.saving)
            if let connect = model.connect { connecting(connect) } else if let t = model.trigger { fields(t) }
        } header: { FormHeader(title) } footer: {
            says(model.kind == RoutineStart.webhook ? phoneText("Open the routine after creating it to copy its address.") : nil)
        }
    }
    /// One line about the service that isn't connected, and the way to its page here. One of the Mac's own apps is connected at the environment, and the line says where.
    @ViewBuilder private func connecting(_ connect: RoutineStart.Connect) -> some View {
        let name = Sealed.visible(connect.name), on = model.startsOn ?? phoneText("your environment")
        if connect.card == true {
            Text(phoneText("Connect {0} on {1} to use this: MOSS, Settings, Plugins.", name, on)).fixedSize(horizontal: false, vertical: true).padding(.vertical, 5).accessibilityIdentifier("routine-connect-line")
        } else {
            Text(phoneText("Connect {0} on {1} to use this.", name, on)).fixedSize(horizontal: false, vertical: true).padding(.vertical, 5).accessibilityIdentifier("routine-connect-line")
            Button { Task { setUp = await model.connectPlace() } } label: { Text(phoneText("Connect")).foregroundStyle(Color.primary).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect) }
                .accessibilityIdentifier("routine-connect")
        }
    }
    @ViewBuilder private func says(_ note: String?) -> some View {
        if model.checking { self.note(phoneText("Checking that this works. It can take two minutes. You can close this.")).id("routine-says") }
        else if model.trigger != nil, let why = model.why { self.note(why).id("routine-says") }
        else if let note { self.note(note).accessibilityIdentifier("routine-note") }
    }
    private func fields(_ t: RoutineTrigger) -> some View {
        ForEach(t.form, id: \.key) { f in
            let title = phoneText(Sealed.visible(f.title))
            if let only = f.only {
                Toggle(isOn: Binding(get: { model.values[f.key] == only }, set: { model.values[f.key] = $0 ? only : "" })) { Text(title).fixedSize(horizontal: false, vertical: true) }
                    .tint(Theme.switchTint).accessibilityIdentifier("routine-field-\(f.key)")
            } else {
                let example = model.values[f.key]?.isEmpty == false ? nil : f.example.map { phoneText("For example, {0}", Sealed.visible($0)) }
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityHidden(true)
                    // The example wraps as what is written does: the system's own prompt is one line that ends in "…".
                    ZStack(alignment: .topLeading) {
                        if let example { Text(verbatim: example).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityHidden(true) }
                        TextField(title, text: value(f), prompt: Text(verbatim: ""), axis: .vertical).focused($writing, equals: f.key)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .accessibilityLabel(title).accessibilityHint(Text(verbatim: example ?? "")).accessibilityIdentifier("routine-field-\(f.key)")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect).onTapGesture { writing = f.key }
                }
                .padding(.vertical, 5)
            }
        }
        .disabled(model.saving)
    }
    /// Where a service calls to start it: to be read and copied, never changed. Without one: why.
    @State private var copied = false
    private func address(_ url: String?) -> some View {
        Section {
            if let url {
                // (It may break anywhere: large letters would get a hyphen that isn't in it. So it is copied by the button alone.)
                Text(verbatim: url.map(String.init).joined(separator: "\u{200B}")).accessibilityLabel(Text(verbatim: url)).font(.callout.monospaced()).fixedSize(horizontal: false, vertical: true).padding(.vertical, 5).privacySensitive().accessibilityIdentifier("routine-address")
                Button { UIPasteboard.general.string = url; copied = true } label: { HStack(spacing: 12) { MossGlyph(.copy, size: 20); Text(copied ? phoneText("Copied") : phoneText("Copy")) }.foregroundStyle(Color.primary) }
                    .accessibilityIdentifier("routine-address-copy")
            } else {
                Text(phoneText("It has no address yet. Calls from other services come in through MOSS’s server, and this environment isn’t connected to it.")).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).padding(.vertical, 5).accessibilityIdentifier("routine-address-none")
            }
        } header: { FormHeader(phoneText("Web address")) } footer: {
            if url != nil { Text(phoneText("The service needs the key too. Open this routine in MOSS on your environment and choose Copy with key.")).foregroundStyle(Theme.subtle).cardNote() }
        }
    }
    /// One line, no longer than the plugin takes.
    private func value(_ f: RoutineTrigger.Field) -> Binding<String> {
        Binding(get: { model.values[f.key] ?? "" }, set: { typed in
            var line = typed.replacingOccurrences(of: "\n", with: " ")
            while line.utf16.count > f.max ?? 4096 { line.removeLast() }
            model.values[f.key] = line
        })
    }

    /// The three places a routine can run, one of them chosen.
    private var whereItRuns: some View {
        Section {
            ForEach(RoutineThread.allCases, id: \.self) { t in
                let on = model.thread == t
                Button { model.thread = t } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(phoneText(t.title)).foregroundStyle(Color.primary)
                            Text(phoneText(t.says, bot.name)).font(.footnote).foregroundStyle(Theme.subtle)
                        }
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        MossGlyph(.check, size: 18).foregroundStyle(Color.primary).opacity(on ? 1 : 0).accessibilityHidden(true)
                    }
                    .padding(.vertical, 5).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("routine-thread-\(t.rawValue)")
            }
        } header: { FormHeader(phoneText("Where it runs")) }
    }

    private func note(_ words: String) -> some View {
        Text(phoneText(words)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routine-why").cardNote()
    }

    private var when: some View {
        Section {
            Picker("When", selection: $model.form) { ForEach(RoutineEditModel.Form.allCases, id: \.self) { Text(phoneText($0.title)).tag($0) } }
                .pickerStyle(.segmented).accessibilityIdentifier("routine-form")
            switch model.form {
            case .at:
                DatePicker("Time", selection: time, displayedComponents: .hourAndMinute)
                HStack(spacing: 6) { ForEach(order, id: \.self) { day($0) } }
                    .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { week = $0 }.padding(.vertical, 5)
            case .every:
                Stepper(value: $model.count, in: 1...999) { Text(model.unit.interval(model.count)) }
                Picker("Unit", selection: $model.unit) {
                    Text("Minutes").tag(RoutineSchedule.Unit.minutes); Text("Hours").tag(RoutineSchedule.Unit.hours); Text("Days").tag(RoutineSchedule.Unit.days)
                }
            case .once:
                DatePicker("Day and time", selection: $model.moment, in: Date.now...).environment(\.timeZone, model.routine.zone.flatMap { TimeZone(identifier: $0) } ?? .autoupdatingCurrent).accessibilityIdentifier("routine-moment")
            case .written:
                TextField("every 6h, or 0 8 * * 1-5", text: $model.line).textInputAutocapitalization(.never).autocorrectionDisabled().monospaced()
            }
        } header: { FormHeader(phoneText("When")) } footer: {
            let said = [model.form != .written && model.schedule.complete ? model.schedule.words(locale: PhoneWords.current.locale, zone: model.routine.zone) : nil, model.zoneWords].compactMap { $0 }
            if !said.isEmpty { Text(said.joined(separator: " · ")).foregroundStyle(Theme.subtle).cardNote() }
        }
    }
    private var time: Binding<Date> {
        Binding(get: { Calendar.current.date(bySettingHour: model.hour, minute: model.minute, second: 0, of: Date()) ?? Date() },
                set: { let c = Calendar.current.dateComponents([.hour, .minute], from: $0); model.hour = c.hour ?? model.hour; model.minute = c.minute ?? model.minute })
    }
    /// The week as this phone's calendar starts it.
    private var weekCalendar: Calendar {
        var calendar = Calendar.current
        calendar.locale = PhoneWords.current.locale
        return calendar
    }
    private var order: [Int] { (0..<7).map { ($0 + weekCalendar.firstWeekday - 1) % 7 } }
    /// The days' letters, all of one size: as large as the person's, and at most what an M or a W has room for in a seventh of the row.
    private var dayLetter: CGFloat { min(letter, week > 0 ? max(12, (week - 36) / 7 * 0.7) : 15) }
    private func day(_ d: Int) -> some View {
        let on = model.days.contains(d)
        return Button { if on { model.days.remove(d) } else { model.days.insert(d) } } label: {
            Text(weekCalendar.veryShortStandaloneWeekdaySymbols[d]).font(.system(size: dayLetter, weight: .medium))
                .foregroundStyle(on ? Color(uiColor: .systemBackground) : Color.primary)
                .lineLimit(1).fixedSize()
                .frame(maxWidth: .infinity).frame(height: max(44, dayLetter * 1.4))
                .background(on ? Theme.inverse : Theme.quietButtonFill, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(weekCalendar.standaloneWeekdaySymbols[d])
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
