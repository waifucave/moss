import SwiftUI

// The composer's controls in MOSS Code: the session's model with its effort as one label, and its approval level, in the composer's
// second row (the plus keeps adding things to a message). The label opens the effort slider over the blurred screen; the slider's
// title opens the model and effort sheet; the shield opens the approval levels. Neutral and ours: Apple's glass, sheets and menus,
// no blue; amber only for the widest level.

/// MOSS's approval levels, most careful first (the Mac's own words: plugins/moss/plugins/composer/client/levels.ts and strings.ts).
enum PermissionLevel: String, CaseIterable, Identifiable {
    case readOnly = "read-only", ask, askRisky = "ask-risky", acceptEdits = "accept-edits", automatic
    var id: String { rawValue }

    var title: String {
        switch self {
        case .readOnly: "Read only"
        case .ask: "Ask before every action"
        case .askRisky: "Ask before risky actions"
        case .acceptEdits: "Ask before risky actions, edits allowed"
        case .automatic: "Fully automatic"
        }
    }
    var detail: String {
        switch self {
        case .readOnly: "Looks around, never changes anything"
        case .ask: "Asks before it does anything"
        case .askRisky: "Asks only before actions that could do harm"
        case .acceptEdits: "Edits files freely, asks for the rest"
        case .automatic: "Never asks; the fences still hold"
        }
    }
    var symbol: String {
        switch self {
        case .readOnly: "eye"
        case .ask: "hand.raised"
        case .askRisky: "checkmark.shield"
        case .acceptEdits: "pencil.and.list.clipboard"
        case .automatic: "exclamationmark.shield"
        }
    }
    /// The level id `session.setLevel` takes and `SessionView.level` carries for this level (the desktop's own ids).
    var level: String {
        switch self {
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
    static func of(level: String?) -> PermissionLevel? { allCases.first { $0.level == level } }
}

enum ComposerControls {
    /// Whether the phone may set the approval level (the controller ruled on 2026-12-16 that it may). With an engine that does not offer the call the sheet
    /// says so plainly; off, the sheet is read only. The one switch: the rows, ticks and explanations are the same either way.
    static let phoneMaySetPermission = true
    /// What the sheet says when the session carries no level it knows.
    static func followsLine(_ computer: String?) -> String {
        guard let computer, !computer.isEmpty else { return "Follows your computer's level" }
        return "Follows \(computer)'s level"
    }
    static let permissionReadOnlyLine = "You can't change this from the phone yet. Change it on your computer."
    /// The approval sheet's question, and what its "Learn more" opens in place.
    static let permissionQuestion = "What may this session do without asking?"
    static let permissionMore = "The level is this session's own: your other sessions keep theirs. Cards still come for what a level asks about."
    /// The model and effort sheet's title (the desktop's own words for that menu).
    static let modelSheetTitle = "Model and effort"
    /// The open composer's hint: where the session's work happens.
    static func workHint(computer: String?) -> String? {
        guard let computer, !computer.isEmpty else { return nil }
        return "Work on \(computer)"
    }
}

/// An effort level as the phone draws it: the engine's own id, read as a word. The stops and their order are always the model's.
enum EffortWord {
    static func label(_ level: String) -> String {
        switch level {
        case "xhigh": return "Extra high"
        default: return level.prefix(1).uppercased() + level.dropFirst()
        }
    }
    /// The level that works on longer than the others (offered only where the model lists it; never a default): it can cost more.
    static func costsMore(_ level: String?) -> Bool { level == "persistent" }
    static let costsMoreLine = "Can cost more."
}

// MARK: The second row's controls

/// The model and its effort as ONE label: the model's name in the text colour, the effort after it in grey. A long one fades at its
/// end (never an ellipsis). It opens the effort slider.
struct ModelEffortLabel: View {
    let model: String
    let effort: String?
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            label
                .fadesWhenLong(wrapLines: 1, alwaysFade: true)
                .lineLimit(1)
                .dynamicTypeSize(...ComposerMetrics.fieldCap)
                .padding(.horizontal, 6).frame(minHeight: 44)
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

/// The session's approval level shown by its own icon (the levels sheet's: eye, hand, shield with a check, clipboard, shield with a
/// mark), amber only at the widest level. With no level this phone knows, a plain shield that says the session follows its computer's.
struct PermissionButton: View {
    let level: PermissionLevel?
    var computerName: String?
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: level?.symbol ?? "shield")
                .font(.body.weight(.medium))
                .foregroundStyle(level?.isWidest == true ? Theme.waitingText : Color.primary)
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(level?.title ?? ComposerControls.followsLine(computerName))
        .accessibilityHint("Approval level")
        .accessibilityIdentifier("composer-permission")
    }
}

// MARK: The effort slider

/// One stop per effort level, in the order and number the model offers. Drag the knob (it snaps stop to stop, a light tap of the
/// phone at each) or tap a stop. `onChange` follows the finger (the title reads it live); `onCommit` is called once, when it lifts.
struct EffortSlider: View {
    let levels: [String]
    let selected: String?
    let onChange: (String) -> Void
    let onCommit: (String) -> Void

