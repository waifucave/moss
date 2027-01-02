import SwiftUI

// The composer's controls in MOSS Code: the session's model with its effort as one label, and its approval level, in the composer's
// second row (the plus keeps adding things to a message). The label opens the effort slider over the blurred screen; the slider's
// title opens the model and effort sheet; the shield opens the approval levels. Neutral and ours: Apple's glass, sheets and menus,
// no blue; amber only for the widest level.

/// MOSS's approval levels, most careful first (the Mac's own words: plugins/moss/plugins/composer/client/levels.ts and strings.ts).
enum PermissionLevel: String, CaseIterable, Identifiable {
    /// The session reads and writes a plan, and changes nothing until the person starts it. Its level is then `plan:` and the one it goes on with.
    case plan, readOnly = "read-only", ask, askRisky = "ask-risky", acceptEdits = "accept-edits", automatic
    var id: String { rawValue }

    var title: String {
        switch self {
        case .plan: phoneText("Plan")
        case .readOnly: phoneText("Read only")
        case .ask: phoneText("Ask before every action")
        case .askRisky: phoneText("Ask before risky actions")
        case .acceptEdits: phoneText("Ask before risky actions, edits allowed")
        case .automatic: phoneText("Fully automatic")
        }
    }
    var detail: String {
        switch self {
        case .plan: phoneText("Looks around and writes a plan; nothing changes until you start it")
        case .readOnly: phoneText("Looks around, never changes anything")
        case .ask: phoneText("Asks before it does anything")
        case .askRisky: phoneText("Asks only before actions that could do harm")
        case .acceptEdits: phoneText("Edits files freely, asks before other risky actions")
        case .automatic: phoneText("Works without asking, as you would yourself.")
        }
    }
    /// The same levels in a chat, whose commands and changes stay in its own folder: they decide over its tools outside it
    /// (the desktop's `CHAT_LEVEL_WORDS` and `chatLevels`).
    func title(chat: Bool) -> String {
        guard chat else { return title }
        switch self {
        case .plan, .readOnly, .automatic: return title
        case .ask: return phoneText("Ask before every tool")
        case .askRisky, .acceptEdits: return phoneText("Ask when needed")
        }
    }
    /// The level's line for one session: the engine's own for its agent, else the level's.
    func detail(chat: Bool, notes: [String: String]) -> String { notes[rawValue] ?? detail(chat: chat) }
    func detail(chat: Bool) -> String {
        guard chat else { return detail }
        switch self {
        case .readOnly: return phoneText("Reads what you send, never changes anything")
        case .ask: return phoneText("Connectors, plugins and other apps ask each time")
        case .askRisky, .acceptEdits: return phoneText("Connectors, plugins and other apps ask before anything risky")
        case .plan: return detail
        case .automatic: return phoneText("Works without asking. Your secrets stay closed.")
        }
    }
    /// The levels to choose from. "Edits allowed" is nothing of its own in a chat: it stands there only where it is the level.
    /// `plans`: the session's agent has a plan mode.
    static func choices(chat: Bool, current: PermissionLevel?, plans: Bool = false) -> [PermissionLevel] {
        allCases.filter { ($0 != .plan || !chat && (plans || current == .plan)) && !(chat && $0 == (current == .acceptEdits ? .askRisky : .acceptEdits)) }
    }
    var symbol: MossIcon {
        switch self {
        case .plan: .route
        case .readOnly: .eye
        case .ask: .hand
        case .askRisky: .shield
        case .acceptEdits: .clipboard
        case .automatic: .shieldAlert
        }
    }
    /// The level id `session.setLevel` takes and `SessionView.level` carries for this level (the desktop's own ids).
    var level: String {
        switch self {
        case .plan: "plan"
        case .readOnly: "read-only"
        case .ask: "ask"
        case .askRisky: "ask-risky"
        case .acceptEdits: "accept-edits"
        case .automatic: "automatic"
        }
    }
    /// The one level that asks once, plainly, before it applies.
    var needsConfirmation: Bool { self == .automatic }
    /// The widest level: drawn as a risk (amber) wherever it shows, and only it.
    var isWidest: Bool { self == .automatic }

