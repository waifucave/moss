import SwiftUI

/// A pending card: small, never raw JSON. One plain sentence of what is asked, the parts it is about, and its answers.
///
/// Known or not, a card is drawn from what it holds (`Card.read`): every field under a heading, every answer a button. The engine's own
/// words (`Card.say`) come first; without them this phone's. Only a broken card offers no approval, and says what is wrong.
/// Before the answers: the environment that takes them can't be reached now.
struct CardAway: View {
    let card: Card
    var body: some View {
        if let away = card.away {
            Label(phoneText("{0} can’t be reached now. You can answer once it is back.", away), moss: .timeout)
                .font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("card-away")
        }
    }
}

/// Where a session waits for an answer this phone can't give: its environment's MOSS is too old to hand the card on.
struct AnswerThere: View {
    let environment: String
    var body: some View {
        Label(phoneText("Answer this on {0}.", environment), moss: .hand)
            .font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 6).accessibilityIdentifier("answer-there")
    }

    /// The environment to name for this session, if its card can only be answered there.
    static func place(of row: SessionRow?, linked: String?, cards: [Card]) -> String? {
        guard let row, let linked, row.computer != linked, (row.needsYou?.cards ?? 0) > 0, !cards.contains(where: { $0.session == row.id }) else { return nil }
        return row.computer
    }
}

/// Under a coding agent's card, away from its session: what opens that session. The card itself stays as it is.
struct CardSession: View {
    let session: String
    let open: @MainActor (String) async -> Bool
    @State private var opening = false
    @State private var failed = false
    var body: some View {
        Button {
            opening = true; failed = false
            Task { failed = !(await open(session)); opening = false }
        } label: {
            HStack(spacing: 6) {
                Text(failed ? phoneText("Couldn’t open it.") : phoneText("Open its session")).font(.subheadline)
                MossGlyph(.open, size: 14)
            }
            .foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, minHeight: 30).contentShape(Rectangle().inset(by: -7))
        }
        .buttonStyle(.plain).hoverEffect(.highlight).disabled(opening)
        .accessibilityIdentifier("card-session")
    }
}

extension EnvironmentValues {
    /// Opens a coding agent's session from its card; nil where the card stands in that session already.
    @Entry var openCardSession: (@MainActor (String) async -> Bool)? = nil
    /// The environment this phone is linked to.
    @Entry var linkedEnvironment: String? = nil
}

public struct CardView: View {
    let card: Card
    let busy: Bool
    let note: CardNote?
    let onAnswer: (CardOption) -> Void
    let onSettle: () -> Void
    /// Whether each option answers now (the model's word): an approve waits until read; a deny only the moment after a change.
    let ready: (CardOption) -> Bool
    /// The cut fields opened, and opening one (kept in the model, which refuses an answer until all are open).
    let opened: Set<String>
    let onOpen: (String) -> Void
    /// Why the buttons wait, in one line (the model's), and the report that the heading is on screen.
    let waitReason: String?
    let onSighted: (String) -> Void
    /// The report that an opened field's last line has been on screen.
    let onReadEnd: (String, String) -> Void
    /// A plugin OK's checkboxes: whether each is ticked now, and ticking one (kept in the model, sent with an approve).
    var ticked: (String) -> Bool = { _ in false }
    var onTick: (String) -> Void = { _ in }
    /// The report that one box of an opened cut list has been on screen (box id, surface).
    var onBoxSeen: (String, String) -> Void = { _, _ in }
    /// The bot's own colour (`CardPalette`), which its card's approvals wear as its other cards do; nil: the plain one.
    var accent: String?
    /// The app's own icon, on a card about an app, and asking for it (`AppIcons`).
    var icon: Data?
    var wantIcon: () async -> Void = {}
    var unlock: UnlockEntry?
    /// It stands under a line that says its title (`NotificationsSheet`): no title, and no ground of its own.
    private var under = false
    func underItsTitle() -> Self { var copy = self; copy.under = true; return copy }
    /// It stands in the message box (`PermissionBox`), whose ground it wears.
    private var boxed = false
    func inTheBox() -> Self { var copy = self; copy.boxed = true; return copy }
    /// Whose cards they are: its words scroll in what its answers leave of a part of the page, so the answers never have to be looked for. Nil: as high as it is.
    private var model: CardsModel?
    @Environment(\.pageBounds) private var page
    /// "Show everything": the fields the sentence already says, and a title it stands for.
    @State private var everything = false
    /// Details opened or closed by a press.
    @State private var pressedDetails: Bool?
    /// The buttons still wait after the moment every new card has: then it says why (`AccessCard` does the same).
    @State private var sayWhy = false
    @Environment(\.nowMs) private var nowOverride
    @Environment(\.openCardSession) private var openCardSession
    @Environment(\.dynamicTypeSize) private var typeSize