    static let height: CGFloat = 52, inset: CGFloat = 6

    /// The stop a touch at `x` means, in a slider `width` wide with `count` stops (clamped to the first and the last).
    static func stop(at x: CGFloat, width: CGFloat, count: Int, height: CGFloat = 52, inset: CGFloat = 6) -> Int {
        guard count > 1 else { return 0 }
        let knob = height - inset * 2
        let step = max(width - inset * 2 - knob, 1) / CGFloat(count - 1)
        return min(max(Int(((x - inset - knob / 2) / step).rounded()), 0), count - 1)
    }
    private var index: Int { levels.firstIndex(of: selected ?? "") ?? 0 }

    var body: some View {
        GeometryReader { geo in
            let height = Self.height, inset = Self.inset
            let knob = height - inset * 2
            let span = max(geo.size.width - inset * 2 - knob, 1)
            let step = levels.count > 1 ? span / CGFloat(levels.count - 1) : 0
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.softButton)
                // What is chosen so far, up to the knob: the neutral "on" fill (MOSS has no accent colour).
                Capsule().fill(Theme.switchTint).frame(width: inset * 2 + knob + step * CGFloat(index))
                ForEach(levels.indices, id: \.self) { i in
                    Circle().fill(i <= index ? Color.white.opacity(0.45) : Color.primary.opacity(0.25))
                        .frame(width: 8, height: 8)
                        .position(x: inset + knob / 2 + step * CGFloat(i), y: height / 2)
                }
                Circle().fill(Color.white).frame(width: knob, height: knob)
                    .shadow(color: .black.opacity(0.22), radius: 3, y: 1)
                    .offset(x: inset + step * CGFloat(index))
            }
            .frame(height: height)
            .contentShape(Capsule())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { g in
                    guard !levels.isEmpty else { return }
                    let i = Self.stop(at: g.location.x, width: geo.size.width, count: levels.count)
                    if levels[i] != selected { onChange(levels[i]) }
                }
                .onEnded { g in
                    guard !levels.isEmpty else { return }
                    let i = Self.stop(at: g.location.x, width: geo.size.width, count: levels.count)
                    if levels[i] != selected { onChange(levels[i]) }
                    onCommit(levels[i])
                })
            .animation(Motion.stillForTests ? nil : .snappy(duration: 0.18), value: index)
        }
        .frame(height: Self.height)
        .sensoryFeedback(.selection, trigger: index)
        .accessibilityElement()
        .accessibilityLabel("Effort")
        .accessibilityValue(selected.map(EffortWord.label) ?? "")
        .accessibilityAdjustableAction { direction in
            let next = direction == .increment ? index + 1 : index - 1
            if levels.indices.contains(next) { onChange(levels[next]); onCommit(levels[next]) }
        }
        .accessibilityIdentifier("composer-effort-slider")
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
            let titleY = card.minY + 6
            let sliderY = card.maxY - 34
            ZStack(alignment: .topLeading) {
                backdrop(in: geo.size, around: card)
                title
                    .scaleEffect(appeared || reduceMotion ? 1 : 0.75)
                    .position(appeared || reduceMotion || label.isEmpty ? CGPoint(x: card.midX, y: titleY) : CGPoint(x: label.midX, y: label.midY))
                VStack(spacing: 8) {
                    EffortSlider(levels: levels, selected: shown ?? effort, onChange: { shown = $0 }, onCommit: commit)
                        .padding(6)
                        .glassEffect(.regular, in: .capsule)
                    if let line = noteLine {
                        Text(line).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                            .accessibilityIdentifier("composer-effort-note")
                    }
                }
                .frame(width: max(card.width - 56, 200))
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
        .accessibilityAction(.escape) { close() }
    }

    private var noteLine: String? {
        let lines = [EffortWord.costsMore(shown ?? effort) ? EffortWord.costsMoreLine : nil, note].compactMap { $0 }
        return lines.isEmpty ? nil : lines.joined(separator: " ")
    }

    private var title: some View {
        Button { onOpenSheet() } label: {
            HStack(spacing: 6) {
                (Text(modelName).foregroundStyle(.primary)
                 + Text((shown ?? effort).map { " " + EffortWord.label($0) } ?? "").foregroundStyle(Theme.subtle))
                    .font(.title3.weight(.semibold))
                    .lineLimit(1)
                Image(systemName: "chevron.right").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.subtle)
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
            .init(color: .black, location: at(card.maxY + 70)),
            .init(color: .clear, location: at(card.maxY + 170)),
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

    private var offers: ComposerOffers { model.offers ?? ComposerOffers() }
    private var groups: [ModelGroup] { ModelGroup.groups(offers.models) }
    private var group: ModelGroup? { ModelGroup.group(of: offers.model, in: groups) }

    private func modelRows(_ rows: [ModelGroup]) -> some View {
        ForEach(rows) { g in
            Button {
                if g.id != group?.id { Task { await model.setModel(g.base) } }
            } label: {
                if g.id == group?.id { Label(g.title, systemImage: "checkmark") }
                else { Text(g.title) }
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Text(ComposerControls.modelSheetTitle).font(.headline)
                .padding(.top, 24).padding(.bottom, 4)
                .accessibilityAddTraits(.isHeader)
            PhoneList {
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
                                Text("Model").foregroundStyle(Color.primary)
                                Spacer()
                                Text(group?.title ?? "").fadesWhenLong().foregroundStyle(.secondary)
                                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(.secondary)
                            }
                        }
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
                        .accessibilityIdentifier("composer-sheet-effort")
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
                        .accessibilityIdentifier("composer-sheet-speed")
                    }
                    .listRowBackground(Color.primary.opacity(0.06))
                }
                if let line = noteLine {
                    Section { Text(line).font(.footnote).foregroundStyle(Theme.subtle) }
                        .listRowBackground(Color.clear)
                }
            }
            .scrollContentBackground(.hidden)
            .pickerStyle(.menu)
            .tint(Theme.accent)
        }
        .presentationBackground(Color(uiColor: .systemBackground))
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer-model-sheet")
    }

    private var noteLine: String? {
        let lines = [EffortWord.costsMore(offers.effort) ? EffortWord.costsMoreLine : nil, model.changeNote].compactMap { $0 }
        return lines.isEmpty ? nil : lines.joined(separator: " ")
    }
}

