import SwiftUI

/// A light round button, as in the owner's reference: glass, 40 pt, with a 44 pt touch area.
struct RoundButton: View {
    let symbol: String
    let label: String
    var badge: Int = 0
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: 40, height: 40)
                .glassEffect(.regular.interactive(), in: .circle)
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        // The count as a picture, the numbered circle symbol in white on the readable orange: a text's
                        // frame always took in the canvas round the circle's edge (the contrast audit read the white
                        // corners as its ground). The button's label says the count; past 50 it shows a plus.
                        Image(systemName: badge <= 50 ? "\(badge).circle.fill" : "plus.circle.fill")
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(.white, Theme.waitingFill)
                            .font(.system(size: 18, weight: .bold))
                            .frame(width: 18, height: 18)
                            .offset(x: 6, y: -4)
                            .accessibilityHidden(true)
                    }
                }
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// The top row of both apps: the person's avatar (Settings) at the left; the bell (only while something waits), search and plus at the right.
struct TopBar: View {
    let waiting: Int
    let plusLabel: String
    let onSettings: () -> Void
    let onBell: () -> Void
    let onSearch: () -> Void
    let onPlus: () -> Void
    var body: some View {
        HStack(spacing: 6) {
            Button(action: onSettings) {
                Text("Y").font(.system(size: 18, weight: .semibold)).foregroundStyle(Color(uiColor: .systemBackground))
                    .frame(width: 40, height: 40).background(Color.primary, in: Circle())
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel("Settings")
            Spacer(minLength: 8)
            if waiting > 0 { RoundButton(symbol: "bell", label: waiting == 1 ? "1 thing needs you" : "\(waiting) things need you", badge: waiting, action: onBell) }
            RoundButton(symbol: "magnifyingglass", label: "Search", action: onSearch)
            RoundButton(symbol: "plus", label: plusLabel, action: onPlus)
        }
        .padding(.top, 2)
    }
}

/// A first screen's fixed top: the top row, and the search field while searching, on the same header a bot's conversation has
/// (`BotTopBar`): an opaque band in the page colour, then a soft fade. It is a `safeAreaBar`, so the list scrolls under it and
/// its first row starts below it; the list is cleared of the fade at rest (`ListTopChrome`). Read first by VoiceOver.
struct ListTop<Content: View>: View {
    /// The soft fade below the band; the list's first row starts below it.
    static var fade: CGFloat { 28 }
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(spacing: 0) { content() }
            .padding(.horizontal, 20)
            .padding(.bottom, 4)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("list-top")
            .background(alignment: .top) {
                VStack(spacing: 0) {
                    Color(uiColor: .systemBackground)
                    LinearGradient(colors: [Color(uiColor: .systemBackground), Color(uiColor: .systemBackground).opacity(0)], startPoint: .top, endPoint: .bottom)
                        .frame(height: Self.fade)
                }
                .padding(.bottom, -Self.fade)
                .ignoresSafeArea(edges: .top)
            }
    }
}

/// A first screen's list under its fixed top (`ListTop`): the top as a `safeAreaBar`, the list's content kept clear of its fade.
struct ListTopChrome<Top: View>: ViewModifier {
    @ViewBuilder let top: () -> Top
    @Environment(\.conversationScrollBy) private var scrollBy
    func body(content: Content) -> some View {
        content
            .contentMargins(.top, ListTop<EmptyView>.fade, for: .scrollContent)
            .modifier(ListScrollByHook(by: scrollBy))
            .safeAreaBar(edge: .top, spacing: 0) { ListTop(content: top) }
    }
}

/// For pictures and tests (`-scrollBy`, a Debug launch argument; nil in every real run, which then adds nothing): a moment after
/// the list opens, its content moves up by `by` points.
private struct ListScrollByHook: ViewModifier {
    let by: CGFloat?
    @State private var position = ScrollPosition()
    @State private var offsetY: CGFloat = 0
    func body(content: Content) -> some View {
        if let by, by != 0 {
            content
                .scrollPosition($position)
                .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, y in offsetY = y }
                .task { try? await Task.sleep(for: .seconds(2.5)); position.scrollTo(y: offsetY + by) }
        } else {
            content
        }
    }
}

extension View {
    /// A first screen's fixed top over its list (`ListTop`).
    func listTop<Top: View>(@ViewBuilder _ top: @escaping () -> Top) -> some View { modifier(ListTopChrome(top: top)) }
}

struct SearchField: View {
    @Binding var text: String
    let prompt: String
    let onCancel: () -> Void
    @FocusState private var focused: Bool
    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField(prompt, text: $text).focused($focused).submitLabel(.search).autocorrectionDisabled()
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Theme.softButton, in: Capsule())
            Button("Cancel", action: onCancel).foregroundStyle(.primary)
        }
        .onAppear { focused = true }
    }
}

/// The dot at a face's lower right: blue for unread.
struct UnreadDot: View {
    let size: CGFloat
    var body: some View {
        Circle().fill(Theme.unreadDot).frame(width: size, height: size)
            .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2))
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

/// What the plus does in MOSS: make a bot. A name, and a model with the computer's default preselected.
struct NewBotSheet: View {
    @Bindable var model: NewBotModel
    let computer: String?
    let onCreated: (Bot) -> Void
    let onCancel: () -> Void
    @FocusState private var nameFocused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $model.name).focused($nameFocused).textInputAutocapitalization(.words).submitLabel(.done)
                } footer: { Text("The bot is made on \(computer ?? "your computer") and its conversation opens here.") }
                Section("Model") {
                    if model.loading { ProgressView() }
                    else if let o = model.options, !o.models.isEmpty {
                        // Each model once; a model with faster modes offers them in a Speed choice under it.
                        let groups = ModelGroup.groups(o.models)
                        let current = model.model ?? o.defaultModel ?? ""
                        let group = ModelGroup.group(of: current, in: groups)
                        Picker("Model", selection: Binding(get: { group?.base.id ?? current }, set: { model.model = $0 })) {
                            ForEach(groups) { g in Text(g.title).tag(g.base.id) }
                        }
                        .pickerStyle(.menu)
                        if let g = group, g.hasModes {
                            Picker("Speed", selection: Binding(get: { current }, set: { model.model = $0 })) {
                                ForEach(g.speeds) { sp in Text(sp.label).tag(sp.choice.id) }
                            }
                            .pickerStyle(.segmented)
                        }
                    }
                }
                if let e = model.errorText {
                    Section { Label(e, systemImage: "exclamationmark.circle").font(.footnote).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle("New bot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") { Task { if let b = await model.create() { onCreated(b) } } }.disabled(!model.canCreate)
                }
            }
            .task { await model.load(); nameFocused = true }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The gathered list of cards, behind the bell.
struct NeedsYouSheet: View {
    let cards: CardsModel
    let who: (Card) -> String
    let onDone: () -> Void
    var body: some View {
        NavigationStack {
            CardsScreen(model: cards, who: who)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
        }
    }
}
