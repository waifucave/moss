import SwiftUI

/// A light round button, as in the owner's reference: glass, 40 pt, with a 44 pt touch area.
struct RoundButton: View {
    let icon: MossIcon
    let label: String
    /// Something waits behind it.
    var dot = false
    var size: CGFloat = 22
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            MossGlyph(icon, size: size)
                .dynamicTypeSize(...DynamicTypeSize.large)
                .foregroundStyle(.primary)
                .modifier(NewDot(shown: dot, size: size))
                .frame(width: 44, height: 44)
                .glassEffect(.regular.interactive(), in: .circle)
                .contentShape(.hoverEffect, .circle).hoverEffect(.highlight)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// A first screen's list under the system's navigation bar. For pictures and tests (`-scrollTo <row id>`, a Debug launch
/// argument; nil in every real run): that row is put at the top as soon as the list has it, and again once the list stands.
struct LaunchScroll: ViewModifier {
    @Environment(\.conversationScrollTo) private var scrollTo
    func body(content: Content) -> some View {
        ScrollViewReader { proxy in
            content
                .task(id: scrollTo) { if let id = scrollTo { for wait in [0.2, 0.3, 0.5, 1.5] { try? await Task.sleep(for: .seconds(wait)); proxy.scrollTo(id, anchor: .top) } } }
        }
    }
}

extension View {
    func launchScroll() -> some View { modifier(LaunchScroll()) }
}

/// For pictures (`-searchOpen`, Debug): the first screen opens with its search field active.
private struct SearchOpensKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    var searchOpensAtLaunch: Bool { get { self[SearchOpensKey.self] } set { self[SearchOpensKey.self] = newValue } }
}

struct SearchField: View {
    @Binding var text: String
    let prompt: String
    let onCancel: () -> Void
    @FocusState private var focused: Bool
    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                MossGlyph(.search, size: 18).foregroundStyle(.secondary).accessibilityHidden(true)
                TextField(prompt, text: $text).focused($focused).submitLabel(.search).autocorrectionDisabled()
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Theme.softButton, in: Capsule())
            Button("Cancel", action: onCancel).foregroundStyle(.primary)
        }
        .onAppear { focused = true }
    }
}

/// The dot at a face's lower right: ink, for unread.
struct UnreadDot: View {
    let size: CGFloat
    var body: some View {
        Circle().fill(Theme.unreadDot).frame(width: size, height: size)
            .overlay(Circle().stroke(Theme.drawer, lineWidth: 2))
            .accessibilityHidden(true)
    }
}

/// "Needs you", before a row's last line.
struct NeedsYouTag: View {
    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(Theme.waiting).frame(width: 7, height: 7)
            Text("Needs you").fontWeight(.medium).foregroundStyle(Theme.waitingText)
        }
        .accessibilityHidden(true)
    }
}

/// What the plus does in MOSS: make a bot. A name, what it should do, and a model with the computer's default preselected.
struct NewBotSheet: View {
    @Bindable var model: NewBotModel
    let computer: String?
    let onCreated: (Bot) -> Void
    let onCancel: () -> Void
    @FocusState private var nameFocused: Bool

    var body: some View {
        NavigationStack {
            CardList {
                // Nothing on the sheet answers until the environment does: it says what is going on.
                if model.creating {
                    Section {
                        HStack(spacing: 10) { ProgressView(); Text("Making the bot") }
                            .accessibilityElement(children: .combine).accessibilityIdentifier("new-bot-making")
                    }
                }
                Section {
                    TextField("Name", text: $model.name, prompt: Text("Name").foregroundStyle(Theme.subtle)).focused($nameFocused).textInputAutocapitalization(.words).submitLabel(.done)
                } footer: { Text(phoneText("The bot is made on {0} and its conversation opens here.", computer ?? phoneText("your environment"))).foregroundStyle(Theme.subtle).cardNote() }
                Section {
                    TextField("What should it do?", text: $model.task, prompt: Text("What should it do?").foregroundStyle(Theme.subtle), axis: .vertical).lineLimit(3...8).padding(.vertical, 8)
                        .accessibilityLabel("What should it do?").accessibilityIdentifier("new-bot-task")
                } footer: { Text("Optional. You can change it later in its settings.").foregroundStyle(Theme.subtle).cardNote() }
                Section {
                    if model.loading { DaybreakConnecting(loading: phoneText("Loading models"), compact: true, retry: { await model.load() }) }
                    else if let o = model.options, !o.models.isEmpty {
                        // Each model once; a model with faster modes offers them in a Speed choice under it.
                        let groups = ModelGroup.groups(o.models)
                        let current = model.model ?? o.defaultModel ?? ""
                        let group = ModelGroup.group(of: current, in: groups)
                        Picker("Model", selection: Binding(get: { group?.base.id ?? current }, set: { model.model = $0 })) {
                            ForEach(groups) { g in Text(g.row).tag(g.base.id) }
                        }
                        .pickerStyle(.menu)
                        if let g = group, g.hasModes {
                            Picker("Speed", selection: Binding(get: { current }, set: { model.model = $0 })) {
                                ForEach(g.speeds) { sp in Text(sp.label).tag(sp.choice.id) }
                            }
                            .pickerStyle(.segmented)
                        }
                    }
                } header: { FormHeader(phoneText("Model")) }
                if let e = model.errorText {
                    Section { Label(phoneText(e), moss: .alert).foregroundStyle(Theme.subtle).cardNote() }
                }
            }
            .navigationTitle("New bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Once asked for, the bot is being made: neither Cancel nor a swipe would stop it.
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel).disabled(model.creating) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") { Task { if let b = await model.create() { onCreated(b) } } }.disabled(!model.canCreate)
                }
            }
            .task { await model.load(); nameFocused = true }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(model.creating)
    }
}

/// The gathered list of cards, behind the bell.
struct NeedsYouSheet: View {
    let cards: CardsModel
    let who: (Card) -> String
    var only: String?
    var accent: (Card) -> String? = { _ in nil }
    let onDone: () -> Void
    var body: some View {
        NavigationStack {
            CardsScreen(model: cards, who: who, only: only, accent: accent)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(action: onDone) { MossGlyph(.close, size: 22) }.accessibilityLabel("Close") } }
        }
    }
}

/// Shared settings and picker rows. List retains system search, swipe actions and VoiceOver navigation.
struct PhoneList<Content: View>: View {
    /// Shows what lies under it (a list in the strip beside the page).
    var clear = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        List {
            content()
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets(top: 7, leading: 22, bottom: 7, trailing: 22))
                .listSectionSeparator(.hidden)
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 48)
        .environment(\.headingStays, true)
        .scrollContentBackground(.hidden)
        .background(clear ? Color.clear : Color(uiColor: .systemBackground))
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .toolbarBackground(.hidden, for: .navigationBar)
        .tint(Theme.accent)
    }
}

/// A dot at a sign's upper right, never a number; the sign is cut out round it, so the ground shows as its rim.
struct NewDot: ViewModifier {
    let shown: Bool
    let size: CGFloat
    func body(content: Content) -> some View {
        if shown {
            content
                .mask { Rectangle().overlay { spot(size * 0.55).blendMode(.destinationOut) }.compositingGroup() }
                .overlay { spot(size * 0.36).foregroundStyle(Theme.waiting) }
        } else { content }
    }
    private func spot(_ side: CGFloat) -> some View {
        Circle().frame(width: side, height: side).offset(x: size * 0.36, y: -size * 0.33).accessibilityHidden(true)
    }
}
