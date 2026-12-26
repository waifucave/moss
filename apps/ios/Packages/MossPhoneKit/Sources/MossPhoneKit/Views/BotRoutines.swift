import SwiftUI

/// A bot's routines: when each runs and how it stands, and what the person does with it.
struct BotRoutines: View {
    let bot: Bot
    let onChat: () -> Void
    /// In the strip beside the page, which has the name and the buttons itself.
    let plain: Bool
    /// With a navigation stack of its own; none where the page it is on has one.
    let own: Bool
    @State private var model: RoutinesModel
    @State private var editing: RoutineEditModel?
    @State private var going: PhoneRoutine?
    @Environment(\.botControls) private var controls
    @Environment(\.settingsOpensAt) private var opensAt

    init(bot: Bot, client: any EngineClient, plain: Bool = false, own: Bool = true, onChat: @escaping () -> Void) {
        self.bot = bot; self.onChat = onChat; self.plain = plain; self.own = own
        _model = State(initialValue: RoutinesModel(bot: bot, client: client))
    }

    /// Which of them are shown, by how they stand.
    private enum Shown: String, CaseIterable { case active = "Active", paused = "Paused", done = "Completed" }
    @State private var shown = Shown.active
    private func stands(_ r: PhoneRoutine) -> Shown { r.state == "paused" ? .paused : ["active", "waiting-for-ok"].contains(r.state) ? .active : .done }

    var body: some View {
        if own { NavigationStack { page }.tint(Theme.accent) } else { page }
    }
    private var page: some View {
            PhoneList(clear: plain) {
                if let routines = model.routines, !routines.isEmpty {
                    if !plain { kinds(routines) }
                    ForEach(plain ? routines : routines.filter { stands($0) == shown }) { row($0) }
                    if let away = model.away { Text(away).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("routines-away") }
                }
            }
            .overlay {
                if model.failed {
                    ContentUnavailableView {
                        Label(phoneText("Couldn’t load routines"), moss: .calendar)
                    } actions: { Button("Try again") { Task { await model.load() } } }
                } else if model.routines == nil { DaybreakConnecting(loading: phoneText("Opening routines"), compact: true, retry: { await model.load() }) }
                else if model.routines?.isEmpty == true, plain {
                    SideNone(more: model.away ?? phoneText("Ask {0} to make one.", bot.name)).frame(maxHeight: .infinity, alignment: .top)
                } else if model.routines?.isEmpty == true {
                    EmptyLine(model.away ?? phoneText("Ask {0} to make one.", bot.name))
                }
            }
            .fadesUnderTabs(!plain)
            .navigationTitle("Routines")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(plain ? .hidden : .automatic, for: .navigationBar)
            .containerBackground(plain ? Color.clear : Color(uiColor: .systemBackground), for: .navigation)
            .toolbar { if !plain { ToolbarItem(placement: .topBarTrailing) { Button(action: onChat) { MossGlyph(.plus, size: 22) }.accessibilityLabel(phoneText("Ask {0} for a routine", bot.name)) } } }
            .task(id: bot.id) {
                await model.load()
                if opensAt == "routine-edit", editing == nil, let first = model.routines?.first { editing = RoutineEditModel(first, in: model) }
            }
            .refreshable { await model.load() }
            .confirmationDialog(going.map { phoneText("Remove “{0}”?", Sealed.visible($0.name)) } ?? "", isPresented: Binding(get: { going != nil }, set: { if !$0 { going = nil } }), titleVisibility: .visible, presenting: going) { r in
                Button("Remove", role: .destructive) { Task { await model.remove(r) } }
            } message: { _ in Text("It doesn’t run any more. What its runs did stays.") }
            .sheet(item: $editing) { RoutineEditor(model: $0, bot: bot) { editing = nil } }
    }

    private func kinds(_ all: [PhoneRoutine]) -> some View {
        HStack(spacing: 4) {
            ForEach(Shown.allCases, id: \.self) { kind in
                Button { withAnimation(.snappy(duration: 0.2)) { shown = kind } } label: {
                    Text(phoneText(kind.rawValue)).font(.body.weight(.medium)).foregroundStyle(shown == kind ? Color.primary : Theme.subtle)
                        .padding(.horizontal, 16).frame(height: 40)
                        .background(shown == kind ? Color(uiColor: .secondarySystemFill) : .clear, in: .capsule).contentShape(.capsule)
                }
                .buttonStyle(.plain).accessibilityAddTraits(shown == kind ? .isSelected : [])
            }
        }
        .padding(.vertical, 6)
    }