    /// `note` says why the card can't be answered (expired, answered elsewhere, failed); `onSettle` then dismisses it (or, after a failure, lets the person try again).
    public init(card: Card, busy: Bool = false, note: CardNote? = nil, ready: @escaping (CardOption) -> Bool = { _ in true }, opened: Set<String> = [], onOpen: @escaping (String) -> Void = { _ in },
                waitReason: String? = nil, onSighted: @escaping (String) -> Void = { _ in }, onReadEnd: @escaping (String, String) -> Void = { _, _ in },
                onAnswer: @escaping (CardOption) -> Void, onSettle: @escaping () -> Void = {}) {
        self.card = card; self.busy = busy; self.note = note; self.ready = ready; self.opened = opened; self.onOpen = onOpen
        self.waitReason = waitReason; self.onSighted = onSighted; self.onReadEnd = onReadEnd
        self.onAnswer = onAnswer; self.onSettle = onSettle
    }
    /// A convenience for the cards a `CardsModel` holds: its gates, its opened fields, its answer.
    public init(card: Card, in model: CardsModel, accent: String? = nil) {
        self.init(card: card, busy: model.answering.contains(card.id), note: model.note(for: card), ready: { model.mayAnswer(card, with: $0) && ($0.kind != .approve || !UnlockCards.asks(card) || model.unlocks.read.contains(card.id)) },
                  opened: model.opened[card.id] ?? [], onOpen: { model.open($0, of: card) },
                  // An answered card on its way out says no more what it waits for.
                  waitReason: model.cards.contains { $0.id == card.id } ? model.waitReason(card) : nil, onSighted: { model.sighted(card, on: $0) }, onReadEnd: { model.readEnd($0, of: card, on: $1) },
                  onAnswer: { o in Task { await model.answer(card, with: o) } },
                  onSettle: { model.note(for: card) == .failed ? model.clearFailure(card) : model.dismiss(card) })
        self.model = model
        self.ticked = { model.isTicked($0, of: card) }
        self.onTick = { model.toggle($0, of: card) }
        self.onBoxSeen = { model.boxSeen($0, of: card, on: $1) }
        self.accent = accent
        self.icon = model.icons.icon(card.computer, card.accessRow)
        self.wantIcon = { await model.icons.want(card.computer, card.accessRow); await model.unlocks.want(card) }
        if let about = model.unlocks.about[card.id], about.field {
            unlock = UnlockEntry(about: about, said: model.unlocks.said[card.id]) { o, password in Task { await model.answer(card, with: o, password: password) } }
        }
    }
    /// It stands on its own ground, the grey of a row in Settings.
    private var alone: Bool { !(under || boxed) }
    private var unopened: Int { card.cutFields.subtracting(opened).count }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let about = card.about {
                AccessCard(card: card, about: about, icon: icon, busy: busy, note: note, ready: ready, waitReason: waitReason, onSighted: onSighted, onAnswer: onAnswer, onSettle: onSettle, accent: accent, titled: !under, unlock: unlock)
                    .task(id: card.id) { await wantIcon() }
            } else { whole }
            if note == nil, let openCardSession, let session = card.agentSession { CardSession(session: session, open: openCardSession).padding(.top, 12) }
        }
        .modifier(CardGround(bare: !alone))
        // A settled card keeps its full contrast: its note says it is settled (a faded card failed the contrast audit).
        .accessibilityElement(children: .contain)
    }

    private var whole: some View {
        parts.task(id: waitReason != nil) {
            sayWhy = false
            guard waitReason != nil, (try? await Task.sleep(for: .milliseconds(1200))) != nil else { return }
            sayWhy = true
        }
    }

    @ViewBuilder private var parts: some View {
        if let model {
            WordsOverAnswers(model: model, card: card, room: max(leastOfCard, (page.isEmpty ? 700 : page.height) * 0.62 - 32), price: note == nil ? card.price : nil, unfolded: "\(detailsShown) \(everything) \(opened.sorted().joined(separator: ","))") { words } answers: { foot }
        } else {
            VStack(alignment: .leading, spacing: 12) { words; foot }
        }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                // The heading counts as seen by its first line, wholly inside what the bars leave visible: what follows
                // down to the buttons is passed on the way to them.
                if !under {
                    Text(Sealed.visible(cardWords(card.heading))).font(.headline).fixedSize(horizontal: false, vertical: true)
                        .overlay(alignment: .top) { Color.clear.frame(height: 12).whenSeen(onSighted).id(card.hash) }
                }
                if let line = card.say?.line { Text(Sealed.visible(cardWords(line))).font(.body).foregroundStyle(Color.primary).fixedSize(horizontal: false, vertical: true) }
                ForEach(card.lines, id: \.self) { name in
                    if case .text(let t)? = card.fields[name] { cutText(t, name: name, limit: Card.Cut.text).font(.body).foregroundStyle(Color.primary) }
                }
            }
            // What it is done to stands on the card, everything else behind Details.
            ForEach(card.acts, id: \.self) { name in
                if let value = card.shown(name) { field(name, value, open: opened.contains(name), labelled: !card.saysItself(name)) }
            }
            if hasDetails { details }
            if let kids = card.children, !kids.isEmpty { checkboxes(kids) }
        }
    }

    private var foot: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let note {
                VStack(alignment: .leading, spacing: 8) {
                    Label(phoneText(note.text), moss: note == .failed ? .alert : .timeout)
                        .font(.footnote).foregroundStyle(Theme.subtle)
                    Button { onSettle() } label: { Text(note == .failed ? phoneText("Try again") : phoneText("Dismiss")).frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered).tint(.primary)
                }
            } else {
                CardAway(card: card)
                if let broken = card.broken {
                    // Broken data: what is wrong, and a no, so nobody keeps waiting on it.
                    Label(phoneText("This card can’t be approved. {0}", phoneText(broken)), moss: .alert)
                        .font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                } else if let why = (sayWhy ? waitReason : nil) ?? (unopened > 0 ? (unopened == 1 ? phoneText("Open the part cut short above first.") : phoneText("Open the {0} parts cut short above first.", unopened)) : nil) {
                    // Why the buttons wait, in one line, never silently: what is approved is what was on screen.
                    Label(phoneText(why), moss: .hand).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                }
                answers
            }
        }
    }

    private var rest: [String] { card.bodyFields.filter { !card.acts.contains($0) && card.shown($0) != nil } }
    private var hasDetails: Bool { !rest.isEmpty || !behind.isEmpty || card.always != nil || card.say?.words != nil || card.footerComputer != nil || expiryLine != nil }
    /// Something is cut short and has to be opened before the card can be allowed: then the details stand open from the start.
    private var detailsShown: Bool { pressedDetails ?? !card.cutFields.subtracting([Card.childrenField] + card.acts).isEmpty }
    /// A pill that opens what the card knows beside its question: its fields, where it runs, how long it stands.
    @ViewBuilder private var details: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button { let open = !detailsShown; withAnimation(.smooth(duration: 0.3)) { pressedDetails = open } } label: {
                HStack(spacing: 4) { Text("Details").font(.subheadline); MossGlyph(detailsShown ? .chevronUp : .chevronDown, size: 14) }
                    .foregroundStyle(Theme.subtle)
                    .padding(.leading, 12).padding(.trailing, 9).frame(minHeight: 30)
                    .background(alone ? Theme.quietButtonFill : Theme.softButton, in: Capsule())
                    .contentShape(Rectangle().inset(by: -7))
            }
            .buttonStyle(.plain).hoverEffect(.highlight)
            .accessibilityValue(detailsShown ? phoneText("Open") : phoneText("Closed")).accessibilityIdentifier("details")
            if detailsShown {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(rest, id: \.self) { name in
                        if let value = card.shown(name) { field(name, value, open: opened.contains(name), labelled: name != "detail") }
                    }
                    if everything {
                        ForEach(behind, id: \.self) { name in
                            if let value = card.shown(name) { field(name, value, open: true) }
                        }
                    }
                    if let words = card.say?.words { Text(Sealed.visible(words)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                    // What "Always" would keep.
                    if let always = card.always { Text(Sealed.visible(cardWords(always))).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                    footer
                }
                .transition(.opacity)
            }
        }
    }

    /// What "Show everything" adds: the fields the sentence says already, and the title it stands for.
    private var behind: [String] {
        guard let say = card.say else { return card.saidNames.filter { $0 != "computer" } }
        return card.saidNames.filter { !card.acts.contains($0) && ($0 != "title" || card.title != say.ask) }
    }

    /// The card's answers, each a button under its own label. A broken card keeps its refusals alone, or a "Not now" that puts it away.
    @ViewBuilder private var answers: some View {
        // What says yes first, the refusal last, as on the desktop.
        let options = card.broken == nil ? card.options.filter { $0.kind == .approve } + card.options.filter { $0.kind != .approve && $0.kind != .deny } + card.options.filter { $0.kind == .deny } : card.options.filter { $0.kind == .deny }
        if options.isEmpty {
            Button { onSettle() } label: { Text("Not now").frame(maxWidth: .infinity) }.buttonStyle(.bordered).tint(Theme.subtle)
        } else {
            (options.count > 2 || card.always != nil || typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))) {
                ForEach(options) { option in
                    // Every answer that says yes stands filled in the bot's own colour; the refusal is grey.
                    let yes = option.kind == .approve, quiet = option.kind == .deny
                    let rests = busy || card.away != nil || !ready(option) || (!quiet && unopened > 0)
                    VStack(alignment: .leading, spacing: 4) {
                        Button { onAnswer(option) } label: {
                            Text(Sealed.visible(card.phoneLabel(of: option))).frame(maxWidth: .infinity)
                                .foregroundStyle(quiet || (yes && rests) ? Theme.subtle : yes ? CardPalette.answer(accent, .ink) : Color.primary)
                        }
                        .modifier(CardButtonLook(filled: yes, rests: card.away != nil))
                        .tint(quiet ? Theme.subtle : CardPalette.answer(accent))
                        .controlSize(.regular)
                        .disabled(rests)
                        .accessibilityLabel(option.rememberAlways ? phoneText("{0}, and remember", card.phoneLabel(of: option)) : card.phoneLabel(of: option))
                        .accessibilityHint(option.kind == .approve ? phoneText("Approves this request") : quiet ? phoneText("Refuses this request") : phoneText("Answers this request"))
                    }
                }
            }
        }
    }

    @ViewBuilder private func field(_ name: String, _ value: SealedValue, open: Bool, labelled heading: Bool = true) -> some View {
        labelled(heading ? name : nil) {
            switch value {
            case .text(let t): cutText(name == "risk" ? cardWords(t) : t, name: name, limit: Card.Cut.text, open: open).font(.callout)
            // Words that came as code (a task, instructions) read as words.
            case .code(let c, _) where value.isProse: cutText(c, name: name, limit: Card.Cut.text, open: open).font(.callout)
            case .code(let c, _):
                cutText(c, name: name, limit: Card.Cut.code, open: open)
                    .font(.system(.footnote, design: .monospaced))
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(alone ? Theme.quietButtonFill : Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            case .list(let items):
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array((open ? items : Array(items.prefix(Card.Cut.items))).enumerated()), id: \.offset) { _, i in
                        whole(open ? Sealed.visible(cardWords(i)) : Sealed.cut(cardWords(i), limit: Card.Cut.line).shown).font(.callout)
                    }
                    if !open && Card.isCut(value) {
                        showAll(name, items.count > Card.Cut.items ? phoneText("Cut short: {0} more. Show all {1}", items.count - Card.Cut.items, items.count) : phoneText("Cut short. Show all"))
                    }
                    endMarker(name)
                }
            case .rows(let rows):
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array((open ? rows : Array(rows.prefix(Card.Cut.items))).enumerated()), id: \.offset) { _, r in row(r, open: open) }
                    if !open && Card.isCut(value) {
                        showAll(name, rows.count > Card.Cut.items ? phoneText("Cut short: {0} more. Show all {1}", rows.count - Card.Cut.items, rows.count) : phoneText("Cut short. Show all"))
                    }
                    endMarker(name)
                }
            case .picture(let mime, let data):
                if let image = UIImage(data: data) {
                    Group {
                        if GIFInput.matches(data) {
                            GIFFrames(id: name, load: { .bytes(data) }) { frame in Image(uiImage: frame ?? image).resizable().scaledToFit() }
                        } else { Image(uiImage: image).resizable().scaledToFit() }
                    }.frame(maxWidth: .infinity, maxHeight: 320, alignment: .leading)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .accessibilityLabel(Text(phoneText(card.label(name))))
                } else {
                    // Said, never left out: the bytes aren't a picture this phone can open.
                    Text(phoneText("A picture that doesn’t open ({0}, {1} bytes)", mime, data.count)).font(.callout)
                }
            }
        }
    }

    /// One row: its label beside a short value, above a long one.
    private func row(_ r: SealedValue.Row, open: Bool) -> some View {
        let said = cardRowWords(r.label, r.value)
        let value = open ? Sealed.visible(said.value) : Sealed.cut(said.value, limit: Card.Cut.line).shown
        let stacked = typeSize.isAccessibilitySize || r.value.count > 28 || r.value.contains("\n")
        return (stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 1)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline))) {
            Text(Sealed.visible(said.label)).foregroundStyle(Theme.subtle)
            if !stacked { Spacer(minLength: 12) }
            whole(value).multilineTextAlignment(stacked ? .leading : .trailing)
        }.font(.callout)
    }

    /// A text of any length, whole: past what one text layer holds it is laid out in pieces, cut only at a line's end (or a space).
    @ViewBuilder private func whole(_ s: String) -> some View {
        let pieces = Self.pieces(s)
        if pieces.count == 1 { Text(s) } else {
            VStack(alignment: .leading, spacing: 0) { ForEach(Array(pieces.enumerated()), id: \.offset) { _, p in Text(p) } }
        }
    }
    static func pieces(_ s: String, size: Int = 2_000) -> [String] {
        guard s.count > size else { return [s] }
        var out: [String] = [], rest = Substring(s)
        while rest.count > size {
            let head = rest.prefix(size)
            if let cut = head.lastIndex(where: \.isNewline) ?? head.lastIndex(of: " ") {
                out.append(String(head[..<cut])); rest = rest[rest.index(after: cut)...]
            } else { out.append(String(head)); rest = rest.dropFirst(size) }
        }
        out.append(String(rest))
        return out
    }

    /// A plugin OK's checkboxes, one per child, above the buttons (so passed on the way to them), as the desktop draws them:
    /// a ticked one is covered by Allow. More than eight are cut like a list, and opened and read to their end before Allow.
    @ViewBuilder private func checkboxes(_ kids: [Card.Child]) -> some View {
        let name = Card.childrenField
        let open = opened.contains(name) || kids.count <= Card.Cut.items
        let lines = card.childLines
        VStack(alignment: .leading, spacing: 2) {
            Text("Allow covers the ticked ones").font(.caption).foregroundStyle(Theme.subtle)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(open ? kids : Array(kids.prefix(Card.Cut.items)), id: \.id) { kid in
                    let on = ticked(kid.id)
                    let line = lines[kid.id] ?? kid.id
                    Button { onTick(kid.id) } label: {
                        HStack(spacing: 10) {
                            MossGlyph(on ? .checkSquare : .square)
                                .foregroundStyle(on ? Theme.accent : Theme.subtle).accessibilityHidden(true)
                            // One line of its own: its line breaks shown (⏎), so a label never starts a row that looks like another
                            // checkbox; a long label wraps under its own text, never in the boxes' column, and nothing of it is hidden.
                            Text(line).font(.callout).foregroundStyle(.primary).multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    // In an opened cut list each box reports itself seen (whole, in a settled frame): all must be, not
                    // only the list's end, before Allow (a fast scroll could pass the middle unseen).
                    .modifier(BoxSeen(active: opened.contains(name) && kids.count > Card.Cut.items, long: line.count > Card.Cut.checkboxLabel, key: card.hash) { onBoxSeen(kid.id, $0) })
                    .disabled(busy || note != nil)
                    .accessibilityLabel(line)
                    .accessibilityValue(on ? phoneText("ticked") : phoneText("not ticked"))
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("child-\(kid.id)")
                }
                if !open { showAll(name, phoneText("Cut short: {0} more. Show all {1}", kids.count - Card.Cut.items, kids.count)) }
                endMarker(name)
            }
        }
    }

    /// A box's own seen report, only where its list is opened and cut (keyed on the card's content, so new content of the
    /// same height is reported again). A label that may be taller than the screen is seen once its last line was.
    private struct BoxSeen: ViewModifier {
        let active: Bool
        let long: Bool
        let key: String
        let seen: (String) -> Void
        func body(content: Content) -> some View {
            if active && long { content.overlay(alignment: .bottom) { Color.clear.frame(height: 12).whenSeen(seen).id(key) } }
            else if active { content.background { Color.clear.whenSeen(seen).id(key) } } else { content }
        }
    }

    private func labelled<C: View>(_ name: String?, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let name { Text(Sealed.visible(phoneText(card.label(name)))).font(.caption).foregroundStyle(Theme.subtle) }
            content()
        }
    }

    /// A long field is cut openly: it says how much is hidden and offers the rest.
    @ViewBuilder private func cutText(_ s: String, name: String, limit: Int, open: Bool? = nil) -> some View {
        let open = open ?? opened.contains(name)
        let cut = Sealed.cut(s, limit: limit)
        VStack(alignment: .leading, spacing: 4) {
            whole(open ? Sealed.visible(s) : cut.shown)
            if cut.hiddenCount > 0 && !open { showAll(name, phoneText("Cut short: {0} more characters. Show all", cut.hiddenCount)) }
            endMarker(name)
        }
    }
    /// After an opened field: its end, reported once it has been on screen (only then does the field count as read).
    @ViewBuilder private func endMarker(_ name: String) -> some View {
        if opened.contains(name) { Color.clear.frame(height: 1).whenSeen { onReadEnd(name, $0) }.id(card.hash) }
    }
    /// Opens a cut field in place.
    private func showAll(_ name: String, _ label: String) -> some View {
        // A footnote-sized line, but a full 44-point target (the accessibility audit's hit area), the whole row's width.
        Button { onOpen(name) } label: {
            Text(label).font(.footnote).foregroundStyle(Theme.subtle).underline()
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("showAll-\(name)")
    }

    @ViewBuilder private var footer: some View {
        let more = !behind.isEmpty
        if more || card.footerComputer != nil || expiryLine != nil {
            (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 6))) {
                if let c = card.footerComputer { Label(phoneText("on {0}", Sealed.visible(c)), moss: .monitor) }
                if more {
                    Button { everything.toggle() } label: {
                        Text(everything ? phoneText("Show less") : phoneText("Show everything")).underline().frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("showEverything")
                }
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                if let line = expiryLine { Text(line) }
            }
            .font(.caption).foregroundStyle(Theme.subtle)
        }
    }
    private var expiryLine: String? {
        Self.expiryLine(card, note: note, now: nowOverride ?? Int64(Date().timeIntervalSince1970 * 1000))
    }
    /// "Expires in N min" for a card still waiting; nothing for a closed one (expired, answered elsewhere, refused). A failed one is still waiting.
    static func expiryLine(_ card: Card, note: CardNote?, now: Int64) -> String? {
        if let note, note != .failed { return nil }
        if card.expiresAt == Int64.max { return nil }   // never expires: says nothing
        let s = (card.expiresAt - now) / 1000
        return s > 0 ? phoneText("Expires in {0} min", max(1, s / 60)) : nil
    }
}