    /// The level a session's `level` names; `nil` when it is absent or a value this phone does not know (a newer engine's): the
    /// session then follows its computer's level, shown read only.
    static func of(level: String?) -> PermissionLevel? { let own = level?.prefix { $0 != ":" }; return allCases.first { $0.level == own.map(String.init) } }
    /// The level a session that plans goes on with once its plan is started; `nil` when it doesn't plan.
    static func then(level: String?) -> PermissionLevel? {
        guard of(level: level) == .plan, let colon = level?.firstIndex(of: ":"), let level else { return nil }
        return of(level: String(level[level.index(after: colon)...])).flatMap { $0 == .plan ? nil : $0 }
    }
}

enum ComposerControls {
    /// What the sheet says when the session carries no level it knows.
    static func followsLine(_ computer: String?) -> String {
        guard let computer, !computer.isEmpty else { return phoneText("Same as your environment") }
        return phoneText("Same as {0}", computer)
    }
    /// The approval sheet's question, and what its "Learn more" opens in place.
    static func permissionQuestion(chat: Bool = false) -> String { phoneText("What may this {0} do without asking?", chat ? phoneText("chat") : phoneText("session")) }
    /// What fully automatic comes to for an agent of another maker.
    static var ownModeLine: String { phoneText("At fully automatic another maker's agent works in its own mode that asks nothing: your read rules and Always block then hold for MOSS's own tools alone.") }
    static func permissionMore(chat: Bool = false) -> String {
        phoneText("This is for this {0} alone: your other {1}sessions keep theirs. You still get a card for whatever it asks about.{2}", chat ? phoneText("chat") : phoneText("session"), chat ? phoneText("chats and ") : "", chat ? "" : " \(ownModeLine)")
    }
    /// The model and effort sheet's title (the desktop's own words for that menu).
    static var modelSheetTitle: String { phoneText("Advanced") }
    /// The open composer's hint: where the session's work happens.
    static func workHint(computer: String?) -> String? {
        guard let computer, !computer.isEmpty else { return nil }
        return phoneText("Work on {0}", computer)
    }
}

/// An effort level as the phone draws it: the engine's own id, read as a word. The stops and their order are always the model's.
enum EffortWord {
    static func label(_ level: String) -> String {
        switch level {
        case "xhigh": return phoneText("Extra high")
        default: return level.prefix(1).uppercased() + level.dropFirst()
        }
    }
    /// The level that works on longer than the others (offered only where the model lists it; never a default): it can cost more.
    static func costsMore(_ level: String?) -> Bool { level == "persistent" }
    static var costsMoreLine: String { phoneText("Can cost more.") }
}

// MARK: The second row's controls

