import SwiftUI

// The composer's controls in MOSS Code: the session's model with its effort, and its approval level, in the composer itself (the
// plus keeps adding things to a message). Neutral and ours: Apple's glass and sheets, no orange and no blue.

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
        case .automatic: "bolt.shield"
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
}

// MARK: The row's two buttons

/// The model and its effort, as the lower row shows them: the model plain, the effort beside it in grey.
struct ModelEffortChip: View {
    /// The space between the model's name (where its fade ends) and the effort word, at every text size.
    static let gap: CGFloat = 12
    let model: String
    let effort: String?
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            // The name gives up room, never the gap: the effort word keeps its own width and a clear gap (the name's last letters fade out, so the
            // gap that is seen is wider than the spacing).
            HStack(spacing: ModelEffortChip.gap) {
                Text(model).font(.subheadline.weight(.medium)).foregroundStyle(.primary).fadesWhenLong(wrapLines: 1, alwaysFade: true)
                if let effort { Text(effort.capitalized).font(.subheadline).foregroundStyle(Theme.subtle).fixedSize().layoutPriority(1) }
            }
            .lineLimit(1)
            .dynamicTypeSize(...ComposerMetrics.fieldCap)
            .padding(.horizontal, 10).frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Model and effort")
        .accessibilityValue([model, effort?.capitalized].compactMap { $0 }.joined(separator: ", "))
        .accessibilityIdentifier("composer-model")
    }
}

/// The session's approval level shown by its own icon (the sheet's: eye, hand, shield with a check, clipboard, bolt), opening the
/// level sheet. With no level this phone knows, a plain shield that says the session follows its computer's level.
struct PermissionButton: View {
    let level: PermissionLevel?
    var computerName: String?
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: level?.symbol ?? "shield")
                .font(.body.weight(.medium)).foregroundStyle(.primary)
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

/// One stop per effort level, in the order and number the model offers. Tap a stop or drag the knob.
struct EffortSlider: View {
    let levels: [String]
    let selected: String?
    let onSelect: (String) -> Void

    private let height: CGFloat = 52, inset: CGFloat = 6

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
            let knob = height - inset * 2
            let span = max(geo.size.width - inset * 2 - knob, 1)
            let step = levels.count > 1 ? span / CGFloat(levels.count - 1) : 0
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.softButton)
                // What is chosen so far, up to the knob.
                Capsule().fill(Theme.inverse).frame(width: inset * 2 + knob + step * CGFloat(index))
                ForEach(levels.indices, id: \.self) { i in
                    Circle().fill(i <= index ? Color(uiColor: .systemBackground).opacity(0.55) : Color.primary.opacity(0.28))
                        .frame(width: 8, height: 8)
                        .position(x: inset + knob / 2 + step * CGFloat(i), y: height / 2)
                }
                Circle().fill(Color(uiColor: .systemBackground)).frame(width: knob, height: knob)
                    .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
                    .offset(x: inset + step * CGFloat(index))
            }
            .frame(height: height)
            .contentShape(Capsule())
            .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                guard !levels.isEmpty, step > 0 else { return }
                let i = Self.stop(at: g.location.x, width: geo.size.width, count: levels.count)
                if levels[i] != selected { onSelect(levels[i]) }
            })
            .animation(.snappy(duration: 0.18), value: index)
        }
        .frame(height: height)
        .accessibilityElement()
        .accessibilityLabel("Effort")
        .accessibilityValue(selected?.capitalized ?? "")
        .accessibilityAdjustableAction { direction in
            let next = direction == .increment ? index + 1 : index - 1
            if levels.indices.contains(next) { onSelect(levels[next]) }
        }
        .accessibilityIdentifier("composer-effort-slider")
    }
}

// MARK: Sheets

/// The model, its effort ("Intelligence") and its speed, each as a menu: what the slider's title opens.
struct ModelEffortSheet: View {
    @Bindable var model: ConversationModel
    let onDone: () -> Void

    private var offers: ComposerOffers { model.offers ?? ComposerOffers() }
    private var groups: [ModelGroup] { ModelGroup.groups(offers.models) }
    private var group: ModelGroup? { ModelGroup.group(of: offers.model, in: groups) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if !groups.isEmpty {
                        Picker("Model", selection: Binding(get: { group?.id ?? "" }, set: { id in
                            if let g = groups.first(where: { $0.id == id }) { Task { await model.setModel(g.base) } }
                        })) {
                            ForEach(groups) { g in Text(g.title).tag(g.id) }
                        }
                    }
                    if !offers.efforts.isEmpty {
                        Picker("Intelligence", selection: Binding(get: { offers.effort ?? "" }, set: { level in Task { await model.setEffort(level) } })) {
                            ForEach(offers.efforts, id: \.self) { Text($0.capitalized).tag($0) }
                        }
                    }
                }
                if let g = group, g.hasModes {
                    Section {
                        Picker("Speed", selection: Binding(get: { offers.model ?? "" }, set: { id in
                            if let s = g.speeds.first(where: { $0.choice.id == id }) { Task { await model.setModel(s.choice) } }
                        })) {
                            ForEach(g.speeds) { Text($0.label).tag($0.choice.id) }
                        }
                    }
                }
                if let note = model.changeNote {
                    Section { Text(note).font(.footnote).foregroundStyle(Theme.subtle) }
                }
            }
            .pickerStyle(.menu)
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("composer-model-sheet")
    }
}

/// The approval levels, each with its words and a tick on the one in force. Read only while `ComposerControls.phoneMaySetPermission`
/// is off; with it on, a row is a button, and the fully automatic one asks first (`AutomaticConfirmation`).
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

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 0) {
                    VStack(spacing: 0) {
                        ForEach(Array(PermissionLevel.allCases.enumerated()), id: \.element.id) { i, level in
                            Button { pick(level) } label: { row(level) }
                                .buttonStyle(.plain)
                                .disabled(!canChange)
                                .accessibilityLabel(level.title)
                                .accessibilityHint(level.detail)
                                .accessibilityAddTraits(level == current ? .isSelected : [])
                                .accessibilityIdentifier("permission-\(level.rawValue)")
                            if i < PermissionLevel.allCases.count - 1 { Divider().padding(.leading, 56) }
                        }
                    }
                    .background(Theme.softButton, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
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
                .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 20)
            }
            .navigationTitle("How should actions be approved?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
            .sheet(isPresented: $confirming) {
                AutomaticConfirmation(onConfirm: { confirming = false; onPick(.automatic, true) }, onCancel: { confirming = false })
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("composer-permission-sheet")
    }

    private func pick(_ level: PermissionLevel) {
        guard canChange, level != current else { return }
        if level.needsConfirmation { confirming = true } else { onPick(level, false) }
    }

    private func row(_ level: PermissionLevel) -> some View {
        HStack(spacing: 14) {
            Image(systemName: level.symbol).font(.title3).foregroundStyle(.primary).frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(level.title).font(.body).foregroundStyle(.primary).multilineTextAlignment(.leading)
                Text(level.detail).font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.leading)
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
            Image(systemName: "exclamationmark.shield").font(.system(size: 40, weight: .regular)).foregroundStyle(.primary).padding(.top, 24)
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