/// What a card's words and answers take together at least.
private let leastOfCard: CGFloat = 200

private extension Card {
    /// What the thing asked for costs, as the engine says it on the card.
    var price: String? {
        guard case .rows(let rows)? = fields["source"] else { return nil }
        return rows.first { $0.label == "Price" }?.value
    }
}

/// A card's words over its answers: the answers take what they need and stay, the words scroll in what is left of `room`. The words are a surface of their own
/// for what is opened in them: in the message box the only one, on a page that scrolls in front only while they stand wholly in sight there. With the answers beside them, an approval waits until
/// their last line has been in sight: the model is told how the card stands now, whenever that changes, and asks by itself (`CardsModel.stands`).
/// In the largest letters the answers can take most of that room. Where they would leave long words less than five lines, the card scrolls as one, in the
/// message box or on its page, and the last line counts where it is in sight there.
private struct WordsOverAnswers<Words: View, Answers: View>: View {
    let model: CardsModel
    let card: Card
    let room: CGFloat
    let price: String?
    let unfolded: String
    @ViewBuilder let words: Words
    @ViewBuilder let answers: Answers
    @State private var whole: CGFloat = 0
    @State private var below: CGFloat = 0
    /// The height of the price beside the answers, which stands there only while the words scroll: it is no part of whether they do.
    @State private var priced: CGFloat = 18
    /// The last line stands in what the words show.
    @State private var atEnd = false
    /// The screen's own word on the last line, one for each way of standing: the mark that leaves would take the other's place in a shared one, and be gone.
    @State private var eye = CardEye()
    @State private var oneEye = CardEye()
    @State private var inSight = false
    @State private var here = false
    @State private var place = UUID().uuidString
    @Environment(\.cardsCovered) private var covered
    @Environment(\.cardViewport) private var around
    /// The page that scrolls around them, if one does.
    @Environment(\.cardSurface) private var page
    @Environment(\.dynamicTypeSize) private var letters
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 20
    /// Where it came to stand as one it stays so, in that room and those letters: what the answers wait for is said among them and goes once the words are
    /// read, and another way of standing would ask for the words to be read again.
    @State private var one: String?
    private var spot: String { "\(letters) \(Int(room))" }
    private var cramped: Bool { letters.isAccessibilitySize && below > 0 && whole > room - below - 12 && room - below - 12 < 5 * line }
    private var asOne: Bool { cramped || one == spot }

