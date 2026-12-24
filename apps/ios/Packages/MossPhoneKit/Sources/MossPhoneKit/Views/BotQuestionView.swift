import SwiftUI

/// A bot's question: a bubble with its words and a row for each option, from where the words begin to where they end; a bubble for each
/// question when it asks several. A press answers, and the answers go once every question has its own. What was picked wears the bot's
/// colour and a check, the rest goes grey. Whoever would rather say something else writes it in the message box: that is the answer then,
/// and every row goes grey. Where several may be picked a button ends it. The desktop's `BotQuestionCard`.
struct BotQuestionView: View {
    @State private var run: QuestionRun
    private let asker: String

    init(question: AskQuestion, asker: String, onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: @escaping (AskQuestion) async -> Bool) {
        self.asker = asker
        let run = QuestionRun(question, onSubmit: onSubmit, onSkip: onSkip)
        run.cards = true
        _run = State(initialValue: run)
    }

    var body: some View {
        let attached = AttachedKeyboard.shared.here
        VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            ForEach(run.question.questions.indices, id: \.self) { p in
                let q = run.question.questions[p], turn = run.turn == p, ended = run.ended.contains(p)
                QuestionBubble(asker: asker, text: q.text, options: q.options, picked: Set(q.options.indices.filter { run.draft.isPicked($0, in: p) }),
                               over: run.sending, ended: ended, keys: attached && turn) { run.press($0, in: p) } foot: {
                    if q.multiSelect, !ended, !run.sending {
                        let ready = run.draft.isAnswered(p), ink = Color(uiColor: .systemBackground).opacity(ready ? 1 : 0.6)
                        Button { run.end(p) } label: {
                            HStack(spacing: 6) {
                                Text("Done").font(.body).foregroundStyle(ink)
                                // With keys attached Return presses it from the empty message box.
                                if attached, turn { KeyCap(ink: ink) }
                            }
                            .padding(.leading, 16).padding(.trailing, attached && turn ? 9 : 16).frame(height: 38)
                            .background(Color.primary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(UndimmedButtonStyle()).disabled(!ready)
                        .frame(maxWidth: .infinity, alignment: .trailing).padding(.top, 4)
                    }
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityLabel("\(asker) asks")
        .onAppear { QuestionRun.open = run }
        .onDisappear { if QuestionRun.open === run { QuestionRun.open = nil } }
    }
}

/// A question as it was answered: the card stays, with what was picked.
struct AnsweredQuestionView: View {
    let question: AskedQuestion
    let asker: String
    let answers: [QuestionAnswer]
    var body: some View {
        VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            ForEach(question.parts.indices, id: \.self) { p in
                let part = question.parts[p], picks = part.picks(in: answers.first { $0.question == part.text }?.answer)
                QuestionBubble(asker: asker, text: part.text, options: part.options.map { .init(label: $0) }, picked: Set(part.options.indices.filter { picks.contains(part.options[$0]) }),
                               over: true, ended: true, keys: false) { _ in } foot: { EmptyView() }
            }
        }
    }
}

/// One question and its options.
private struct QuestionBubble<Foot: View>: View {
    let asker: String, text: String, options: [AskQuestion.Option], picked: Set<Int>
    /// Nothing can be pressed any more; `ended`: it has its answer, which may still be changed while another question waits.
    let over: Bool, ended: Bool, keys: Bool
    let press: (Int) -> Void
    @ViewBuilder let foot: Foot
    @Environment(\.pageBounds) private var bounds

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: Sealed.visible(text)).font(.body).fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, options.isEmpty ? 0 : 6)
                .accessibilityAddTraits(.isHeader)
            ForEach(options.indices, id: \.self) { i in
                let o = options[i], on = picked.contains(i)
                Button { press(i) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: o.label).fixedSize(horizontal: false, vertical: true)
                        if let pv = o.preview {
                            ScrollView([.vertical, .horizontal]) { Text(verbatim: pv).font(.caption.monospaced()).fixedSize().padding(8) }
                                .frame(maxHeight: 96).accessibilityLabel("Preview: \(pv)")
                        }
                    }
                }
                .buttonStyle(OptionStyle(chosen: on, left: (over || ended) && !on, key: keys && i < 9 ? "⌥\(i + 1)" : nil)).disabled(over)
                .contentShape(.hoverEffect, .rect(cornerRadius: OptionStyle.radius)).hoverEffect(.highlight, isEnabled: !over)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
            foot
        }
        .padding(.horizontal, ChatRhythm.horizontal).padding(.top, 12).padding(.bottom, options.isEmpty ? 12 : ChatRhythm.horizontal)
        .frame(maxWidth: options.isEmpty ? nil : bounds.isEmpty ? 340 : min(340, bounds.width * 0.77), alignment: .leading)
        .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous))
        .accessibilityElement(children: .contain).accessibilityLabel(text)
    }
}

