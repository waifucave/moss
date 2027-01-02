import SwiftUI

struct MessageQuote: Equatable {
    let excerpt: String
    let token = UUID()

    init(_ text: String) {
        excerpt = String(text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").prefix(200))
    }

    func attaching(to body: String) -> String { "> " + excerpt + "\n\n" + body }

    static func split(_ text: String) -> (quote: String?, body: String) {
        guard text.hasPrefix("> "), let end = text.range(of: "\n\n") else { return (nil, text) }
        let quote = String(text[text.index(text.startIndex, offsetBy: 2)..<end.lowerBound])
        let body = String(text[end.upperBound...])
        guard !quote.isEmpty, !quote.contains("\n"), !body.isEmpty else { return (nil, text) }
        return (quote, body)
    }
}

struct QuoteStrip: View {
    let text: String
    /// A message is written anew, not answered.
    var edits = false
    var close: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 10) {
            Text(verbatim: text).font(.subheadline)
                .foregroundStyle(Theme.subtle)
                .fadesWhenLong(wrapLines: 2)
                .padding(.leading, 10)
                .overlay(alignment: .leading) { Capsule().fill(Theme.subtle).frame(width: 3) }
                .accessibilityLabel(edits ? text : phoneText("Replying to {0}", text))
            if let close {
                Spacer(minLength: 0)
                Button(action: close) {
                    MossGlyph(.dismiss, size: 21).frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel(edits ? phoneText("Cancel edit") : phoneText("Cancel reply"))
            }
        }
        .padding(.horizontal, 12).padding(.vertical, close == nil ? 8 : 3)
        .background(Theme.softButton, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// The middle of a message's own bubbles: without the line over them, the word or a reaction under them.
extension VerticalAlignment {
    private enum BubbleMiddle: AlignmentID { static func defaultValue(in d: ViewDimensions) -> CGFloat { d[VerticalAlignment.center] } }
    static let bubbleMiddle = VerticalAlignment(BubbleMiddle.self)
}

struct MessageActions: ViewModifier {
    /// What hangs on the whole conversation asks for it in a view of its own: asked in the row's, each message that came, and each page, drew every row's anew.
    struct BranchOff: View {
        let message: ChatMessage
        let model: ConversationModel
        let sign: Bool
        var body: some View {
            if model.canBranch(message) {
                if sign { Button(phoneText(Branches.title), moss: .branch) { model.branch(from: message) } } else { Button(phoneText(Branches.title)) { model.branch(from: message) } }
            }
        }
    }
    struct WriteAnew: View {
        let message: ChatMessage
        let model: ConversationModel
        let sign: Bool
        var body: some View {
            if model.canWriteAnew(message) {
                if sign { Button(phoneText("Edit"), moss: .edit) { model.writeAnew(message) } } else { Button("Edit") { model.writeAnew(message) } }
            }
        }
    }
    @Environment(\.workBoard) private var board
    @ViewBuilder private var pinAction: some View {
        if let board, !message.coming, !message.text.isEmpty, message.role == .agent || message.role == .bot {
            let reading = board.reader.reading == message.id
            Button(reading ? phoneText("Stop reading") : phoneText("Read answer aloud"), moss: reading ? .stop : .volume) { board.reader.toggle(message) }
        }
        if let board, let pins = board.pins, let seq = EarlierShown.seq(ofMessage: message.id), !EarlierShown.isShown(seq) {
            let pinned = pins.contains { $0.seq == seq }
            Button(pinned ? phoneText("Unpin answer") : phoneText("Pin answer"), moss: pinned ? .unpin : .pin) { board.pin(seq, on: !pinned) }.disabled(board.busy)
        }
    }
    let message: ChatMessage
    let model: ConversationModel
    @State private var offset: CGFloat = 0
    @State private var crossed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.reportAnswer) private var reportAnswer

    private var words: String {
        if message.text.isEmpty { return message.file?.name ?? message.files.first?.name ?? "" }
        return message.role == .user ? MessageQuote.split(message.text).body : message.text
    }
    @State private var places = HeldPlaces()
    /// In its thread, where the environment keeps threads; else with its words over the answer. `piece`: the bubble that was swiped.
    private func reply(_ piece: HeldPiece? = nil) { if model.keepsReplies(to: message.id) { model.open(threadOf: message.id, answer: true, on: piece?.on) } else { model.reply = MessageQuote(piece?.words ?? words) } }

    func body(content: Content) -> some View {
        #if DEBUG
        let _ = CalmWatch.drew("actions")
        #endif
        if model.kind == .bot, [.user, .bot, .agent].contains(message.role), !words.isEmpty {
            content
                .offset(x: reduceMotion ? 0 : offset)
                .background(alignment: .init(horizontal: .trailing, vertical: .bubbleMiddle)) {
                    MossGlyph(.reply, size: 20)
                        .foregroundStyle(crossed ? Color.primary : Theme.subtle)
                        .opacity(min(1, -offset / 48)).accessibilityHidden(true)
                }
                .contentShape(Rectangle())
                .gesture(HorizontalPan(leftward: true, enabled: !model.gone, past: true, from: { places.finger = $0 }, changed: { moved, gone in
                    offset = max(-80, min(0, moved))
                    if gone <= -56, !crossed {
                        crossed = true
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                }, ended: { gone, _ in
                    if gone <= -56 { reply(places.under) }
                    crossed = false
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { offset = 0 }
                }))
                .environment(\.holdsIn, model).environment(\.heldMessage, message.id).environment(\.heldPlaces, places)
                .accessibilityAction(named: phoneText("Reply")) { reply() }
        } else if model.isChat, message.role == .user, !words.isEmpty {
            content
                .contentShape(Rectangle())
                .contextMenu {
                    WriteAnew(message: message, model: model, sign: true)
                    Button(phoneText("Copy"), moss: .copy) { UIPasteboard.general.string = words }
                }
                .accessibilityActions { WriteAnew(message: message, model: model, sign: false) }
        } else if model.kind == .codingSession, model.branches == .answer || model.asksBeside || board?.pins != nil || reportAnswer != nil, [.bot, .agent].contains(message.role), !words.isEmpty {
            // The marks stand under the last answer only; a held one has what can be done from any.
            content
                .contentShape(Rectangle())
                .contextMenu {
                    Button(phoneText("Copy"), moss: .copy) { UIPasteboard.general.setItems([Markdown.copied(words)]) }
                    pinAction
                    if model.asksBeside { Button(phoneText(SideAsk.about), moss: .chat) { model.opens = .ask(about: words) } }
                    BranchOff(message: message, model: model, sign: true)
                    if let reportAnswer { Button(phoneText(AnswerReport.title), moss: .flag) { reportAnswer(words) } }
                }
                .accessibilityActions {
                    pinAction
                    if model.asksBeside { Button(phoneText(SideAsk.about)) { model.opens = .ask(about: words) } }
                    BranchOff(message: message, model: model, sign: false)
                    if let reportAnswer { Button(phoneText(AnswerReport.title)) { reportAnswer(words) } }
                }
        } else { content }
    }
}

/// Under a message with versions: which of them is shown, with an arrow to each side.
struct VersionsLine: View {
    let place: ChatVersions.Place
    let open: (String) -> Void

    private func arrow(_ glyph: MossIcon, _ name: String, _ to: Int) -> some View {
        let there = place.ids.indices.contains(to)
        return Button { open(place.ids[to]) } label: { MossGlyph(glyph, size: 18).frame(width: 44, height: 44).contentShape(.rect) }
            .buttonStyle(.plain).disabled(!there).opacity(there ? 1 : 0.35).accessibilityLabel(name)
    }
    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            HStack(spacing: 0) {
                arrow(.chevronLeft, phoneText("Version before"), place.now - 1)
                Text(verbatim: "\(place.now + 1) / \(place.ids.count)").font(.footnote).monospacedDigit()
                    .accessibilityLabel(phoneText("Version {0} of {1}", place.now + 1, place.ids.count))
                arrow(.chevronRight, phoneText("Version after"), place.now + 1)
            }
            if place.files {
                Text("The files in this chat are as they are now, with what was changed after this message.")
                    .font(.footnote).multilineTextAlignment(.trailing).padding(.leading, 44).padding(.bottom, 8)
            }
        }
        .foregroundStyle(Theme.subtle)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("versions")
    }
}