    private func row(_ r: PhoneRoutine) -> some View {
        HStack(alignment: .center, spacing: 14) {
            MossGlyph(r.schedule != nil ? .clock : .bolt, size: 24).foregroundStyle(r.state == "active" ? Color.primary : Theme.subtle)
            VStack(alignment: .leading, spacing: 3) {
                Text(Sealed.visible(r.name)).font(.body).fadesWhenLong(wrapLines: 2)
                let said = [r.triggers.map { Sealed.visible($0.words) }.joined(separator: ", ")] + (r.state == "active" ? [] : [state(r.state)])
                // Where the two don't fit side by side the state stands on a line of its own: none begins with the dot between them.
                ViewThatFits(in: .horizontal) {
                    Text(said.filter { !$0.isEmpty }.joined(separator: " · ")).lineLimit(1)
                    VStack(alignment: .leading, spacing: 3) { ForEach(said.filter { !$0.isEmpty }, id: \.self) { Text($0) } }
                }
                .font(.subheadline).foregroundStyle(Theme.subtle)
                if let own = r.own {
                    let did = r.lately.map { phoneText(" · {0} of {1} runs brought something", $0.brought, $0.runs) } ?? ""
                    Text(phoneText("{0}’s idea: {1}{2}", bot.name, Sealed.visible(own), did)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routine-own-\(r.id)")
                }
                if let why = r.pausedWhy { Text(Sealed.visible(why)).font(.footnote).foregroundStyle(Theme.subtle) }
                if let note = model.notes[r.id] { Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("routine-note-\(r.id)") }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { if r.editable, !model.asks { editing = RoutineEditModel(r, in: model) } }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(r.editable && !model.asks ? .isButton : [])
            Menu {
                if model.asks {
                    Button(phoneText("Ask {0} to run it now", bot.name)) { ask(r, "run") }
                    if r.state == "active" { Button(phoneText("Ask {0} to pause it", bot.name)) { ask(r, "pause") } }
                    if r.state == "paused" { Button(phoneText("Ask {0} to resume it", bot.name)) { ask(r, "resume") } }
                    Button(phoneText("Ask {0} to remove it", bot.name)) { ask(r, "remove") }
                } else {
                    if r.state == "active" { Button("Run now") { Task { await model.run(r) } } }
                    if r.state == "active" || r.state == "waiting-for-ok" { Button("Pause") { Task { await model.pause(r, true) } } }
                    if r.state == "paused" { Button("Resume") { Task { await model.pause(r, false) } } }
                    if r.editable { Button("Edit") { editing = RoutineEditModel(r, in: model) } }
                    else { Button(phoneText("Ask {0} about it", bot.name)) { onChat() } }
                    if r.state != "duplicate" { Button("Remove", role: .destructive) { going = r } }
                }
            } label: {
                // Its room is the label's own: the menu and the button the system draws in it are then one element with one name.
                MossGlyph(.more, size: 22).foregroundStyle(Color.primary).frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(model.busy != nil)
            .accessibilityLabel(phoneText("Options for {0}", Sealed.visible(r.name)))
        }
        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 12)
        .background(Theme.botBubble, in: .rect(cornerRadius: 24, style: .continuous)).cardRim(24)
    }

    private func ask(_ r: PhoneRoutine, _ what: String) { Task { if await model.ask(r, what) { onChat() } } }
    private func moment(_ ms: Int64) -> String { Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .abbreviated, time: .shortened) }
    private func state(_ value: String) -> String {
        switch value {
        case "active": return phoneText("On")
        case "waiting-for-ok": return phoneText("Waiting for approval")
        case "bot-removed": return phoneText("Bot removed")
        case "duplicate": return phoneText("A copy of another routine")
        default: return Sealed.visible(value.capitalized)
        }
    }
}

/// A routine's name, when it runs, what it does and the model it runs on.
struct RoutineEditor: View {
    @Bindable var model: RoutineEditModel
    let bot: Bot
    let onDone: () -> Void