/// An option's row: a step off the bubble, the picked one's words in the bot's colour with a check, one that was left in grey.
private struct OptionStyle: ButtonStyle {
    static let radius: CGFloat = 13
    let chosen: Bool, left: Bool, key: String?
    func makeBody(configuration: Configuration) -> some View { Row(style: self, pressed: configuration.isPressed, label: configuration.label) }

    private struct Row<Label: View>: View {
        let style: OptionStyle, pressed: Bool, label: Label
        @Environment(\.colorScheme) private var scheme
        @Environment(\.botControls) private var bot
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: OptionStyle.radius, style: .continuous)
            HStack(spacing: 10) {
                label.font(.body).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                if style.chosen { MossGlyph(.check, size: 20).accessibilityHidden(true) } else if let key = style.key { KeyCap(ink: Theme.subtle, word: key) }
            }
            .foregroundStyle(style.chosen ? picked : style.left ? Theme.subtle : Color.primary)
            .padding(.horizontal, 15).padding(.vertical, 8)
            .frame(minHeight: 38)
            .background(Color(uiColor: .label).opacity((scheme == .dark ? 0.15 : 0.08) + (pressed ? 0.1 : 0)), in: shape)
            // The gap between two rows is theirs too, for a finger.
            .contentShape(Rectangle().inset(by: -3))
        }
        private var picked: Color {
            guard let b = bot?.bot, let accent = CardPalette.botAccent(name: b.name, face: b.face), accent != CardPalette.neutral else { return .primary }
            return CardPalette.bubble(accent).mix(with: scheme == .dark ? .white : .black, by: scheme == .dark ? 0.28 : 0.14)
        }
    }
}

/// What a bubble answers: small over it, with an arrow to it.
struct SaidQuote: View {
    let words: AttributedString
    init(_ words: AttributedString) { self.words = words }
    init(_ words: String) { self.words = AttributedString(words) }
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Arrow().stroke(style: .init(lineWidth: 1.6, lineCap: .round, lineJoin: .round)).frame(width: 14, height: 18).accessibilityHidden(true)
            Text(AttributedString("“") + words + AttributedString("”")).fixedSize(horizontal: false, vertical: true)
        }
        .font(.footnote.weight(.medium)).foregroundStyle(Theme.subtle)
        .padding(.horizontal, ChatRhythm.horizontal + 2)
        .padding(.top, 6)
    }
    private struct Arrow: Shape {
        func path(in r: CGRect) -> Path {
            Path { p in
                p.move(to: .init(x: 1.5, y: 4.5)); p.addLine(to: .init(x: 1.5, y: 8))
                p.addQuadCurve(to: .init(x: 4, y: 10.5), control: .init(x: 1.5, y: 10.5)); p.addLine(to: .init(x: 12.5, y: 10.5))
                p.move(to: .init(x: 9.5, y: 7.5)); p.addLine(to: .init(x: 12.5, y: 10.5)); p.addLine(to: .init(x: 9.5, y: 13.5))
            }
        }
    }
}
