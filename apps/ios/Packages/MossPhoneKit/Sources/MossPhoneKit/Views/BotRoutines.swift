import SwiftUI

/// A bot's routines: when each runs and how it stands, and what the person does with it.
struct BotRoutines: View {
    let bot: Bot
    let onChat: () -> Void
    /// In the strip beside the page, which has the name and the buttons itself.
    let plain: Bool
    @State private var model: RoutinesModel
    @State private var editing: RoutineEditModel?
    @Environment(\.botControls) private var controls
    @Environment(\.settingsOpensAt) private var opensAt

    init(bot: Bot, client: any EngineClient, plain: Bool = false, onChat: @escaping () -> Void) {
        self.bot = bot; self.onChat = onChat; self.plain = plain
        _model = State(initialValue: RoutinesModel(bot: bot, client: client))
    }

    var body: some View {
        NavigationStack {
            PhoneList(clear: plain) {
                if let routines = model.routines, !routines.isEmpty {
                    Section { ForEach(routines) { row($0) } } header: { if !plain { FormHeader(bot.name) } }
                }
            }
            .overlay {
                if model.failed {
                    ContentUnavailableView {
                        Label("Couldn’t load routines", moss: .calendar)
                    } actions: { Button("Try again") { Task { await model.load() } } }
                } else if model.routines == nil { DaybreakConnecting(loading: "Opening routines", compact: true, retry: { await model.load() }) }
                else if model.routines?.isEmpty == true, plain {
                    SideNone(title: "No routines", more: "Ask \(bot.name) to make one.").frame(maxHeight: .infinity, alignment: .top)
                } else if model.routines?.isEmpty == true {
                    ContentUnavailableView { Label("No routines", moss: .calendar, size: 48) } description: { Text("Ask \(bot.name) to make one.").foregroundStyle(Theme.subtle) }
                }
            }
            .scrollEdgeEffectStyle(.soft, for: .bottom)
            .navigationTitle("Routines")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(plain ? .hidden : .automatic, for: .navigationBar)
            .containerBackground(plain ? Color.clear : Color(uiColor: .systemBackground), for: .navigation)
            .toolbar { ToolbarItem(placement: .topBarLeading) { SidebarButton(rail: true) { controls?.open() } }; ToolbarItem(placement: .topBarTrailing) { SideStripButton() } }
            .task(id: bot.id) {
                await model.load()
                if opensAt == "routine-edit", editing == nil, let first = model.routines?.first { editing = RoutineEditModel(first, in: model) }
            }
            .refreshable { await model.load() }
            .sheet(item: $editing) { RoutineEditor(model: $0, bot: bot) { editing = nil } }
        }
        .tint(Theme.accent)
    }

    private func row(_ r: PhoneRoutine) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text(Sealed.visible(r.name)).font(.headline).fadesWhenLong(wrapLines: 2)
                Text(state(r.state)).font(.subheadline).foregroundStyle(Theme.subtle)
                ForEach(r.triggers.indices, id: \.self) { i in Text(Sealed.visible(r.triggers[i].words)).font(.body) }
                if let last = r.lastRunAt { Text("Last run \(moment(last))").font(.footnote).foregroundStyle(Theme.subtle) }
                if let next = r.nextRunAt, r.state == "active" { Text("Next run \(moment(next))").font(.footnote).foregroundStyle(Theme.subtle) }
                if let why = r.pausedWhy { Text(Sealed.visible(why)).font(.footnote).foregroundStyle(Theme.subtle) }
                if let note = model.notes[r.id] { Text(note).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("routine-note-\(r.id)") }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { if r.editable, !model.asks { editing = RoutineEditModel(r, in: model) } }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(r.editable && !model.asks ? .isButton : [])
            Menu {
                if model.asks {
                    Button("Ask \(bot.name) to run it now") { ask(r, "run") }
                    if r.state == "active" { Button("Ask \(bot.name) to pause it") { ask(r, "pause") } }
                    if r.state == "paused" { Button("Ask \(bot.name) to resume it") { ask(r, "resume") } }
                } else {
                    if r.state == "active" { Button("Run now") { Task { await model.run(r) } } }
                    if r.state == "active" || r.state == "waiting-for-ok" { Button("Pause") { Task { await model.pause(r, true) } } }
                    if r.state == "paused" { Button("Resume") { Task { await model.pause(r, false) } } }
                    if r.editable { Button("Edit") { editing = RoutineEditModel(r, in: model) } }
                    else { Button("Ask \(bot.name) about it") { onChat() } }
                }
            } label: {
                // Its room is the label's own: the menu and the button the system draws in it are then one element with one name.
                MossGlyph(.more, size: 22).foregroundStyle(Color.primary).frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(model.busy != nil)
            .accessibilityLabel("Options for \(Sealed.visible(r.name))")
        }
    }

    private func ask(_ r: PhoneRoutine, _ what: String) { Task { if await model.ask(r, what) { onChat() } } }
    private func moment(_ ms: Int64) -> String { Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .abbreviated, time: .shortened) }
    private func state(_ value: String) -> String {
        switch value {
        case "active": return "On"
        case "waiting-for-ok": return "Waiting for approval"
        case "bot-removed": return "Bot removed"
        case "duplicate": return "A copy of another routine"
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
            Form {
                if model.loaded == nil {
                    if let why = model.why { note(why); Button("Try again") { Task { await model.load() } } }
                    else { DaybreakConnecting(loading: "Opening the routine", compact: true, retry: { await model.load() }) }
                } else {
                    Section { TextField("Name", text: $model.name).accessibilityIdentifier("routine-name") } header: { FormHeader("Name") }
                    if model.routine.schedule != nil { when } else { Section { ForEach(model.routine.triggers.indices, id: \.self) { Text(Sealed.visible(model.routine.triggers[$0].words)) } } header: { FormHeader("When") } }
                    Section {
                        TextField("What it does", text: $model.instructions, axis: .vertical).lineLimit(4...).accessibilityIdentifier("routine-instructions")
                    } header: { FormHeader("What it does") }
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
        Text(words).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routine-why")
    }

    private var when: some View {
        Section {
            Picker("When", selection: $model.form) { ForEach(RoutineEditModel.Form.allCases, id: \.self) { Text($0.title).tag($0) } }
                .pickerStyle(.segmented).accessibilityIdentifier("routine-form")
            switch model.form {
            case .at:
                DatePicker("Time", selection: time, displayedComponents: .hourAndMinute)
                HStack(spacing: 6) { ForEach(order, id: \.self) { day($0) } }
            case .every:
                Stepper(value: $model.count, in: 1...999) { Text("Every \(model.unit.words(model.count))") }
                Picker("Unit", selection: $model.unit) {
                    Text("Minutes").tag(RoutineSchedule.Unit.minutes); Text("Hours").tag(RoutineSchedule.Unit.hours); Text("Days").tag(RoutineSchedule.Unit.days)
                }
            case .written:
                TextField("every 6h, or 0 8 * * 1-5", text: $model.line).textInputAutocapitalization(.never).autocorrectionDisabled().monospaced()
            }
        } header: { FormHeader("When") } footer: {
            if model.form != .written, model.schedule.complete { Text(model.schedule.words()).foregroundStyle(Theme.subtle) }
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
                .background(on ? Theme.inverse : Theme.softButton, in: Capsule())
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
                Text("\(bot.name)'s own").tag("")
                if let id = model.model, group == nil { Text(Sealed.visible(id)).tag(id) }
                ForEach(groups) { Text($0.title).tag($0.base.id) }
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
        } header: { FormHeader("Model") }
    }
}
