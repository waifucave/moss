import SwiftUI

/// One call's questions being answered: which one shows, what is picked, and where an answer goes on to. The two question cards
/// (`BotQuestionView`, `CodeQuestionView`) draw it.
@MainActor @Observable
final class QuestionRun {
    /// The bot's question that stands in the conversation on the screen: Return in the empty message box presses its button.
    @ObservationIgnored static weak var open: QuestionRun?
    let question: AskQuestion
    private(set) var draft: QuestionDraft
    private(set) var at = 0
    private(set) var sending = false
    /// Answers the question that was drawn (the model refuses if another one has taken its place meanwhile).
    @ObservationIgnored private let onSubmit: (AskQuestion, [String: String]) async -> Bool
    @ObservationIgnored private let onSkip: (AskQuestion) async -> Bool

    init(_ question: AskQuestion, onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: @escaping (AskQuestion) async -> Bool) {
        self.question = question; self.onSubmit = onSubmit; self.onSkip = onSkip
        draft = QuestionDraft(question)
    }

    var all: Int { question.questions.count }
    func other(_ p: Int) -> String { draft.other[p] ?? "" }
    func hasOwn(_ p: Int) -> Bool { !other(p).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// Every other question has its answer: this one's sends them all.
    var othersAnswered: Bool { question.questions.indices.allSatisfy { $0 == at || draft.isAnswered($0) } }

    func turn(to p: Int) { withAnimation(.easeOut(duration: 0.16)) { at = p } }

    /// Counts the asks to write the own words, which the view follows with the cursor.
    private(set) var writes = 0
    /// Option with a number: that option, or, with the number after the last one, the own words. False where there is none.
    @discardableResult func pick(number: Int) -> Bool {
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
        let sends = text.hasSuffix("\n"), part = question.questions[at]
        draft.other[at] = sends ? String(text.dropLast()) : text
        if !part.multiSelect, hasOwn(at), let picked = part.options.indices.first(where: { draft.isPicked($0, in: at) }) { draft.toggle(picked, in: at) }
        if sends { goOn() }
    }

    /// This question answered: on to the next one still open, or, with none left, all of them sent.
    func goOn() {
        guard !sending, draft.isAnswered(at) else { return }
        if let open = (1..<max(all, 1)).map({ (at + $0) % all }).first(where: { !draft.isAnswered($0) }) { return turn(to: open) }
        guard let answers = draft.answers else { return }
        send { [question, onSubmit] in await onSubmit(question, answers) }
    }
    func skip() { send { [question, onSkip] in await onSkip(question) } }

    private func send(_ act: @escaping () async -> Bool) {
        guard !sending else { return }
        sending = true
        Task { _ = await act(); sending = false }
    }
}
