import SwiftUI

/// Behind MOSS's bell: what waits for the person, then what the engine has to say, a line each. A press opens a line in place: what it
/// is about, and its answers. One is open at a time.
struct NotificationsSheet: View {
    @Bindable var cards: CardsModel
    let notices: NoticesModel
    let bot: (Card) -> Bot?
    /// A coding agent's session, to show from its card.
    var session: (String) async -> ConversationModel? = { _ in nil }
    let onDone: () -> Void
    /// The card that is open as the sheet comes up, by its id.
    var opens: String?
    @State private var open: String?
    @State private var linked: LinkedConversation?
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 6) {
                    if cards.loadFailed { UnreachableNotice(onRetry: { Task { await cards.load() } }).padding(14).modifier(NotificationGround()) }
                    // In the order they came: a new one never moves the list under the person's finger.
                    ForEach(cards.cards) { card in
                        let whose = bot(card), id = "card-" + card.id
                        NotificationRow(title: Sealed.visible(card.about?.question ?? cardWords(card.heading)), whose: whose?.name ?? (card.bot == nil && card.session == nil ? cards.place(of: card) ?? "MOSS" : phoneText("A bot")), isOpen: open == id, onPress: { press(id) },
                                        titled: { cards.sighted(card, on: $0) }, seenKey: card.hash) {
                            if let whose { BotPicture(bot: whose, size: 30) } else { NotificationSign(.hand) }
                        } more: {
                            CardView(card: card, in: cards, accent: whose.flatMap { CardPalette.customPin($0.face?.color) ?? CardPalette.botAccent(name: $0.name, face: $0.face) }).underItsTitle()
                        }
                    }
                    if let why = notices.dismissalError, !notices.notices.isEmpty { Text(verbatim: why).font(.footnote) }
                    ForEach(notices.notices.warningsFirst) { n in
                        let id = "notice-" + n.id, tint = n.warning.map(CardTint.init)
                        NotificationRow(title: PhoneWords.current.told(n.told, n.text, n.warning?.code), whose: "MOSS", isOpen: open == id, onPress: { press(id) }, tint: tint) { NotificationSign(n.warning == nil ? .info : .alert, tint: tint) } more: {
                            VStack(alignment: .leading, spacing: 12) {
                                if let said = n.said { Text(verbatim: PhoneWords.current.told(n.toldSaid, said, n.warning?.code)).font(.body).foregroundStyle(tint?.ink ?? .primary).fixedSize(horizontal: false, vertical: true) }
                                if let detail = n.detail { Text(detail).font(.subheadline).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                                let dismiss = Button { move { Task { await notices.dismiss(n.id) } } } label: { Text(phoneText(NoticeWords.dismiss)).frame(maxWidth: .infinity).foregroundStyle(tint?.ink ?? Theme.subtle) }
                                if let tint { dismiss.buttonStyle(TintedButton(ink: tint.ink)) } else { dismiss.buttonStyle(.bordered).tint(Theme.subtle) }
                            }
                        }
                    }
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
                .cardContent()
            }
            .cardViewport(cards)
            .background(Theme.drawer)
            .overlay {
                if !cards.loaded { DaybreakConnecting(loading: phoneText("Checking requests"), retry: { await cards.load() }) }
                else if cards.cards.isEmpty, notices.notices.isEmpty, !cards.loadFailed {
                    EmptyLine(phoneText("When a bot needs your answer, it shows up here."))
                }
            }
            .navigationTitle("Notifications")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(action: onDone) { MossGlyph(.close, size: 22) }.accessibilityLabel("Close") } }
        }
        .modifier(ShowsLinked(linked: $linked, cards: cards, open: openSession))
        .task {
            if open == nil, let opens { open = "card-" + opens }
            cards.start(); await notices.openedList()
        }
        .onChange(of: notices.unseen) { _, now in if now > 0 { Task { await notices.openedList() } } }
    }

    private func openSession(_ id: String) async -> Bool {
        guard let model = await session(id) else { return false }
        linked = LinkedConversation(id: id, model: model)
        return true
    }
    private func press(_ id: String) { move { open = open == id ? nil : id } }
    private func move(_ change: () -> Void) { withAnimation(still || Motion.stillForTests ? nil : .smooth(duration: 0.3), change) }
}