    /// How far a pill's press area reaches past the words.
    private static var reach: CGFloat { 8 }
    private var free: CGFloat { max(96, room - below - 12) }
    private var long: Bool { whole > free + 1 }
    private var most: CGFloat { long && price != nil ? max(96, free - priced - 12) : free }
    private func standing(here: Bool) -> CardsModel.Standing {
        // (`inSight`: the last line is, in what scrolls around the card. What is opened in it counts line by line, as the page shows it.)
        if asOne {
            return .init(card, height: whole, room: around.height, scrolls: true, endInSight: whole > 0 && (page.isEmpty || inSight), inFront: here && !covered && (page.isEmpty || around.height > 1),
                         unfolded: unfolded)
        }
        return .init(card, height: whole, room: most, scrolls: long, endInSight: whole > 0 && below > 0 && (!long || atEnd), inFront: here && !covered && (page.isEmpty || inSight), unfolded: unfolded)
    }

    /// Whether this stands wholly in what scrolls around the card.
    private var looksAround: some View {
        GeometryReader { g in
            let frame = g.frame(in: .named(cardContentSpace))
            Color.clear.onChange(of: around.height > 1 && around.insetBy(dx: -1, dy: -1).contains(frame), initial: true) { _, now in inSight = now }
        }
    }

    var body: some View {
        // (A stack of its own, no `Group`: that would hand what follows to each of the two, and the one that leaves as the other comes would say that the card is gone.)
        VStack(alignment: .leading, spacing: 0) {
            if asOne {
                VStack(alignment: .leading, spacing: 12) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                        .onGeometryChange(for: CGSize.self, of: { $0.size }) { new in if new.width > 160 { whole = new.height + Self.reach } }
                        .overlay(alignment: .bottom) {
                            Color.clear.frame(height: Self.reach)
                                .background { CardEyeMark(eye: oneEye) }.background { looksAround }
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    answers.onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { below = $0 }
                }
            } else { apart }
        }
        .onChange(of: cramped ? spot : nil, initial: true) { _, now in if let now { one = now } }
        .onChange(of: standing(here: here), initial: true) { _, now in model.stands(place, now, eye: asOne ? oneEye : eye) }
        .onAppear { here = true; model.stands(place, standing(here: true), eye: asOne ? oneEye : eye) }
        .onDisappear { here = false; model.leaves(place) }
    }