/// The model and its effort as ONE label: the model's name in the text colour, the effort after it in grey. A long one fades at its
/// end (never an ellipsis). It opens the effort slider.
struct ModelEffortLabel: View {
    let model: String
    let effort: String?
    /// On a row of its own, at the largest text sizes: as large as the person reads, over two lines.
    var own = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Group {
                if own { label.fadesWhenLong(wrapLines: 2) } else {
                    label
                        .fadesWhenLong(wrapLines: 1, alwaysFade: true)
                        .lineLimit(1)
                        .dynamicTypeSize(...ComposerMetrics.fieldCap)
                }
            }
                .padding(.leading, 2).padding(.trailing, 6).frame(minHeight: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Model and effort")
        .accessibilityValue([model, effort.map(EffortWord.label)].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint("Opens the effort")
        .accessibilityIdentifier("composer-model")
    }
    private var label: Text {
        let name = Text(model).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
        guard let effort else { return name }
        return name + Text(" " + EffortWord.label(effort)).font(.subheadline).foregroundStyle(Theme.subtle)
    }
}

/// MOSS Code's Send, in a session and where one begins: the person's own colour, its arrow black or white, whichever reads on it.
struct CodeSendGlyph: View {
    @Environment(\.personalShard) private var design
    static let size: CGFloat = 32
    /// With a keyboard attached Return sends, and the button wears its sign.
    var keys = false
    var body: some View {
        let fill = ShardLibrary.shared.accent(for: design)
        Circle().fill(fill).frame(width: Self.size, height: Self.size)
            .overlay {
                if keys { ReturnSign(size: 20, color: Self.arrow(on: UIColor(fill))) }
                else { MossGlyph(.arrowUp, size: ComposerMetrics.actionSize, weight: 1.2).foregroundStyle(Self.arrow(on: UIColor(fill))) }
            }
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .frame(width: ComposerMetrics.primarySlot, height: ComposerMetrics.primarySlot).contentShape(.circle)
    }
    /// White while it stands 3 to 1 against the disc, as a drawing must; else black.
    nonisolated static func arrow(on fill: UIColor) -> Color {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        fill.getRed(&r, green: &g, blue: &b, alpha: &a)
        return 1.05 / (PersonColour.luminance([r, g, b]) + 0.05) >= 3 ? .white : .black
    }
}

/// The shield uses the shard seam for levels that allow edits without asking.
struct PermissionButton: View {
    @Environment(\.personalShard) private var design
    let level: PermissionLevel?
    var computerName: String?
    var chat = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            MossGlyph(level?.isWidest == true ? .shieldAlert : .shieldPlain, size: 22)
                .font(.body.weight(.medium))
                .foregroundStyle(level == .automatic || level == .acceptEdits
                                 ? ShardLibrary.shared.accent(for: design) : Color.primary)
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(level?.title(chat: chat) ?? ComposerControls.followsLine(computerName))
        .accessibilityHint("Permission mode")
        .accessibilityIdentifier("composer-permission")
    }
}

// MARK: The effort slider

/// One stop per level on a thick bar in the person's colour, a round knob at its end. The knob follows the finger and comes to rest on a
/// stop; a press beside it goes there. A drag previews each stop and sends only the final choice. VoiceOver has the system's own slider.
struct EffortSlider: View {
    let levels: [String]
    let selected: String?
    let colour: Color
    let onChange: (String) -> Void
    let onCommit: (String) -> Void
    static let bar: CGFloat = 48, knob: CGFloat = 40, stop: CGFloat = 12
    @State private var finger: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static func level(at value: Double, in levels: [String]) -> String? {
        guard !levels.isEmpty else { return nil }
        let bounded = min(max(value.rounded(), 0), Double(levels.count - 1))
        return levels[Int(bounded)]
    }
    /// Where a stop stands on a bar this wide: the first and the last half the bar's height from its ends.
    static func place(_ index: Int, of count: Int, in width: CGFloat) -> CGFloat {
        bar / 2 + (width - bar) * CGFloat(index) / CGFloat(max(count - 1, 1))
    }
    /// The stop, and the way to the next one, a finger is at.
    static func value(at x: CGFloat, of count: Int, in width: CGFloat) -> Double {
        Double((x - bar / 2) / max(width - bar, 1)) * Double(count - 1)
    }

