import SwiftUI
import UniformTypeIdentifiers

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
                .accessibilityLabel(edits ? text : "Replying to \(text)")
            if let close {
                Spacer(minLength: 0)
                Button(action: close) {
                    MossGlyph(.dismiss, size: 21).frame(width: 44, height: 44).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel(edits ? "Cancel edit" : "Cancel reply")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, close == nil ? 8 : 3)
        .background(Theme.softButton, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct MessageActions: ViewModifier {
    let message: ChatMessage
    let model: ConversationModel
    @State private var offset: CGFloat = 0
    @State private var crossed = false
    @State private var selecting = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var words: String {
        if message.text.isEmpty { return message.file?.name ?? message.files.first?.name ?? "" }
        return message.role == .user ? MessageQuote.split(message.text).body : message.text
    }
    private func reply() { model.reply = MessageQuote(words) }

    func body(content: Content) -> some View {
        if model.kind == .bot, [.user, .bot, .agent].contains(message.role), !words.isEmpty {
            content
                .offset(x: reduceMotion ? 0 : offset)
                .background(alignment: .trailing) {
                    MossGlyph(.reply, size: 20)
                        .foregroundStyle(crossed ? Color.primary : Theme.subtle)
                        .opacity(min(1, -offset / 48)).accessibilityHidden(true)
                }
                .contentShape(Rectangle())
                .gesture(HorizontalPan(leftward: true, enabled: !model.gone, changed: { moved, gone in
                    offset = max(-80, min(0, moved))
                    if gone <= -56, !crossed {
                        crossed = true
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                }, ended: { gone, _ in
                    if gone <= -56 { reply() }
                    crossed = false
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { offset = 0 }
                }))
                .contextMenu {
                    Button("Reply", moss: .reply, action: reply)
                    Button("Copy", moss: .copy) { UIPasteboard.general.setItems([message.role == .user ? [UTType.utf8PlainText.identifier: words] : Markdown.copied(words)]) }
                    Button("Select Text", moss: .textCursor) { selecting = true }
                }
                .accessibilityAction(named: "Reply") { reply() }
                .sheet(isPresented: $selecting) {
                    NavigationStack {
                        ScrollView {
                            Text(verbatim: words).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading).padding()
                        }
                        .navigationTitle("Select Text")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { selecting = false } } }
                    }
                    .tint(Theme.accent)
                }
        } else if model.isChat, message.role == .user, !words.isEmpty {
            content
                .contentShape(Rectangle())
                .contextMenu {
                    if model.canWriteAnew(message) { Button("Edit", moss: .edit) { model.writeAnew(message) } }
                    Button("Copy", moss: .copy) { UIPasteboard.general.string = words }
                }
                .accessibilityActions { if model.canWriteAnew(message) { Button("Edit") { model.writeAnew(message) } } }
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
                arrow(.chevronLeft, "Version before", place.now - 1)
                Text(verbatim: "\(place.now + 1) / \(place.ids.count)").font(.footnote).monospacedDigit()
                    .accessibilityLabel("Version \(place.now + 1) of \(place.ids.count)")
                arrow(.chevronRight, "Version after", place.now + 1)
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