    var body: some View {
        NavigationStack {
            CardList {
                if model.loaded == nil {
                    if let why = model.why { note(why); Button("Try again") { Task { await model.load() } } }
                    else { DaybreakConnecting(loading: phoneText("Opening the routine"), compact: true, retry: { await model.load() }) }
                } else {
                    Section { TextField("Name", text: $model.name).accessibilityIdentifier("routine-name") } header: { FormHeader(phoneText("Name")) }
                    if model.routine.schedule != nil { when } else { Section { ForEach(model.routine.triggers.indices, id: \.self) { Text(Sealed.visible(model.routine.triggers[$0].words)) } } header: { FormHeader(phoneText("When")) } }
                    Section {
                        TextField("What it does", text: $model.instructions, axis: .vertical).lineLimit(4...).padding(.vertical, 8).accessibilityIdentifier("routine-instructions")
                    } header: { FormHeader(phoneText("What it does")) }
                    modelSection
                    if let why = model.why { note(why) }
                }
            }
            .tint(Theme.accent)
            .navigationTitle("Edit routine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onDone).buttonStyle(BarButtonStyle()) }
                    .sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { if await model.save() { onDone() } } }
                        .buttonStyle(BarButtonStyle(main: true)).disabled(!model.canSave)
                }
                .sharedBackgroundVisibility(.hidden)
            }
            .task { await model.load() }
        }
        .interactiveDismissDisabled(model.loaded != nil && !model.patch.isEmpty)
        .presentationDetents([.large])
    }

    private func note(_ words: String) -> some View {
        Text(words).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routine-why").cardNote()
    }

    private var when: some View {
        Section {
            Picker("When", selection: $model.form) { ForEach(RoutineEditModel.Form.allCases, id: \.self) { Text(phoneText($0.title)).tag($0) } }
                .pickerStyle(.segmented).accessibilityIdentifier("routine-form")
            switch model.form {
            case .at:
                DatePicker("Time", selection: time, displayedComponents: .hourAndMinute)
                HStack(spacing: 6) { ForEach(order, id: \.self) { day($0) } }.padding(.vertical, 5)
            case .every:
                Stepper(value: $model.count, in: 1...999) { Text(phoneText("Every {0}", model.unit.words(model.count))) }
                Picker("Unit", selection: $model.unit) {
                    Text("Minutes").tag(RoutineSchedule.Unit.minutes); Text("Hours").tag(RoutineSchedule.Unit.hours); Text("Days").tag(RoutineSchedule.Unit.days)
                }
            case .once:
                DatePicker("Day and time", selection: $model.moment, in: Date.now...).accessibilityIdentifier("routine-moment")
            case .written:
                TextField("every 6h, or 0 8 * * 1-5", text: $model.line).textInputAutocapitalization(.never).autocorrectionDisabled().monospaced()
            }
        } header: { FormHeader(phoneText("When")) } footer: {
            if model.form != .written, model.schedule.complete { Text(model.schedule.words()).foregroundStyle(Theme.subtle).cardNote() }
        }
    }
    private var time: Binding<Date> {
        Binding(get: { Calendar.current.date(bySettingHour: model.hour, minute: model.minute, second: 0, of: Date()) ?? Date() },
                set: { let c = Calendar.current.dateComponents([.hour, .minute], from: $0); model.hour = c.hour ?? model.hour; model.minute = c.minute ?? model.minute })
    }
    /// The week as this phone's calendar starts it.
    private var order: [Int] { (0..<7).map { ($0 + Calendar.current.firstWeekday - 1) % 7 } }
    private func day(_ d: Int) -> some View {
        let on = model.days.contains(d)
        return Button { if on { model.days.remove(d) } else { model.days.insert(d) } } label: {
            Text(Calendar.current.veryShortStandaloneWeekdaySymbols[d]).font(.subheadline.weight(.medium))
                .foregroundStyle(on ? Color(uiColor: .systemBackground) : Color.primary)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(on ? Theme.inverse : Theme.quietButtonFill, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Calendar.current.standaloneWeekdaySymbols[d])
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var modelSection: some View {
        Section {
            let groups = ModelGroup.groups(model.models)
            let group = ModelGroup.group(of: model.model, in: groups)
            Picker("Model", selection: Binding(get: { group?.base.id ?? model.model ?? "" }, set: { model.model = $0.isEmpty ? nil : $0 })) {
                Text(phoneText("{0}'s own", bot.name)).tag("")
                if let id = model.model, group == nil { Text(Sealed.visible(id)).tag(id) }
                ForEach(groups) { Text($0.row).tag($0.base.id) }
            }
            if let group, group.hasModes {
                Picker("Speed", selection: Binding(get: { model.model ?? "" }, set: { model.model = $0 })) { ForEach(group.speeds) { Text($0.label).tag($0.choice.id) } }
            }
            if !model.efforts.isEmpty {
                Picker("Effort", selection: Binding(get: { model.effort.flatMap { model.efforts.contains($0) ? $0 : nil } ?? "" }, set: { model.effort = $0.isEmpty ? nil : $0 })) {
                    Text("Default").tag("")
                    ForEach(model.efforts, id: \.self) { Text(EffortWord.label($0)).tag($0) }
                }
            }
        } header: { FormHeader(phoneText("Model")) }
    }
}