    var body: some View {
        let index = levels.firstIndex(of: selected ?? "") ?? 0
        GeometryReader { geo in
            let width = geo.size.width
            let at = min(max(finger ?? Self.place(index, of: levels.count, in: width), Self.bar / 2), max(width - Self.bar / 2, Self.bar / 2))
            ZStack(alignment: .leading) {
                stops(in: width, colour: Color.primary.opacity(0.27))
                Capsule().fill(colour).frame(width: at + Self.bar / 2, height: Self.bar)
                stops(in: width, colour: Color.white.opacity(0.35)).mask(alignment: .leading) { Rectangle().frame(width: at) }
                Circle().fill(.white).frame(width: Self.knob, height: Self.knob)
                    .shadow(color: .black.opacity(0.15), radius: 3, y: 1)
                    .position(x: at, y: Self.bar / 2)
            }
            .contentShape(.rect)
            .gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                finger = drag.location.x
                guard let next = Self.level(at: Self.value(at: drag.location.x, of: levels.count, in: width), in: levels), next != selected else { return }
                onChange(next)
            }.onEnded { drag in
                let next = Self.level(at: Self.value(at: drag.location.x, of: levels.count, in: width), in: levels)
                withAnimation(reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.2)) { finger = nil }
                guard let next else { return }
                onChange(next)
                onCommit(next)
            })
        }
        .frame(height: Self.bar)
        .environment(\.layoutDirection, .leftToRight)
        .sensoryFeedback(.selection, trigger: index)
        .accessibilityRepresentation {
            Slider(value: Binding(get: { Double(index) }, set: { value in
                guard let next = Self.level(at: value, in: levels), next != selected else { return }
                onChange(next)
                onCommit(next)
            }), in: 0...Double(max(1, levels.count - 1)), step: 1)
                .accessibilityLabel("Effort")
                .accessibilityValue(selected.map(EffortWord.label) ?? "")
                .accessibilityIdentifier("composer-effort-slider")
        }
    }

    private func stops(in width: CGFloat, colour: Color) -> some View {
        ZStack {
            ForEach(levels.indices, id: \.self) { i in
                Circle().fill(colour).frame(width: Self.stop, height: Self.stop).position(x: Self.place(i, of: levels.count, in: width), y: Self.bar / 2)
            }
        }
    }
}

/// The effort slider as the composer opens it: over the app (in a window of its own; the keyboard stays up, drawn over it by the
/// system), a blur band down to the keyboard's top edge; the model and effort as a large title with a chevron (it opens the sheet),
/// and the slider under it. A tap anywhere else closes it. The title grows out of the composer's label; with Reduce Motion it fades.
struct EffortOverlay: View {
    let modelName: String
    let levels: [String]
    /// The session's effort now.
    let effort: String?
    /// What a change during a turn says (when it takes effect).
    let note: String?
    /// The person's colour (this window has none of the app's surroundings).
    let colour: Color
    /// The composer's card and its label, in window points.
    let composer: CGRect
    let label: CGRect
    let onCommit: (String) -> Void
    let onOpenSheet: () -> Void
    let onClose: () -> Void

    /// The stop shown: the finger's while it drags, then the one sent.
    @State private var shown: String?
    @State private var appeared = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var still: Bool { Motion.stillForTests }

