import AVFoundation
import SwiftUI

/// The phone reads an answer locally. Only an explicit press starts playback.
@MainActor @Observable
final class AnswerReader: NSObject, AVSpeechSynthesizerDelegate {
    private(set) var reading: String?
    @ObservationIgnored private var current: ObjectIdentifier?
    @ObservationIgnored private lazy var speaker: AVSpeechSynthesizer = {
        let s = AVSpeechSynthesizer()
        s.delegate = self
        return s
    }()
    func toggle(_ message: ChatMessage) {
        let same = reading == message.id
        stop()
        guard !same, !message.coming, !message.text.isEmpty else { return }
        let text = Markdown.plainText(Markdown.cachedBlocks(message.text), spoken: true)
        guard !text.isEmpty else { return }
        let utterance = AVSpeechUtterance(string: text)
        current = ObjectIdentifier(utterance)
        reading = message.id
        speaker.speak(utterance)
    }
    func stop() {
        guard reading != nil else { return }
        reading = nil; current = nil
        speaker.stopSpeaking(at: .immediate)
    }
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let token = ObjectIdentifier(utterance)
        Task { @MainActor in
            if token == current { reading = nil; current = nil }
        }
    }
}

struct TurnList: View {
    let board: WorkBoard
    @State private var query = ""
    @State private var loading = false
    var body: some View {
        List {
            if let model = board.conversation {
                ForEach(model.messages.reversed().filter { message in
                    [.user, .bot, .agent].contains(message.role) && !message.coming && !message.takenBack &&
                        !message.text.isEmpty && (query.isEmpty || message.text.localizedCaseInsensitiveContains(query))
                }) { message in
                    if let seq = EarlierShown.seq(ofMessage: message.id) {
                        Button {
                            board.showing = nil; board.jump = seq
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                HStack {
                                    Text(message.role == .user ? phoneText("You") : phoneText("Agent")).font(.subheadline.weight(.medium))
                                    Spacer()
                                    Text(Date(timeIntervalSince1970: Double(message.at) / 1000), format: .dateTime.month().day().hour().minute())
                                        .font(.footnote).foregroundStyle(Theme.subtle)
                                }
                                Text(verbatim: Sealed.visible(String(message.text.prefix(500)))).fadesWhenLong(wrapLines: 4)
                            }.frame(minHeight: 52)
                        }.buttonStyle(.plain)
                    }
                }
                if loading { ProgressView() }
                else if model.hasEarlier {
                    Button("Load earlier messages") {
                        loading = true
                        Task { await model.loadEarlier(); loading = false }
                    }
                }
            }
        }
        .navigationTitle("Go to message").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: phoneText("Search messages"))
    }
}

/// The engine measures the exact question in UTF-16. Keep the two surrounding fragments in reading order.
struct QuestionPassage: Equatable {
    let before, question, after: String
    init?(_ q: InputQuestion, in text: String) {
        guard q.start >= 0, q.start < q.end, q.end <= text.utf16.count,
              let range = Range(NSRange(location: Int(q.start), length: Int(q.end - q.start)), in: text) else { return nil }
        before = String(text[..<range.lowerBound])
        question = String(text[range])
        after = String(text[range.upperBound...])
    }
}

struct PendingInput: View {
    let board: WorkBoard
    let row: SessionRow
    @State private var hidden: Int64?
    var body: some View {
        if let question = row.inputQuestion, question.seq != hidden {
            HStack(spacing: 8) {
                Button { board.question = question; board.jump = question.seq } label: {
                    Label(words(question), moss: .question).font(.subheadline).fadesWhenLong(wrapLines: 2)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }.accessibilityHint("Go to the question")
                Button(phoneText("Dismiss reminder"), moss: .close) { hidden = question.seq }.labelStyle(.iconOnly).frame(width: 44, height: 44)
            }.buttonStyle(.plain)
        }
    }
    private func words(_ question: InputQuestion) -> String {
        guard let message = board.conversation?.messages.last(where: { $0.id == "\(row.id)#\(question.seq)" }),
              let passage = QuestionPassage(question, in: message.text) else {
            return phoneText("Go to the question")
        }
        return Sealed.visible(passage.question)
    }
}