/// A card that belongs to no conversation shows itself, in a line over whatever page is open: a press opens it. It goes once the card is answered, here or
/// anywhere. Of several, the one that came first stands here, with how many there are.
struct LooseCardLine: ViewModifier {
    let cards: CardsModel
    /// Its page is open already.
    let covered: Bool
    let bars: Bool
    var presented: String? = nil
    let open: (Card) -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    func body(content: Content) -> some View {
        let loose = covered ? [] : cards.loose.filter { $0.id != presented }
        content.modifier(OverThePage(bars: bars) {
            if let card = loose.first {
                Button { open(card) } label: {
                    HStack(spacing: 12) {
                        NotificationSign(.hand)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: Sealed.visible(card.about?.question ?? cardWords(card.heading))).font(.subheadline.weight(.medium)).foregroundStyle(.primary).fadesWhenLong(wrapLines: 2)
                            Text(loose.count > 1 ? phoneText("Needs you ({0})", loose.count) : phoneText("Needs your answer")).font(.footnote).foregroundStyle(Theme.subtle)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        MossGlyph(.chevronRight, size: 16).foregroundStyle(Theme.subtle)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 10).modifier(NotificationGround()).contentShape(.rect)
                }
                .buttonStyle(.plain).hoverEffect(.highlight)
                .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 10)
                .transition(.opacity)
                .accessibilityIdentifier("loose-card")
            }
        })
        .animation(still || Motion.stillForTests ? nil : .smooth(duration: 0.3), value: loose.first?.id)
    }
}

/// Something that stands over a whole page, which makes room for it. A page with the system's bar on top (`bars`) is moved down, its bar too, which a
/// safe area from outside its navigation doesn't move; one that draws its own top keeps its ground up to the screen's edge.
struct OverThePage<Line: View>: ViewModifier {
    let bars: Bool
    @ViewBuilder let line: Line
    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            if bars { VStack(spacing: 0) { line }.frame(maxWidth: .infinity).background { Color(uiColor: .systemBackground).ignoresSafeArea(edges: .top) } }
            content.safeAreaInset(edge: .top, spacing: 0) { if !bars { VStack(spacing: 0) { line } } }
        }
    }
}

/// One line: whose it is, what it is, and an arrow. Open, the whole of its title, and the rest under it.
private struct NotificationRow<Sign: View, More: View>: View {
    let title: String
    let whose: String
    let isOpen: Bool
    let onPress: () -> Void
    /// The report that the open row's title has been on screen (a card's answers wait for it).
    var titled: ((String) -> Void)?
    var seenKey = ""
    /// A warning's colours; nil: the plain card.
    var tint: CardTint?
    @ViewBuilder let sign: () -> Sign
    @ViewBuilder let more: () -> More

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: onPress) {
                HStack(spacing: 12) {
                    sign().frame(width: 32, height: 32).accessibilityHidden(true)
                    Group {
                        if isOpen { Text(title).fixedSize(horizontal: false, vertical: true) } else { Text(title).fadesWhenLong(wrapLines: nil) }
                    }
                    .font(.body).foregroundStyle(tint?.ink ?? Color.primary).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .overlay(alignment: .top) { if isOpen, let titled { Color.clear.frame(height: 12).whenSeen(titled).id(seenKey) } }
                    MossGlyph(.chevronDown, size: 18).foregroundStyle(tint?.ink ?? Theme.subtle).rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .padding(.leading, 12).padding(.trailing, 16).padding(.vertical, 12)
                .frame(minHeight: 56).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(whose): \(title)").accessibilityValue(isOpen ? phoneText("Open") : phoneText("Closed"))
            if isOpen { more().padding(.horizontal, 16).padding(.bottom, 16).transition(.opacity) }
        }
        .modifier(NotificationGround(tint: tint))
    }
}

/// A warning's own button: the system's one lays so much of the colour under its word that red on light is hard to read.
private struct TintedButton: ButtonStyle {
    let ink: Color
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.padding(.horizontal, 12).padding(.vertical, 7).background(ink.opacity(configuration.isPressed ? 0.2 : 0.1), in: Capsule()).contentShape(.capsule)
    }
}

private struct NotificationSign: View {
    let icon: MossIcon
    let tint: CardTint?
    init(_ icon: MossIcon, tint: CardTint? = nil) { self.icon = icon; self.tint = tint }
    var body: some View { MossGlyph(icon, size: 20).foregroundStyle(tint?.ink ?? Theme.subtle).frame(width: 32, height: 32).background(tint?.ground ?? Theme.softButton, in: Circle()) }
}

private struct NotificationGround: ViewModifier {
    var tint: CardTint?
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous)
        if let tint {
            content.background(tint.ground, in: shape).clipShape(shape)
                .overlay { shape.strokeBorder(tint.rim, lineWidth: BubbleRim.width).allowsHitTesting(false).accessibilityHidden(true) }
        } else {
            content.background(Color(uiColor: .secondarySystemGroupedBackground), in: shape).clipShape(shape).cardRim(ChatRhythm.radius)
        }
    }
}
