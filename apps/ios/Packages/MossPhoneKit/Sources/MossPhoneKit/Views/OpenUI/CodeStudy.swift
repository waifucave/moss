import OpenUI
import SwiftUI

@OpenUIName("Quiz")
@OpenUIComponent
struct CWQuiz: View {
    var questions: [CWQuestion]
    @State private var picked: Int? = nil
    @State private var index = 0
    @State private var scores: [Bool] = []
    @Environment(\.visualBlock) private var block
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if questions.indices.contains(index) {
                let question = questions[index]
                let graded = scores.indices.contains(index)
                Text(verbatim: "\(index + 1). " + question.prompt).font(.headline)
                ForEach(question.choices.indices, id: \.self) { i in
                    Button { picked = i } label: {
                        Label { Text(question.choices[i]) } icon: { MossGlyph(i == picked ? .checkCircle : .circle, size: 20) }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }.buttonStyle(.plain).disabled(graded)
                }
                if let hint = question.hint { DisclosureGroup("Hint") { Text(verbatim: hint) }.id(index) }
                if !question.choices.contains(question.answer) { Text("Answer unavailable") }
                else if graded {
                    Text(verbatim: scores[index] ? phoneText("Correct") : phoneText("Answer · {0}", question.answer)).bold()
                    if let explanation = question.explanation { Text(verbatim: explanation) }
                    Button(index + 1 == questions.count ? phoneText("Finish") : phoneText("Next question")) { picked = nil; index += 1 }.buttonStyle(.bordered)
                } else {
                    Button("Check answer") {
                        if let picked, scores.count == index { scores.append(question.choices[picked] == question.answer) }
                    }.buttonStyle(.borderedProminent).disabled(picked == nil)
                }
            } else {
                Text(phoneText("{0} of {1} correct", scores.filter { $0 }.count, questions.count))
                Button("Restart") { scores = []; index = 0; picked = nil }
            }
        }.disabled(block.live)
    }
}

@OpenUIName("Deck")
@OpenUIComponent
struct CWDeck: View {
    var cards: [CWFlashcard]
    @State private var pending: [Int]? = nil
    @State private var flipped = false
    @Environment(\.visualBlock) private var block
    var body: some View {
        let queue = pending ?? Array(cards.indices)
        VStack(alignment: .leading, spacing: 12) {
            if let i = queue.first, cards.indices.contains(i) {
                Text(phoneText("{0} remaining", queue.count)).font(.caption)
                Text(verbatim: cards[i].front).font(.headline)
                if flipped {
                    Text(verbatim: cards[i].back)
                    VisualFlow {
                        Button("Review again") { pending = Array(queue.dropFirst()) + [i]; flipped = false }
                        Button("Got it") { pending = Array(queue.dropFirst()); flipped = false }
                    }
                } else { Button("Show answer") { flipped = true } }
            } else {
                Text("Review complete")
                Button("Restart") { pending = nil; flipped = false }
            }
        }.disabled(block.live).buttonStyle(.bordered)
    }
}

@OpenUIName("Flow")
@OpenUIComponent
struct CWFlow: View {
    var steps: [CWStep]
    @State private var picked = 0
    @Environment(\.visualBlock) private var block
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(steps.indices, id: \.self) { i in
                let step = steps[i]
                let next = step.next ?? steps.dropFirst(i + 1).prefix(1).map(\.title)
                if i > 0 { Divider() }
                Button { picked = i } label: {
                    Label { Text(step.title) } icon: { MossGlyph(i == picked ? .record : .circle, size: 20) }.font(.headline)
                }
                if picked == i { Text(verbatim: step.detail) }
                if next.isEmpty { Text("End").font(.caption) }
                VisualFlow {
                    ForEach(next, id: \.self) { name in
                        let destination = steps.firstIndex { $0.title == name }
                        Button("→ " + name) { if let destination { picked = destination } }
                            .disabled(destination == nil).buttonStyle(.bordered)
                    }
                }
            }
        }.disabled(block.live)
    }
}