    var body: some View {
        GeometryReader { geo in
            let card = composer.isEmpty ? CGRect(x: 12, y: geo.size.height - 160, width: geo.size.width - 24, height: 104) : composer
            // 216 px of glass at 3×, centred 24 pt above the open card's bottom.
            // Keep the 70 pt centre spacing even with a multiline draft.
            let sliderY = card.maxY - 24 - (noteLine == nil ? 0 : 28)
            let titleY = sliderY - 70
            ZStack(alignment: .topLeading) {
                backdrop(in: geo.size, around: card)
                title
                    .scaleEffect(appeared || reduceMotion ? 1 : 0.75)
                    .position(appeared || reduceMotion || label.isEmpty ? CGPoint(x: card.midX, y: titleY) : CGPoint(x: label.midX, y: label.midY))
                VStack(spacing: 8) {
                    EffortSlider(levels: levels, selected: shown ?? effort, colour: colour, onChange: { shown = $0 }, onCommit: commit)
                        .padding(12)
                        .glassEffect(.regular, in: .capsule)
                    if let line = noteLine {
                        Text(line).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                            .accessibilityIdentifier("composer-effort-note")
                    }
                }
                .frame(width: min(340, max(card.width - 48, 0)))
                .position(x: card.midX, y: sliderY + (noteLine == nil ? 0 : 14))
                .scaleEffect(appeared || reduceMotion ? 1 : 0.96, anchor: .bottom)
            }
            .opacity(appeared ? 1 : 0)
        }
        .ignoresSafeArea()
        .onAppear {
            shown = effort
            if still { appeared = true } else { withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.35, bounce: 0.18)) { appeared = true } }
        }
        .onChange(of: effort) { _, now in shown = now }
        .onChange(of: levels) { _, _ in shown = effort }
        .accessibilityAction(.escape) { close() }
    }

    private var noteLine: String? {
        let lines = [ModelEffortSheet.explanation(shown ?? effort), note.map { phoneText($0) }].compactMap { $0 }
        return lines.isEmpty ? nil : lines.joined(separator: " ")
    }

    private var title: some View {
        Button { onOpenSheet() } label: {
            HStack(spacing: 6) {
                (Text(modelName).foregroundStyle(.primary)
                 + Text((shown ?? effort).map { " " + EffortWord.label($0) } ?? "").foregroundStyle(Theme.subtle))
                    .font(.title2.weight(.medium))
                    .fadesWhenLong(alwaysFade: true)
                MossGlyph(.chevronRight, size: 20, weight: 1.4).foregroundStyle(Theme.subtle)
            }
            .padding(.horizontal, 12).frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .dynamicTypeSize(...ComposerMetrics.fieldCap)
        .accessibilityLabel("Model and effort")
        .accessibilityValue([modelName, (shown ?? effort).map(EffortWord.label)].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint("Opens the model, effort and speed")
        .accessibilityIdentifier("composer-effort-title")
    }

    /// Blurred in place around the composer's place down to the keyboard, clear further up; a tap on it closes.
    private func backdrop(in size: CGSize, around card: CGRect) -> some View {
        let h = max(size.height, 1)
        func at(_ y: CGFloat) -> CGFloat { min(max(y / h, 0), 1) }
        let stops: [Gradient.Stop] = [
            .init(color: .clear, location: at(card.minY - 170)),
            .init(color: .black, location: at(card.minY - 50)),
            .init(color: .black, location: at(card.maxY + 110)),
            .init(color: .clear, location: at(card.maxY + 240)),
        ]
        return Rectangle().fill(.ultraThinMaterial)
            .mask(LinearGradient(stops: stops, startPoint: .top, endPoint: .bottom))
            .frame(width: size.width, height: size.height)
            .contentShape(.rect)
            .onTapGesture { close() }
            .accessibilityElement()
            .accessibilityLabel("Close")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { close() }
            .accessibilityIdentifier("composer-effort-backdrop")
    }

    private func commit(_ level: String) {
        shown = level
        onCommit(level)
    }

    private func close() {
        guard !still else { onClose(); return }
        withAnimation(reduceMotion ? .easeInOut(duration: 0.18) : .spring(duration: 0.25, bounce: 0)) { appeared = false } completion: { onClose() }
    }
}

// MARK: Sheets

/// The model, its effort and its speed, each as the system's own menu on its row: what the slider's title opens. The model menu lists
/// the session's models (one row a model, its faster modes under Speed); Speed is there only for a model that has a faster mode.
struct ModelEffortSheet: View {
    @Bindable var model: ConversationModel
    @State private var query = ""

    private var offers: ComposerOffers { model.offers ?? ComposerOffers() }
    private var groups: [ModelGroup] { ModelGroup.groups(offers.models) }
    private var group: ModelGroup? { ModelGroup.group(of: offers.model, in: groups) }
    private var filtered: [ModelGroup] {
        groups.filter { $0.title.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }
    }

    static func explanation(_ effort: String?) -> String? {
        switch effort?.lowercased() {
        case nil, "": nil
        case "none", "off", "minimal": phoneText("Minimal reasoning for quick, direct answers.")
        case "low": phoneText("Uses less reasoning for quick, straightforward tasks.")
        case "medium", "normal": phoneText("Balances reasoning time and speed.")
        case "high": phoneText("Spends more time checking complex work.")
        case "xhigh", "extra-high", "max", "ultra": phoneText("Uses the most reasoning for difficult tasks. This can take longer and cost more.")
        case "auto", "adaptive", "default": phoneText("The model chooses how long to reason for each task.")
        case "persistent": phoneText("Keeps working longer on difficult tasks. This can cost more.")
        default: phoneText("Higher effort gives the model more time to reason and may use more tokens.")
        }
    }

    private func modelRows(_ rows: [ModelGroup]) -> some View {
        ForEach(rows) { g in
            Button {
                if g.id != group?.id { Task { await model.setModel(g.base) } }
            } label: {
                if g.id == group?.id { Label(g.row, moss: .check) }
                else { Text(g.row) }
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(ComposerControls.modelSheetTitle)
                MossGlyph(.chevronRight, size: 22, weight: 1.5).accessibilityHidden(true)
            }
                .font(.body.weight(.medium))
                .padding(.top, 30).padding(.bottom, 4)
                .accessibilityAddTraits(.isHeader)
            List {
                if groups.count > 6, model.kind == .codingSession {
                    Section {
                        TextField("Find a model", text: $query).textInputAutocapitalization(.never).autocorrectionDisabled()
                        if !query.isEmpty {
                            modelRows(filtered)
                            if filtered.isEmpty { Text("No matching models").foregroundStyle(Theme.subtle) }
                        }
                    }.listRowBackground(Color.primary.opacity(0.06))
                }
                Section {
                    if !groups.isEmpty {
                        let usual = groups.filter { $0.base.usual == true }
                        let others = groups.filter { $0.base.usual != true }
                        Menu {
                            if usual.isEmpty || others.isEmpty {
                                modelRows(groups)
                            } else {
                                modelRows(usual)
                                Menu("Other models") { modelRows(others) }
                            }
                        } label: {
                            HStack {
                                Text("Model")
                                Spacer()
                                Text(group?.title ?? "").fadesWhenLong()
                                // In line with the system's own on the rows under this one.
                                ChoiceArrows().padding(.trailing, 1.6)
                            }
                            .foregroundStyle(Color.primary)
                        }
                        .modifier(SheetRow())
                        .accessibilityLabel("Model")
                        .accessibilityValue(group?.title ?? "")
                        .accessibilityIdentifier("composer-sheet-model")
                    }
                    if !offers.efforts.isEmpty {
                        Picker("Effort", selection: Binding(get: { offers.effort ?? "" }, set: { level in
                            if level != offers.effort { Task { await model.setEffort(level) } }
                        })) {
                            ForEach(offers.efforts, id: \.self) { Text(EffortWord.label($0)).tag($0) }
                        }
                        .modifier(SheetRow())
                        .accessibilityIdentifier("composer-sheet-effort")
                        if model.kind == .codingSession, let explanation = Self.explanation(offers.effort) {
                            Text(explanation).font(.footnote).foregroundStyle(Theme.subtle)
                        }
                    }
                }
                .listRowBackground(Color.primary.opacity(0.06))
                if let g = group, g.hasModes {
                    Section {
                        Picker("Speed", selection: Binding(get: { offers.model ?? "" }, set: { id in
                            if id != offers.model, let s = g.speeds.first(where: { $0.choice.id == id }) { Task { await model.setModel(s.choice) } }
                        })) {
                            ForEach(g.speeds) { Text($0.label).tag($0.choice.id) }
                        }
                        .modifier(SheetRow())
                        .accessibilityIdentifier("composer-sheet-speed")
                    }
                    .listRowBackground(Color.primary.opacity(0.06))
                }
                if let line = noteLine {
                    Section { Text(line).font(.footnote).foregroundStyle(Theme.subtle) }
                        .listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .contentMargins(.top, 18, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .pickerStyle(.menu)
            .tint(Theme.accent)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer-model-sheet")
    }

    private var noteLine: String? {
        let lines = [EffortWord.costsMore(offers.effort) ? EffortWord.costsMoreLine : nil, model.changeNote.map { phoneText($0) }].compactMap { $0 }
        return lines.isEmpty ? nil : lines.joined(separator: " ")
    }
}

/// The two arrows of a choice, as the system draws them on the rows under this one.
private struct ChoiceArrows: View {
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1
    var body: some View {
        Path { p in
            p.addLines([CGPoint(x: 0.85, y: 3.85), CGPoint(x: 4.15, y: 0.85), CGPoint(x: 7.45, y: 3.85)])
            p.addLines([CGPoint(x: 0.85, y: 8.15), CGPoint(x: 4.15, y: 11.15), CGPoint(x: 7.45, y: 8.15)])
        }
        .applying(CGAffineTransform(scaleX: unit, y: unit))
        .stroke(style: StrokeStyle(lineWidth: 1.7 * unit, lineCap: .round, lineJoin: .round))
        .frame(width: 8.3 * unit, height: 12 * unit)
        .accessibilityHidden(true)
    }
}

/// A row 50 points high, and higher for a larger text.
private struct SheetRow: ViewModifier {
    func body(content: Content) -> some View {
        content.frame(minHeight: 50).listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
    }
}

/// The approval levels, each with its icon, its words and a tick on the one in force; the widest is drawn as a risk. Choosing one sets
/// THIS session's level (fully automatic asks first, `AutomaticConfirmation`); the composer closes the sheet once the change went
/// through with nothing to say, and keeps it open over a note (it applies when the turn ends, or why it was not made). A session that
/// carries no level this phone knows follows its environment's: it says so, and picking one gives the session its own.
struct PermissionSheet: View {
    let current: PermissionLevel?
    var chat = false
    /// The session's agent has a plan mode.
    var plans = false
    /// The levels that mean something else for the session's agent (`ComposerOffers.levelNotes`).
    var notes: [String: String] = [:]
    /// The level picked; `confirmed` is true only for fully automatic, after its confirmation.
    var onPick: (PermissionLevel, _ confirmed: Bool) -> Void = { _, _ in }
    /// The computer that runs the session, named where the session follows its level.
    var computerName: String?
    /// What the last change said (applies when the turn ends; or why it could not be made), under the rows.
    var note: String?
    let onDone: () -> Void
    @State private var confirming = false
    @State private var more = false
    @Environment(\.personalShard) private var design

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                VStack(spacing: 4) {
                    Text(ComposerControls.permissionQuestion(chat: chat)).font(.headline).multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    // Our link: the person's own colour, underlined (MOSS has no blue). It opens a short note in place.
                    Button { withAnimation(.snappy(duration: 0.2)) { more.toggle() } } label: {
                        Text("Learn more").font(.subheadline).underline().foregroundStyle(PersonColour.link(for: design))
                            .frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("permission-learn-more")
                    if more {
                        Text(ComposerControls.permissionMore(chat: chat)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                            .padding(.horizontal, 8).padding(.bottom, 8)
                            .accessibilityIdentifier("permission-more")
                    }
                }
                .padding(.top, 22).padding(.horizontal, 12).padding(.bottom, 6)
                VStack(spacing: 0) {
                    let levels = PermissionLevel.choices(chat: chat, current: current, plans: plans)
                    ForEach(Array(levels.enumerated()), id: \.element.id) { i, level in
                        Button { pick(level) } label: { row(level) }
                            .buttonStyle(.plain)
                            .accessibilityLabel(level.title(chat: chat))
                            .accessibilityHint(level.detail(chat: chat, notes: notes))
                            .accessibilityAddTraits(level == current ? .isSelected : [])
                            .accessibilityIdentifier("permission-\(level.rawValue)")
                        if i < levels.count - 1 { Divider().padding(.leading, 56) }
                    }
                }
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                if let note {
                    Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .padding(.top, 14).padding(.horizontal, 12)
                        .accessibilityIdentifier("permission-note")
                }
                if current == nil {
                    Text(ComposerControls.followsLine(computerName))
                        .font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .padding(.top, 14).padding(.horizontal, 12)
                        .accessibilityIdentifier("permission-follows-line")
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 20)
        }
        .scrollBounceBehavior(.basedOnSize)
        .sheet(isPresented: $confirming) {
            AutomaticConfirmation(chat: chat, onConfirm: { confirming = false; onPick(.automatic, true) }, onCancel: { confirming = false })
        }
        .presentationBackground(Color(uiColor: .systemBackground))
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer-permission-sheet")
    }

    private func pick(_ level: PermissionLevel) {
        guard level != current else { onDone(); return }
        if level.needsConfirmation { confirming = true } else { onPick(level, false) }
    }

    private func row(_ level: PermissionLevel) -> some View {
        let ink: Color = level.isWidest ? Theme.waitingText : .primary
        return HStack(spacing: 14) {
            MossGlyph(level.symbol, size: 23, relativeTo: .title3).foregroundStyle(ink).frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(level.title(chat: chat)).font(.body).foregroundStyle(ink).multilineTextAlignment(.leading)
                Text(level.detail(chat: chat, notes: notes)).font(.subheadline).foregroundStyle(level.isWidest ? Theme.waitingText : Theme.subtle).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 8)
            if level == current { MossGlyph(.check, size: 18).foregroundStyle(.primary) }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .contentShape(.rect)
    }
}

/// Asked before the fully automatic level is set: it never asks again, so the person says yes once, plainly.
struct AutomaticConfirmation: View {
    var chat = false
    let onConfirm: () -> Void
    let onCancel: () -> Void
    @State private var height: CGFloat = 340
    var body: some View {
        VStack(spacing: 16) {
            MossGlyph(.shieldAlert, size: 40, relativeTo: .title).foregroundStyle(Theme.waitingText).padding(.top, 24)
            Text("Switch to fully automatic?").font(.title3.weight(.semibold)).multilineTextAlignment(.center)
            Text(chat ? phoneText("This chat will use your connectors, plugins and other apps without asking. Your secrets and private files stay closed to it.")
                 : phoneText("This session will run commands and change files without asking. It works in any folder, on the network and with the tools you are signed in to."))
                .font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).padding(.horizontal, 8)
            VStack(spacing: 10) {
                Button(action: onConfirm) {
                    Text("Switch to fully automatic").font(.body.weight(.semibold)).foregroundStyle(Color(uiColor: .systemBackground))
                        .frame(maxWidth: .infinity, minHeight: 50).background(Theme.inverse, in: Capsule())
                }
                .buttonStyle(.plain).accessibilityIdentifier("automatic-confirm")
                Button(action: onCancel) {
                    Text("Cancel").font(.body.weight(.semibold)).foregroundStyle(.primary)
                        .frame(maxWidth: .infinity, minHeight: 50).background(Theme.softButton, in: Capsule())
                }
                .buttonStyle(.plain).accessibilityIdentifier("automatic-cancel")
            }
            .padding(.top, 4)
        }
        .padding(.horizontal, 20).padding(.bottom, 16)
        // The sheet is as tall as its content (measured), with the bottom safe area's room added.
        .background(GeometryReader { Color.clear.preference(key: ConfirmationHeight.self, value: $0.size.height) })
        .onPreferenceChange(ConfirmationHeight.self) { if $0 > 0 { height = $0 + 34 } }
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
        .accessibilityIdentifier("automatic-confirmation")
    }
}

/// The confirmation's content height, read so its sheet is no taller than what it holds.
private struct ConfirmationHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