    private var apart: some View {
        VStack(alignment: .leading, spacing: 12) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    // As much room as a pill's press area reaches past it, so the last one is never cut.
                    Color.clear.frame(height: Self.reach)
                        .background { CardEyeMark(eye: eye).allowsHitTesting(false).accessibilityHidden(true) }
                }
                .onGeometryChange(for: CGSize.self, of: { $0.size }) { new in
                    // Before it has its width its words stand in a narrow, very high column: that is no height of theirs.
                    if new.width > 160 { whole = new.height }
                }
                // The same room at the sides, which the scroll view takes from the card's own margin: the words stand where they stood.
                .padding(.horizontal, Self.reach)
                .cardContent()
            }
            .onScrollGeometryChange(for: Bool.self, of: { g in g.containerSize.height > 1 && g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 1 }) { _, now in atEnd = now }
            .cardViewport(model, covered: !page.isEmpty && !inSight)
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicatorsFlash(onAppear: true)
            .frame(height: whole == 0 ? most : min(whole, most))
            .background { looksAround }
            .padding(.horizontal, -Self.reach)
            .accessibilityIdentifier("card-words")
            VStack(alignment: .leading, spacing: 12) {
                // Its words don't stand whole: what it costs stands beside the answers too.
                if long, let price {
                    Text(phoneText("Price: {0}", Sealed.visible(cardRowWords("Price", price).value))).font(.footnote).foregroundStyle(Color.primary).accessibilityIdentifier("card-price")
                        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { priced = $0 }
                }
                answers.onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { below = $0 }
            }
        }
    }
}

