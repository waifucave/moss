import SwiftUI

/// A coding agent's question, as in MOSS Code on the desktop: one question at a time, its options as rows with a letter (or a box where several
/// may be chosen) and a last row for the person's own words. A press on an option answers that question: the card goes on to the next one still
/// open, and the last answer sends them all. A question that takes several choices waits for its button. It stands in the message box's place:
/// the agent waits for it. MOSS's bots have a card of their own (`QuestionComposerView`).
struct CodeQuestionView: View {
    let question: AskQuestion
    /// Answers the question this view drew (the model refuses if another one has taken its place meanwhile).
    let onSubmit: (AskQuestion, [String: String]) async -> Bool
    var onSkip: ((AskQuestion) async -> Bool)? = nil
    /// The person's choices for this call only (the view is keyed on the call, so a new one starts clean).
    @State private var draft: QuestionDraft
    @State private var at = 0
    @State private var sending = false
    @State private var height: CGFloat?
    @FocusState private var writing: Bool

    init(question: AskQuestion, onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: ((AskQuestion) async -> Bool)? = nil) {
        self.question = question; self.onSubmit = onSubmit; self.onSkip = onSkip
        _draft = State(initialValue: QuestionDraft(question))
    }

    private var part: AskQuestion.Part { question.questions[at] }
    private var all: Int { question.questions.count }
    private var own: String { (draft.other[at] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
    /// Every other question has its answer: this one's sends them all.
    private var others: Bool { question.questions.indices.allSatisfy { $0 == at || draft.isAnswered($0) } }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: Sealed.visible(part.text)).font(.body)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 8)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(part.options.indices, id: \.self) { option($0) }
                    ownRow
                }
                .id(at).transition(.opacity)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .frame(maxHeight: min(height ?? 460, 460)).scrollBounceBehavior(.basedOnSize)
            foot
        }
        .padding(.horizontal, 6).padding(.top, 12).padding(.bottom, 6)
        // The computer's words read on a solid ground, whatever the conversation behind the glass shows.
        // On dark it is a step lighter than the page, so it stands out from it.
        .background(Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .secondarySystemBackground : .systemBackground }).opacity(0.92),
                    in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .cardRim(28)
        .modifier(ComposerChrome(horizontal: 12, bottom: 12, radius: 28))
        .accessibilityElement(children: .contain).accessibilityLabel("Question").accessibilityIdentifier("code-question")
    }

    // MARK: Rows

    private func option(_ i: Int) -> some View {
        let o = part.options[i], on = draft.isPicked(i, in: at), (name, taken) = Self.recommended(o.label)
        return Button { choose(i) } label: {
            HStack(alignment: .top, spacing: 12) {
                mark(i, on: on)
                VStack(alignment: .leading, spacing: 2) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { Text(verbatim: name).lineLimit(1); if taken { tag } }.fixedSize()
                        VStack(alignment: .leading, spacing: 3) { Text(verbatim: name).fixedSize(horizontal: false, vertical: true); if taken { tag } }
                    }
                    .font(.body)
                    if let d = o.detail { Text(verbatim: d).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                    if let pv = o.preview {
                        ScrollView([.vertical, .horizontal]) { Text(verbatim: pv).font(.caption.monospaced()).fixedSize().padding(8) }
                            .frame(maxHeight: 96).background(.background.secondary, in: RoundedRectangle(cornerRadius: 8))
                            .accessibilityLabel("Preview: \(pv)")
                    }
                }
                .multilineTextAlignment(.leading).padding(.top, 4)
                Spacer(minLength: 0)
            }
            .modifier(Row(on: on))
        }
        .buttonStyle(CodeRowStyle()).disabled(sending)
        .modifier(LetterKey(letter: i, on: AttachedKeyboard.shared.here && !writing && !part.multiSelect))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var ownRow: some View {
        HStack(alignment: .bottom, spacing: 12) {
            mark(part.options.count, on: !own.isEmpty)
            TextField("", text: Binding(get: { draft.other[at] ?? "" }, set: { write($0) }),
                      prompt: Text(part.options.isEmpty ? "Type your answer" : "Something else").foregroundStyle(Theme.subtle), axis: .vertical)
                .font(.body).lineLimit(1...4).focused($writing).submitLabel(.send).disabled(sending)
                .padding(.vertical, 4)
                .accessibilityLabel("Answer with your own words")
            if writing || !own.isEmpty {
                // As in the message box: a picture for now, no button.
                MossGlyph(.microphone, size: 21).foregroundStyle(.primary).frame(width: 28, height: 30).accessibilityHidden(true)
            }
            if !own.isEmpty, !part.multiSelect {
                Button(action: goOn) {
                    Circle().fill(Theme.inverse).frame(width: 30, height: 30).overlay {
                        if AttachedKeyboard.shared.here { ReturnSign(size: 18, color: Color(uiColor: .systemBackground)) }
                        else { MossGlyph(.arrowUp, size: 17).foregroundStyle(Color(uiColor: .systemBackground)) }
                    }
                    .contentShape(.circle.inset(by: -7))
                }
                .buttonStyle(.plain).disabled(sending).accessibilityLabel(others ? "Send answer" : "Next")
            }
        }
        .modifier(Row(on: writing || !own.isEmpty))
        .contentShape(.rect).onTapGesture { writing = true }
    }

    private struct Row: ViewModifier {
        let on: Bool
        func body(content: Content) -> some View {
            content.padding(.horizontal, 10).padding(.vertical, 8).frame(minHeight: 46)
                .background(Color.primary.opacity(on ? 0.07 : 0), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .contentShape(.rect(cornerRadius: 18))
                .contentShape(.hoverEffect, .rect(cornerRadius: 18)).hoverEffect(.highlight)
        }
    }

    /// A letter, or a box to tick where several may be chosen.
    @ViewBuilder private func mark(_ i: Int, on: Bool) -> some View {
        if part.multiSelect {
            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(on ? Color.primary : .clear)
                .overlay { RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(on ? Color.primary : Theme.subtle, lineWidth: 1) }
                .overlay { if on { MossGlyph(.check, size: 15).foregroundStyle(Color(uiColor: .systemBackground)) } }
                .frame(width: 20, height: 20).frame(width: 30, height: 30).accessibilityHidden(true)
        } else {
            Text(Self.letter(i)).font(.subheadline).foregroundStyle(Theme.subtle)
                .frame(width: 30, height: 30).background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .dynamicTypeSize(...DynamicTypeSize.xLarge).accessibilityHidden(true)
        }
    }
    private var tag: some View {
        Text("Recommended").font(.caption).foregroundStyle(Theme.subtle)
            .padding(.horizontal, 8).padding(.vertical, 2).background(Color.primary.opacity(0.08), in: Capsule())
    }

    // MARK: Foot

    private var foot: some View {
        HStack(spacing: 4) {
            if all > 1 {
                arrow(.chevronLeft, "Previous question", on: at > 0) { turn(to: at - 1) }
                Text("\(at + 1) of \(all)").font(.subheadline.monospacedDigit()).foregroundStyle(Theme.subtle).accessibilityLabel("Question \(at + 1) of \(all)")
                arrow(.chevronRight, "Next question", on: at < all - 1) { turn(to: at + 1) }
            }
            if part.multiSelect {
                // It gives way to the buttons where the card is narrow.
                ViewThatFits(in: .horizontal) {
                    Text("\(draft.count(for: at)) selected").font(.subheadline.monospacedDigit()).foregroundStyle(Theme.subtle).fixedSize().padding(.leading, all > 1 ? 4 : 12)
                    Color.clear.frame(width: 0, height: 1)
                }
            }
            Spacer(minLength: 0)
            if let onSkip {
                Button { let drawn = question; send { await onSkip(drawn) } } label: { Text("Skip").font(.body).fixedSize().frame(minHeight: 44).padding(.horizontal, 12).contentShape(.rect) }
                    .buttonStyle(.plain).disabled(sending)
            }
            if part.multiSelect {
                let ready = draft.isAnswered(at)
                Button(action: goOn) {
                    Text(!others ? "Next" : all > 1 ? "Send all" : "Send").font(.body.weight(.semibold)).fixedSize()
                        .foregroundStyle(ready ? Color(uiColor: .systemBackground) : Theme.subtle)
                        .padding(.horizontal, 18).frame(height: 38).background(ready ? Color.primary : Color.primary.opacity(0.08), in: Capsule())
                        .frame(height: 44)
                }
                .buttonStyle(UndimmedButtonStyle()).disabled(!ready || sending).padding(.trailing, 4)
            }
        }
        .frame(minHeight: 44).padding(.leading, all > 1 ? 0 : 4)
    }
    private func arrow(_ icon: MossIcon, _ name: String, on: Bool, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { MossGlyph(icon, size: 18).foregroundStyle(on ? Color.primary : Theme.subtle.opacity(0.5)).frame(width: 40, height: 44).contentShape(.rect) }
            .buttonStyle(.plain).contentShape(.hoverEffect, .circle).hoverEffect(.highlight).disabled(!on).accessibilityLabel(name)
    }

    // MARK: Answering

    static func letter(_ i: Int) -> String { String(UnicodeScalar(UInt8(65 + min(i, 25)))) }
    /// An agent marks the option it would take by ending its name with "(Recommended)": shown as a tag, and still sent as written.
    static func recommended(_ label: String) -> (name: String, taken: Bool) {
        guard let end = label.range(of: "\\s*\\(recommended\\)\\s*$", options: [.regularExpression, .caseInsensitive]) else { return (label, false) }
        return (String(label[..<end.lowerBound]), true)
    }

    private func turn(to p: Int) { writing = false; withAnimation(.easeOut(duration: 0.16)) { at = p } }
    private func choose(_ i: Int) {
        guard !sending else { return }
        if part.multiSelect { draft.toggle(i, in: at); return }
        draft.other[at] = nil
        if !draft.isPicked(i, in: at) { draft.toggle(i, in: at) }
        goOn()
    }
    private func write(_ text: String) {
        // The keys on the screen name that key Send, and an attached Return does the same.
        let sends = text.hasSuffix("\n")
        draft.other[at] = sends ? String(text.dropLast()) : text
        if !part.multiSelect, let picked = part.options.indices.first(where: { draft.isPicked($0, in: at) }), !own.isEmpty { draft.toggle(picked, in: at) }
        if sends { goOn() }
    }
    /// This question answered: on to the next one still open, or, with none left, all of them sent.
    private func goOn() {
        guard !sending, draft.isAnswered(at) else { return }
        if let open = (1..<max(all, 1)).map({ (at + $0) % all }).first(where: { !draft.isAnswered($0) }) { return turn(to: open) }
        guard let answers = draft.answers else { return }
        let drawn = question
        send { await onSubmit(drawn, answers) }
    }
    private func send(_ act: @escaping () async -> Bool) {
        sending = true
        Task { _ = await act(); sending = false }
    }
}

private struct CodeRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background(Color.primary.opacity(configuration.isPressed ? 0.07 : 0), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// The option's letter on an attached keyboard, while nobody writes.
private struct LetterKey: ViewModifier {
    let letter: Int, on: Bool
    func body(content: Content) -> some View {
        if on, letter < 26 { content.keyboardShortcut(KeyEquivalent(Character(CodeQuestionView.letter(letter).lowercased())), modifiers: []) } else { content }
    }
}