/// The approval levels, each with its icon, its words and a tick on the one in force; the widest is drawn as a risk. Choosing one sets
/// THIS session's level (fully automatic asks first, `AutomaticConfirmation`); the composer closes the sheet once the change went
/// through with nothing to say, and keeps it open over a note (it applies when the turn ends, or why it was not made). Read only while
/// `ComposerControls.phoneMaySetPermission` is off, or when the session carries no level this phone knows.
struct PermissionSheet: View {
    let current: PermissionLevel?
    var canChange = ComposerControls.phoneMaySetPermission
    /// The level picked; `confirmed` is true only for fully automatic, after its confirmation.
    var onPick: (PermissionLevel, _ confirmed: Bool) -> Void = { _, _ in }
    /// The computer that runs the session. With no level shown (an older engine, or a value this phone does not know) the sheet says
    /// the session follows that computer's level, read only.
    var computerName: String?
    /// What the last change said (applies when the turn ends; or why it could not be made), under the rows.
    var note: String?
    let onDone: () -> Void
    @State private var confirming = false
    @State private var more = false

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                VStack(spacing: 4) {
                    Text(ComposerControls.permissionQuestion).font(.headline).multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    // Our link: the text colour, underlined (MOSS has no blue). It opens a short note in place.
                    Button { withAnimation(.snappy(duration: 0.2)) { more.toggle() } } label: {
                        Text("Learn more").font(.subheadline).underline().foregroundStyle(Theme.link)
                            .frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("permission-learn-more")
                    if more {
                        Text(ComposerControls.permissionMore).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                            .padding(.horizontal, 8).padding(.bottom, 8)
                            .accessibilityIdentifier("permission-more")
                    }
                }
                .padding(.top, 22).padding(.horizontal, 12).padding(.bottom, 6)
                VStack(spacing: 0) {
                    ForEach(Array(PermissionLevel.allCases.enumerated()), id: \.element.id) { i, level in
                        Button { pick(level) } label: { row(level) }
                            .buttonStyle(.plain)
                            .disabled(!canChange || current == nil)
                            .accessibilityLabel(level.title)
                            .accessibilityHint(level.detail)
                            .accessibilityAddTraits(level == current ? .isSelected : [])
                            .accessibilityIdentifier("permission-\(level.rawValue)")
                        if i < PermissionLevel.allCases.count - 1 { Divider().padding(.leading, 56) }
                    }
                }
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                if let note {
                    Text(note).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .padding(.top, 14).padding(.horizontal, 12)
                        .accessibilityIdentifier("permission-note")
                }
                if current == nil {
                    Text(ComposerControls.followsLine(computerName))
                        .font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .padding(.top, 14).padding(.horizontal, 12)
                        .accessibilityIdentifier("permission-follows-line")
                }
                if !canChange && current != nil {
                    Text(ComposerControls.permissionReadOnlyLine)
                        .font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .padding(.top, 14).padding(.horizontal, 12)
                        .accessibilityIdentifier("permission-readonly-line")
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 20)
        }
        .scrollBounceBehavior(.basedOnSize)
        .sheet(isPresented: $confirming) {
            AutomaticConfirmation(onConfirm: { confirming = false; onPick(.automatic, true) }, onCancel: { confirming = false })
        }
        .presentationBackground(Color(uiColor: .systemBackground))
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer-permission-sheet")
    }

    private func pick(_ level: PermissionLevel) {
        guard canChange, current != nil else { return }
        guard level != current else { onDone(); return }
        if level.needsConfirmation { confirming = true } else { onPick(level, false) }
    }

    private func row(_ level: PermissionLevel) -> some View {
        let ink: Color = level.isWidest ? Theme.waitingText : .primary
        return HStack(spacing: 14) {
            Image(systemName: level.symbol).font(.title3).foregroundStyle(ink).frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(level.title).font(.body).foregroundStyle(ink).multilineTextAlignment(.leading)
                Text(level.detail).font(.subheadline).foregroundStyle(level.isWidest ? Theme.waitingText : Theme.subtle).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 8)
            if level == current { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(.primary) }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .contentShape(.rect)
    }
}

/// Asked before the fully automatic level is set: it never asks again, so the person says yes once, plainly.
struct AutomaticConfirmation: View {
    let onConfirm: () -> Void
    let onCancel: () -> Void
    @State private var height: CGFloat = 340
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "exclamationmark.shield").font(.system(size: 40, weight: .regular)).foregroundStyle(Theme.waitingText).padding(.top, 24)
            Text("Switch to fully automatic?").font(.title3.weight(.semibold)).multilineTextAlignment(.center)
            Text("This session will run commands and change files without asking; the fences around your folders and secrets still hold.")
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
