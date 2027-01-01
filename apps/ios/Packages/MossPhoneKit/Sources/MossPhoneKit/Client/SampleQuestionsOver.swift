import Foundation

#if DEBUG
/// Questions of a coding session that are over, each way the phone draws them.
extension SampleData {
    static let codeQuestionsOver: [ChatMessage] = {
        let place = AskedQuestion.Part(header: "Computers", text: "Which environments should run the nightly backup?", options: ["Studio", "Laptop", "Cloud environment"], multi: true)
        let time = AskedQuestion.Part(header: "Time", text: "The nightly backup takes about an hour and the photos are copied before it. When should it start, so that both are done before you sit down to work?",
                                      options: ["At two (Recommended)", "At four", "Only at weekends"])
        func over(_ n: Int64, _ parts: [AskedQuestion.Part], _ state: AskedQuestion.State, _ answers: [(AskedQuestion.Part, String)] = []) -> ChatMessage {
            ChatMessage(id: "c1#\(n)", role: .question, text: parts[0].text, at: ago(3000 - n * 300),
                        question: AskedQuestion(callId: "call_c\(n)", parts: parts, state: state, given: answers.map { .init(question: $0.0.text, answer: $0.1) }))
        }
        return [
            over(1, [time], .answered, [(time, "At two (Recommended)")]),
            over(2, [place, time], .answered, [(place, "Studio, Laptop, the old one in the attic"), (time, "After the photos, and only when the laptop is at home")]),
            over(3, [place, time], .answered, [(time, "At four")]),
            over(4, [place], .skipped),
            over(5, [place], .withdrawn),
            over(6, [time], .answered, [(time, "Not at a fixed hour. " + String(repeating: "First the photos, then the documents, and the rest only when both are done and nothing else runs. ", count: 6))]),
        ]
    }()

    private static let planText = """
    ## Dark mode for the settings page

    1. Move the colours of `settings.css` onto the theme's tokens. Today eleven of them are written out.
    2. Follow the system's choice, with a switch for **Light**, **Dark** and **System**.
    3. Test both, and take pictures of every tab.
    4. Read every tab once with a screen reader, and mend what it says of the switch.
    5. Look for colours written out on the other pages, and list them. Mending those is a piece of its own.
    6. Say in the release notes where the switch is.

    The page's layout stays as it is. What I am least sure of: the charts keep colours of their own, and two of them can't be read on a dark ground. I would give them a light panel for now.
    """
    /// A coding session's finished plan, waiting; and one the person sent back with words.
    static let plan = AskQuestion(callId: "ask_plan", questions: [.init(header: "Plan", text: "Start with this plan?", options: [.init(label: "Start"), .init(label: "Keep planning")], plan: planText)])
    static let codePlan: [ChatMessage] = {
        let part = AskedQuestion.Part(header: "Plan", text: "Start with this plan?", options: ["Start", "Keep planning"], plan: planText)
        return [
            ChatMessage(id: "p1", role: .user, text: "Give the settings page a dark mode", at: ago(900)),
            ChatMessage(id: "p2", role: .question, text: part.text, at: ago(700), question: AskedQuestion(callId: "call_plan", parts: [part], state: .answered, given: [.init(question: part.text, answer: "Look at the charts too.")])),
            ChatMessage(id: "p3", role: .agent, text: "I looked at the charts as well. Here is the plan again, with them in it.", at: ago(600)),
        ]
    }()

    /// A turn that ended with a card (`SessionRow.closing`): its last words hold the question too.
    static func closingTurn(japanese: Bool) -> [ChatMessage] {
        japanese ? [
            ChatMessage(id: "k1", role: .user, text: "散歩コースの冊子を印刷できるようにして", at: ago(900)),
            ChatMessage(id: "k2", role: .agent, text: "十二のコースすべてに地図とルートカードが付きました。試し刷りも問題ありません。索引はまだ空のままです。索引は距離順にまとめますか？", at: ago(600)),
        ] : [
            ChatMessage(id: "k1", role: .user, text: "Get the walking guide ready to print", at: ago(900)),
            ChatMessage(id: "k2", role: .agent, text: "All twelve walks have a map and a route card now, and the proof prints cleanly. The index is still empty. Should I group it by distance?", at: ago(600)),
        ]
    }
    static func withClosing(_ row: SessionRow, japanese: Bool) -> SessionRow {
        var row = row
        row.title = japanese ? "散歩コースの冊子" : "Walking guide"
        row.status = .idle; row.waiting = nil; row.needsYou = NeedsYou(cards: 0, questions: 1)
        row.closing = japanese
            ? ClosingCard(id: "card_k", recap: "十二のコースすべてに地図とルートカードができ、試し刷りも問題ありません。索引はまだ空のままです。", ask: "索引は距離順にまとめますか？",
                          actions: ["距離順にまとめる", "出発地点ごとにまとめる", "索引なしで印刷する", "あとで決める"])
            : ClosingCard(id: "card_k", recap: "All twelve walks have a map and a route card, and the proof prints cleanly. The index is still empty.", ask: "Group the index by distance?",
                          actions: ["Group by distance", "By starting point"])
        return row
    }
}
#endif
