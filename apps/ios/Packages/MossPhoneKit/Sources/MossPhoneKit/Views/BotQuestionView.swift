import SwiftUI

/// A bot's open question, answered in the conversation where it was asked: it holds neither the bot nor the message box. It is drawn as a choice
/// is (`BasicReplyView`): a bubble with a tile for each option, the question over them and a last tile for the person's own words. One question
/// shows at a time, with arrows to the others. A press on an option marks it; the button goes on to the next question without an answer
/// ("Next"), and at the last one sends them all ("Done").
struct BotQuestionView: View {
    let asker: String
    /// For this call only (the view is keyed on the call, so a new one starts clean).
    @State private var run: QuestionRun
    @FocusState private var writing: Int?

    init(question: AskQuestion, asker: String, onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: @escaping (AskQuestion) async -> Bool) {
        self.asker = asker
        _run = State(initialValue: QuestionRun(question, onSubmit: onSubmit, onSkip: onSkip))
    }

    /// A tile's words stand this far in from its edge, as a choice's do.
    private static let words: CGFloat = 14
    /// The question and Skip begin where a message's words do.
    private static let edge = ChatRhythm.horizontal - ChoiceStyle.inset

    var body: some View {
        // The questions that don't show only keep their room, so the card is as tall as its tallest one and the arrows stay under the finger.
        // Skip stands at its foot in each.
        ZStack(alignment: .topLeading) { ForEach(run.question.questions.indices, id: \.self) { p in page(p, live: false) } }
            .hidden()
            .overlay(alignment: .topLeading) { page(run.at, live: true).id(run.at).transition(.opacity) }
        .overlay(alignment: .topTrailing) { if run.all > 1 { turns } }
        .padding(ChoiceStyle.inset)
        .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous))
        .cardRim(ChatRhythm.radius)
        .frame(maxWidth: 440, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityLabel("\(asker) asks")
        .onChange(of: run.writes) { writing = run.at }
        .onAppear { QuestionRun.open = run }
        .onDisappear { if QuestionRun.open === run { QuestionRun.open = nil } }
    }

    private func page(_ p: Int, live: Bool) -> some View {
        let q = run.question.questions[p]
        return VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: Sealed.visible(q.text)).font(.body).fixedSize(horizontal: false, vertical: true)
                .padding(.leading, Self.edge).padding(.trailing, run.all > 1 ? 112 : Self.edge).padding(.top, ChatRhythm.vertical - ChoiceStyle.inset).padding(.bottom, 5)
                .accessibilityAddTraits(.isHeader)
            ForEach(q.options.indices, id: \.self) { i in
                let o = q.options[i], on = run.draft.isPicked(i, in: p)
                Button { run.mark(i) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: o.label).fixedSize(horizontal: false, vertical: true)
                        if let d = o.detail { Text(verbatim: d).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                        if let pv = o.preview {
                            ScrollView([.vertical, .horizontal]) { Text(verbatim: pv).font(.caption.monospaced()).fixedSize().padding(8) }
                                .frame(maxHeight: 96).accessibilityLabel("Preview: \(pv)")
                        }
                    }
                }
                .buttonStyle(ChoiceStyle(chosen: on, key: live ? key(i) : nil)).disabled(run.sending)
                .modifier(PickKey(number: live && AttachedKeyboard.shared.here ? i + 1 : nil))
                .contentShape(.hoverEffect, .rect(cornerRadius: ChoiceStyle.radius)).hoverEffect(.highlight)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
            own(p, q, live: live)
            Spacer(minLength: 0)
            HStack {
                Button(action: run.skip) { Text("Skip").font(.body).foregroundStyle(.primary).padding(.horizontal, Self.edge).frame(minHeight: 44).contentShape(.rect) }
                    .buttonStyle(.plain).disabled(run.sending)
                    .accessibilityHint("Tells the bot you skipped it")
                Spacer(minLength: 0)
                let ready = run.draft.isAnswered(p)
                Button(action: goOn) {
                    let ink = Color(uiColor: .systemBackground).opacity(ready ? 1 : 0.6)
                    HStack(spacing: 6) {
                        Text(run.othersAnswered ? "Done" : "Next").font(.body.weight(.semibold)).foregroundStyle(ink)
                        // With keys attached Return presses it, from the empty message box too.
                        if AttachedKeyboard.shared.here { KeyCap(ink: ink) }
                    }
                    .padding(.leading, 16).padding(.trailing, AttachedKeyboard.shared.here ? 9 : 16).frame(height: 38)
                    .background(Color.primary, in: RoundedRectangle(cornerRadius: 12, style: .continuous)).frame(height: 44)
                }
                .buttonStyle(UndimmedButtonStyle()).disabled(!ready || run.sending).padding(.trailing, 4)
            }
        }
    }

    /// The last tile: the person's own words.
    private func own(_ p: Int, _ q: AskQuestion.Part, live: Bool) -> some View {
        let has = run.hasOwn(p)
        return HStack(alignment: .bottom, spacing: 10) {
            TextField("", text: Binding(get: { run.other(p) }, set: { if live { run.write($0) } }),
                      prompt: Text(q.options.isEmpty ? "Type your answer" : "Something else").foregroundStyle(Theme.subtle), axis: .vertical)
                .font(.body).lineLimit(1...4).focused($writing, equals: live ? p : -1 - p).submitLabel(.send).disabled(run.sending)
                .accessibilityLabel(run.all > 1 ? "Something else, question \(p + 1)" : "Something else")
            if live, let word = key(q.options.count) { KeyCap(ink: Theme.subtle, word: word) }
        }
        .padding(.horizontal, Self.words).padding(.vertical, 11).frame(minHeight: 44)
        .background(Color(uiColor: .label).opacity(has ? ChoiceStyle.taken : ChoiceStyle.fill), in: RoundedRectangle(cornerRadius: ChoiceStyle.radius, style: .continuous))
        .contentShape(.rect(cornerRadius: ChoiceStyle.radius)).onTapGesture { writing = p }
    }

    /// With keys attached each option names its own; the number after the last one is for the own words.
    private func key(_ i: Int) -> String? { AttachedKeyboard.shared.here && i < 9 ? "⌥\(i + 1)" : nil }

    /// The same key where the cursor is in the card's own field.
    private struct PickKey: ViewModifier {
        let number: Int?
        func body(content: Content) -> some View {
            if let number, number < 10 { content.keyboardShortcut(KeyEquivalent(Character(String(number))), modifiers: .option) } else { content }
        }
    }

    private func goOn() { writing = nil; run.goOn() }

    /// Which question shows, between the arrows to the one before and after it.
    private var turns: some View {
        HStack(spacing: 0) {
            arrow(.chevronLeft, "Previous question", on: run.at > 0) { run.turn(to: run.at - 1) }
            Text("\(run.at + 1)/\(run.all)").font(.footnote.weight(.medium).monospacedDigit()).foregroundStyle(Theme.subtle)
                .accessibilityLabel("Question \(run.at + 1) of \(run.all)")
            arrow(.chevronRight, "Next question", on: run.at < run.all - 1) { run.turn(to: run.at + 1) }
        }
    }
    private func arrow(_ icon: MossIcon, _ name: String, on: Bool, _ act: @escaping () -> Void) -> some View {
        Button { writing = nil; act() } label: { MossGlyph(icon, size: 18).foregroundStyle(on ? Color.primary : Theme.subtle.opacity(0.5)).frame(width: 40, height: 40).contentShape(.circle) }
            .buttonStyle(.plain).contentShape(.hoverEffect, .circle).hoverEffect(.highlight).disabled(!on).accessibilityLabel(name)
    }
}
