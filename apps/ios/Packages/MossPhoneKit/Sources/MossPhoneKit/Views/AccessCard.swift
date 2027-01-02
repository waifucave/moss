import SwiftUI

/// What a card that asks whether an app, or the person's mouse and keyboard, may be used says (`Card.access`): the engine's one question
/// and its short lines, and what stands for the app where the environment has no icon of it.
public struct AccessAbout: Hashable, Sendable {
    public enum Mark: Hashable, Sendable { case app, pointer, browser, lock, question }
    public var question: String
    /// What to know about the app ("This app can run commands."), and how far "Always allow" reaches.
    public var lines: [String]
    /// What the engine wants read before the answer (`Card.say.acts`): in view under the sentence.
    public var open: [String] = []
    /// What macOS asks, in its own words, on a card about a question of its: in a box of its own, apart from what the bot and MOSS say.
    public var asks: String?
    /// What "Always allow" would do, on such a card: in view under that box.
    public var reach: String?
    /// What the bot wants to do with it, in one sentence; nil from an engine that doesn't say.
    public var does: String?
    public var mark: Mark
    /// The app's first letter, on its tile.
    public var letter: String

    static let mouseRow = "opensky:foreground"
    static let ownBrowserRow = "opensky:browser-extension"
    /// A question of macOS that a bot needs answered (engine: `approvals/question-card.ts`).
    static let questionRow = "opensky:system-question"
    static func mark(row: String?, kind: String? = nil) -> Mark { row == UnlockCards.row ? .lock : row == questionRow ? .question : kind == "foreground" || row == mouseRow ? .pointer : row == ownBrowserRow ? .browser : .app }
    static func letter(of name: String) -> String {
        name.first { $0.isLetter || $0.isNumber }.map { String($0).uppercased(with: Locale(identifier: "en")) } ?? "?"
    }
}

public extension Card {
    /// Nil for any other card, and for a broken one: those keep the ordinary drawing.
    var about: AccessAbout? {
        guard let access, access == "app" || access == "foreground", broken == nil, fields["title"] != nil else { return nil }
        func words(_ name: String) -> String? { if case .text(let t)? = fields[name], !t.isEmpty { t } else { nil } }
        let acts = say?.line == nil ? [] : say?.acts ?? []
        var lines: [String] = []
        if let t = words("reason"), !acts.contains("reason") { lines.append(t) }
        if let say, say.line != nil {
            let told = say.said.union(["title", "what", "computer", "source", "reason"]).union(acts)
            for name in fields.keys.sorted() where !told.contains(name) { if let t = words(name) { lines.append(say.labels[name].map { "\($0): \(t)" } ?? t) } }
        }
        // Who may open a whole Mac, or answer macOS on it, without a card stands in view, and not behind a control.
        let asks = accessRow == AccessAbout.questionRow && say?.line != nil ? words("detail").map { $0.hasPrefix("macOS: ") ? String($0.dropFirst(7)) : $0 } : nil
        let question = accessRow == AccessAbout.questionRow && say?.line != nil, locked = question || accessRow == UnlockCards.row && say?.line != nil
        let always = locked ? say?.always.flatMap { $0.isEmpty ? nil : $0 } : nil
        if let reach = say?.always, !reach.isEmpty, !locked { lines.append(reach) }
        if say?.line != nil, let more = say?.words, !more.isEmpty { lines.append(more) }
        // No letter where the question asks something else about the person's browser ("Use MOSS's browser instead?"): the tile has its mark.
        let name = ["Connect ", "Set up "].first { title.hasPrefix($0) }.map { String(title.dropFirst($0.count)) } ?? title.range(of: " to use ", options: .backwards).map { String(title[$0.upperBound...]) }
        var does: String?
        if let line = say?.line { does = line } else if case .text(let t)? = fields["what"], !t.isEmpty { does = t }
        return AccessAbout(question: say?.title ?? title, lines: lines, open: acts.filter { !question || $0 != "detail" }.compactMap(words) + (question ? [] : [always].compactMap { $0 }), asks: asks, reach: question ? always : nil, does: does, mark: AccessAbout.mark(row: accessRow, kind: access), letter: name.map { AccessAbout.letter(of: $0) } ?? "")
    }
}

/// The apps' icons, asked for once from the environment that has the app. A failed or empty answer is asked again with the next card.
@MainActor @Observable
public final class AppIcons {
    private var held: [String: Data] = [:]
    @ObservationIgnored private var asking: Set<String> = []
    @ObservationIgnored private let client: EngineClient
    public init(client: EngineClient) { self.client = client }

