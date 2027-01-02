import SwiftUI

/// How far a question that waits is answered: its picks and own words, the one that shows, and which have their answer. The card has it again when the
/// person comes back from another session (`HostDraftStore`).
struct QuestionWork: Equatable {
    var draft: QuestionDraft
    var at = 0
    var ended: Set<Int> = []
    var callId: String { draft.question.callId }
}

/// One call's questions being answered: which one shows, what is picked, and where an answer goes on to. The two question cards
/// (`BotQuestionView`, `CodeQuestionView`) draw it.
@MainActor @Observable
final class QuestionRun {
    /// The bot's question that stands in the conversation on the screen: Return in the empty message box presses its button.
    @ObservationIgnored static weak var open: QuestionRun?
    let question: AskQuestion
    private(set) var draft: QuestionDraft { didSet { keep() } }
    private(set) var at: Int { didSet { keep() } }
    private(set) var sending = false { willSet { if newValue != sending { resizes() } } }
    /// Answers the question that was drawn (the model refuses if another one has taken its place meanwhile).
    @ObservationIgnored private let onSubmit: (AskQuestion, [String: String]) async -> Bool
    /// None where it can't be skipped.
    @ObservationIgnored private let onSkip: ((AskQuestion) async -> Bool)?
    var canSkip: Bool { onSkip != nil }

    /// Said just before the card of a bot's question loses its button, or has it again: the chat makes room.
    @ObservationIgnored var onResize: (() -> Void)?
    private func resizes() { if question.questions.contains(where: \.multiSelect) { onResize?() } }

    /// Hears each change of what is picked, written or shown.
    @ObservationIgnored private var onKeep: ((QuestionWork) -> Void)?
    private func keep() { onKeep?(QuestionWork(draft: draft, at: at, ended: ended)) }

    init(_ question: AskQuestion, kept: QuestionWork? = nil, onKeep: ((QuestionWork) -> Void)? = nil,
         onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: ((AskQuestion) async -> Bool)?) {
        self.question = question; self.onSubmit = onSubmit; self.onSkip = onSkip
        draft = kept?.draft ?? QuestionDraft(question)
        at = kept?.at ?? 0
        ended = kept?.ended ?? []
        self.onKeep = onKeep
    }

    var all: Int { question.questions.count }
    func other(_ p: Int) -> String { draft.other[p] ?? "" }
    func hasOwn(_ p: Int) -> Bool { !other(p).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// Every other question has its answer: this one's sends them all.
    var othersAnswered: Bool { question.questions.indices.allSatisfy { $0 == at || draft.isAnswered($0) } }

    func turn(to p: Int) { withAnimation(.easeOut(duration: 0.16)) { at = p } }

    /// Counts the asks to write the own words, which the view follows with the cursor.
    private(set) var writes = 0
    /// A bot's question stands as a card for each of its questions (`BotQuestionView`): a press answers one, and all go once each has its own.
    @ObservationIgnored var cards = false
    private(set) var ended: Set<Int> { willSet { if newValue != ended { resizes() } } didSet { keep() } }
    /// The first question without an answer: the keys are its.
    var turn: Int? { sending ? nil : question.questions.indices.first { !ended.contains($0) } }
    func press(_ i: Int, in p: Int) {
        guard !sending else { return }
        if question.questions[p].multiSelect { ended.remove(p); draft.toggle(i, in: p); return }
        if !draft.isPicked(i, in: p) { draft.toggle(i, in: p) }
        end(p)
    }
    func end(_ p: Int) {
        guard !sending, draft.isAnswered(p) else { return }
        ended.insert(p)
        guard ended.count == all, let answers = draft.answers else { return }
        send { [self] in
            let accepted = await onSubmit(question, answers)
            // Keep every pick. Return and the last question's controls must work again if the answers didn't go.
            if !accepted { ended.remove(p) }
            return accepted
        }
    }
    /// The answers when the person wrote something in the message box instead: their words for every question they had not answered yet.
    static func answers(to q: AskQuestion, words: String) -> [String: String] {
        let run = open?.question.callId == q.callId ? open : nil
        return Dictionary(q.questions.indices.map { (q.questions[$0].text, run?.ended.contains($0) == true ? run!.draft.answer(for: $0) : words) }, uniquingKeysWith: { a, b in a == b ? a : a + "; " + b })
    }

    /// Option with a number: that option, or, with the number after the last one, the own words. False where there is none.
    @discardableResult func pick(number: Int) -> Bool {
        if cards {
            guard let p = turn, question.questions[p].options.indices.contains(number - 1) else { return false }
            press(number - 1, in: p)
            return true
        }
        let n = question.questions[at].options.count
        guard !sending, (1...n + 1).contains(number) else { return false }
        if number <= n { mark(number - 1) } else { writes += 1 }
        return true
    }

    /// A press on an option marks it: the one, or one of several.
    func mark(_ i: Int) {
        guard !sending else { return }
        if question.questions[at].multiSelect { draft.toggle(i, in: at); return }
        draft.other[at] = nil
        if !draft.isPicked(i, in: at) { draft.toggle(i, in: at) }
    }
    /// As `mark`, and a question that takes one is answered with it.
    func choose(_ i: Int) {
        mark(i)
        if !question.questions[at].multiSelect { goOn() }
    }

    /// The person's own words. The key on the screen says Send, and an attached Return does the same.
    func write(_ text: String) {
        // The Return key alone, as in the message box: a pasted text that ends in a new line brings more than that, and sends nothing.
        let before = other(at), sends = ComposerView.returned(before, text), part = question.questions[at]
        draft.other[at] = sends ? before : text
        if !part.multiSelect, hasOwn(at), let picked = part.options.indices.first(where: { draft.isPicked($0, in: at) }) { draft.toggle(picked, in: at) }
        if sends { goOn() }
    }

    /// This question answered: on to the next one still open, or, with none left, all of them sent.
    func goOn() {
        if cards { if let turn { end(turn) }; return }
        guard !sending, draft.isAnswered(at) else { return }
        if let open = (1..<max(all, 1)).map({ (at + $0) % all }).first(where: { !draft.isAnswered($0) }) { return turn(to: open) }
        guard let answers = draft.answers else { return }
        send { [question, onSubmit] in await onSubmit(question, answers) }
    }
    func skip() { if let onSkip { send { [question] in await onSkip(question) } } }

    private func send(_ act: @escaping () async -> Bool) {
        guard !sending else { return }
        sending = true
        Task { _ = await act(); sending = false }
    }
}