/// A card's own ground, or none.
private struct CardGround: ViewModifier {
    let bare: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if bare { content } else {
            content.padding(14)
                .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .cardRim(18)
        }
    }
}

/// The cards screen both apps share: the pending cards, newest first, or a plain empty state.
public struct CardsScreen: View {
    @Bindable var model: CardsModel
    let who: (Card) -> String
    /// One card alone (the one a press in Settings raised), or every pending card.
    let only: String?
    let onRetry: () -> Void
    /// The colour of the bot whose card it is (`CardPalette`), when it is a bot's.
    var accent: (Card) -> String? = { _ in nil }
    public init(model: CardsModel, who: @escaping (Card) -> String, only: String? = nil, onRetry: @escaping () -> Void = {}) { self.model = model; self.who = who; self.only = only; self.onRetry = onRetry }
    init(model: CardsModel, who: @escaping (Card) -> String, only: String?, accent: @escaping (Card) -> String?) { self.init(model: model, who: who, only: only); self.accent = accent }

    public var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if model.loadFailed { UnreachableNotice(onRetry: { Task { await model.load() } }).padding(14).background(Theme.botBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.primary.opacity(0.14), lineWidth: 0.5)) }
                // In the order they came: a new card joins at the end and never moves the list under the person's finger.
                ForEach(model.cards.filter { only == nil || $0.id == only }) { card in
                    VStack(alignment: .leading, spacing: 6) {
                        if let over = card.bot == nil && card.session == nil ? model.place(of: card) : who(card) {
                            Text(over).font(.footnote).foregroundStyle(Theme.subtle).padding(.leading, 6)
                                .accessibilityAddTraits(.isHeader)
                        }
                        CardView(card: card, in: model, accent: accent(card))
                    }
                }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
            .cardContent()
        }
        .cardViewport(model)
        .background(Color.cardsPage)
        .overlay {
            if !model.loaded { DaybreakConnecting(loading: phoneText("Checking requests"), retry: { await model.load() }) }
            else if model.cards.isEmpty && !model.loadFailed {
                ContentUnavailableView { Label(phoneText("Nothing needs you"), moss: .checkCircle, size: 48) } description: { Text("When a bot or an agent needs your answer, it shows here.") }
            }
        }
        .navigationTitle("Needs you")
        .task { model.start() }
    }
}

/// The look of one card button: filled for an approval, the system's grey one for a refusal.
struct CardButtonLook: ViewModifier {
    let filled: Bool
    /// The environment that takes the answer can't be reached: the button is there and rests until it is back.
    var rests = false
    func body(content: Content) -> some View { look(content).opacity(rests ? 0.45 : 1) }
    @ViewBuilder private func look(_ content: Content) -> some View {
        if filled { content.buttonStyle(.borderedProminent) } else { content.buttonStyle(.bordered) }
    }
}