    private static func key(_ computer: String, _ row: String) -> String { computer + "\n" + row }
    public func icon(_ computer: String?, _ row: String?) -> Data? {
        guard let computer, let row else { return nil }
        return held[Self.key(computer, row)]
    }
    public func want(_ computer: String?, _ row: String?) async {
        guard let computer, let row, AccessAbout.mark(row: row) == .app else { return }
        let key = Self.key(computer, row)
        guard held[key] == nil, asking.insert(key).inserted else { return }
        defer { asking.remove(key) }
        if let png = try? await client.host(HostRequest<Data?>.appIcon(computer: computer, row: row)) { held[key] = png }
    }
}

/// The app's own icon, or its letter; the mouse and keyboard and the person's own browser have their marks.
struct AppMark: View {
    let icon: Data?
    let mark: AccessAbout.Mark
    let letter: String
    var size: CGFloat = 40

    var body: some View {
        Group {
            if mark == .app, let icon, let image = UIImage(data: icon) {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                RoundedRectangle(cornerRadius: size * 0.25, style: .continuous).fill(Color.primary.opacity(0.1))
                    .overlay {
                        switch mark {
                        case .app where letter.isEmpty: MossGlyph(.window, size: size * 0.56)
                        case .app: Text(letter).font(.system(size: size * 0.46, weight: .semibold))
                        case .pointer: MossGlyph(.pointer, size: size * 0.56)
                        case .browser: MossGlyph(.window, size: size * 0.56)
                        case .lock: MossGlyph(.lock, size: size * 0.56)
                        case .question: MossGlyph(.question, size: size * 0.56)
                        }
                    }
                    // The tile keeps its size, so what is on it does too.
                    .dynamicTypeSize(.large)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

public extension EnvironmentValues {
    /// Whether such a card starts with its other answers shown (a picture's).
    @Entry var moreOptionsOpen = false
    /// The person opened its other answers: the screen brings the card wholly into view.
    @Entry var cardOpened: () -> Void = {}
}

/// The field on a card that asks to unlock a screen: whose password, what was wrong with the last one, and where a yes goes with it.
struct UnlockEntry {
    let about: UnlockAbout
    let said: String?
    let enter: (CardOption, _ password: String) -> Void
}

/// The small card: the icon, one question, "Always allow", and the other answers behind "More options".
struct AccessCard: View {
    let card: Card
    let about: AccessAbout
    let icon: Data?
    let busy: Bool
    let note: CardNote?
    let ready: (CardOption) -> Bool
    let waitReason: String?
    let onSighted: (String) -> Void
    let onAnswer: (CardOption) -> Void
    let onSettle: () -> Void
    var accent: String?
    /// Its question stands on it; false: over it, on the line it was opened from.
    var titled = true
    /// The password's field, on a card that asks to unlock a screen and has one.
    var unlock: UnlockEntry?
    @State private var input = PrivateInput()
    @State private var empty = false
    @Environment(\.scenePhase) private var phase
    @State private var pressed: Bool?
    /// It just moved as its other answers opened: the second tap of two never lands on an answer.
    @State private var moved = false
    @Environment(\.moreOptionsOpen) private var startsOpen
    @Environment(\.cardOpened) private var cardOpened
    private var more: Bool { pressed ?? startsOpen }
    /// The buttons still wait after the moment every new card has: then it says why.
    @State private var sayWhy = false
    @Environment(\.dynamicTypeSize) private var typeSize

    private var shown: [CardOption] { let s = card.options.filter { !$0.more }; return s.isEmpty ? card.options : s }
    private var rest: [CardOption] { shown.count == card.options.count ? [] : card.options.filter(\.more) }

    private var several: Bool { shown.count > 2 || (shown.count > 1 && !rest.isEmpty) }
    /// A line of the engine's: on a card that asks to unlock a screen, or about a question of macOS, it is said in the phone's language.
    private func line(_ text: String) -> String { Sealed.visible(about.mark == .lock || about.mark == .question ? unlockWords(text) : text) }

    /// Without other answers there can still be more to know.
    private var opens: Bool { !rest.isEmpty || (about.does != nil && !about.lines.isEmpty) }

    @ViewBuilder private var toggle: some View {
        if opens {
            Button {
                let open = !more
                withAnimation(.snappy(duration: 0.2)) { pressed = open }
                if open { cardOpened() }
                moved = true
            } label: {
                HStack(spacing: 4) { Text(rest.isEmpty ? phoneText("Details") : phoneText("More options")); MossGlyph(more ? .chevronUp : .chevronDown, size: 16) }
                    .foregroundStyle(Theme.subtle).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(more ? phoneText("Shown") : phoneText("Hidden"))
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                AppMark(icon: icon, mark: about.mark, letter: about.letter)
                VStack(alignment: .leading, spacing: 2) {
                    if titled {
                        Text(line(about.question)).font(.headline).fixedSize(horizontal: false, vertical: true)
                            .overlay(alignment: .top) { Color.clear.frame(height: 12).whenSeen(onSighted).id(card.hash) }
                    }
                    if let does = about.does {
                        Text(line(does)).font(.body).fixedSize(horizontal: false, vertical: true)
                        if about.asks == nil { small(about.open) }
                    } else { small(about.lines) }
                }
            }
            if let asks = about.asks { question(asks) }
            if let note {
                VStack(alignment: .leading, spacing: 8) {
                    Label(phoneText(note.text), moss: note == .failed ? .alert : .timeout).font(.footnote).foregroundStyle(Theme.subtle)
                    Button { onSettle() } label: { Text(note == .failed ? phoneText("Try again") : phoneText("Dismiss")).frame(maxWidth: .infinity) }.buttonStyle(.bordered).tint(.primary)
                }
            } else {
                CardAway(card: card)
                if let unlock { entry(unlock) }
                if sayWhy, let waitReason {
                    Label(phoneText(waitReason), moss: .hand).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                }
                if several {
                    // Three answers in view, or two and more behind: a row is too narrow for them.
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(shown) { answer($0, wide: true).padding(.top, $0.id == ownFirst ? 10 : 0) }
                        toggle
                    }
                } else {
                    (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))) {
                        toggle
                        if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
                        ForEach(shown) { answer($0).padding(.top, typeSize.isAccessibilitySize && $0.id == ownFirst ? 10 : 0) }
                    }
                }
                if more, about.does != nil { small(about.lines) }
                if more { VStack(spacing: 8) { ForEach(rest) { answer($0, wide: true) } } }
            }
        }
        .task(id: moved) {
            guard moved else { return }
            await OwnQueue.link.pause(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            moved = false
        }
        .task(id: waitReason) {
            sayWhy = false
            guard waitReason != nil, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            sayWhy = true
        }
    }

    /// What to know about the app, and how far "Always allow" reaches: with the other answers, where the card says what the bot wants.
    private func small(_ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(lines, id: \.self) { text in
                Text(line(text)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// The bot's own words, macOS's in their box, and what "Always allow" would do. (The bot's words and macOS's stay as they are, in any language.)
    private func question(_ asks: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(about.open, id: \.self) { Text(Sealed.visible($0)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
            VStack(alignment: .leading, spacing: 2) {
                Text(phoneText("macOS asks")).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle)
                Text(Sealed.visible(asks)).font(.callout).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .accessibilityElement(children: .combine).accessibilityIdentifier("macos-asks")
            if let reach = about.reach { small([reach]) }
        }
    }

    @ViewBuilder private func entry(_ unlock: UnlockEntry) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(phoneText("Password for {0}", Sealed.visible(unlock.about.computer))).font(.footnote).foregroundStyle(Theme.subtle)
            PrivateEntryField(input: input, label: phoneText("Password for {0}", unlock.about.computer))
                .privacySensitive()
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            if unlock.about.kept {
                Text(phoneText("Always allow needs no password: {0} keeps one.", Sealed.visible(unlock.about.computer))).font(.footnote).foregroundStyle(Theme.subtle)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("unlock-kept")
            }
            if let why = empty ? phoneText("Enter {0}'s password first.", unlock.about.computer) : unlock.said {
                Text(Sealed.visible(unlockWords(why))).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("unlock-said")
            }
        }
        .disabled(busy)
        .onChange(of: phase) { _, state in if state != .active { input.clear() } }
        .onDisappear { input.forget() }
    }

    private func press(_ option: CardOption) {
        guard let unlock, option.kind == .approve else { input.clear(); onAnswer(option); return }
        guard let password = input.take() else {
            empty = unlock.about.asks(for: option)
            if !empty { onAnswer(option) }
            return
        }
        empty = false
        unlock.enter(option, password)
    }

    /// The first of MOSS's own answers under macOS's buttons: it stands a little apart from them.
    private var ownFirst: String? { shown.contains(where: card.ofMacOS) ? shown.first { !card.ofMacOS($0) }?.id : nil }

    /// Every answer that says yes stands filled in the bot's own colour; the refusal is grey, and on a question of macOS so is "Always allow": only macOS's
    /// own buttons are filled there.
    private func answer(_ option: CardOption, wide: Bool = false) -> some View {
        let quiet = option.kind == .deny || (about.mark == .question && !card.ofMacOS(option)), yes = option.kind == .approve && !quiet, rests = busy || moved || card.away != nil || !ready(option)
        return Button { press(option) } label: {
            Text(Sealed.visible(card.phoneLabel(of: option)))
                .lineLimit(nil).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: wide || typeSize.isAccessibilitySize ? .infinity : nil)
                .foregroundStyle(quiet || (yes && rests) ? Theme.subtle : yes ? CardPalette.answer(accent, .ink) : Color.primary)
        }
        .modifier(CardButtonLook(filled: yes, rests: card.away != nil))
        .tint(quiet ? Theme.subtle : CardPalette.answer(accent))
        .disabled(rests)
        .accessibilityHint(option.kind == .deny ? phoneText("Refuses this request") : phoneText("Approves this request"))
    }
}
