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
}
#endif
