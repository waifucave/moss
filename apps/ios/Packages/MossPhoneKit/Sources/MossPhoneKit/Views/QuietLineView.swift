import SwiftUI

/// A coding session's quiet lines: grey words, and where there is more to say a small chevron that opens it in place. The desktop's, in the phone's
/// own letters and motion (`ThinkingRow`'s).
struct QuietLineView: View {
    let message: ChatMessage
    let model: ConversationModel
    @Environment(\.workBoard) private var board

    var body: some View {
        switch message.quiet {
        case .connection:
            Fold(label: phoneText("Connection problem"), id: "connection-problem") {
                Text("Connection problem").fadesWhenLong()
            } more: {
                if message.text.isEmpty {
                    Text("The provider didn’t respond. MOSS tried the request again.").fixedSize(horizontal: false, vertical: true)
                } else {
                    TurnFailure(message: message, model: model, card: false)
                }
            }
        case .tasks(let tasks):
            let words = FinishedWords(tasks)
            Fold(label: words.line, id: "finished-tasks") { FinishedTitle(words: words) } more: {
                ForEach(tasks.indices, id: \.self) { i in
                    if let board, let row = printed(tasks[i]) {
                        VStack(alignment: .leading, spacing: 2) {
                            Button { board.showing = .detail(row) } label: {
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    said(tasks[i]).multilineTextAlignment(.leading)
                                    MossGlyph(.chevronRight, size: 13).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }.accessibilityHidden(true)
                                    Spacer(minLength: 0)
                                }
                                .frame(minHeight: QuietLineView.height, alignment: .leading).contentShape(.rect)
                            }
                            .buttonStyle(.plain).accessibilityHint(phoneText("Open the output")).accessibilityIdentifier("finished-task-" + row.id)
                            report(tasks[i])
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    } else {
                        VStack(alignment: .leading, spacing: 2) { said(tasks[i]); report(tasks[i]) }
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityElement(children: .combine)
                    }
                }
                // What can still be had is known by the session's tasks as they are now.
                .task { await board?.refresh() }
            }
        case .compacted(let tokens):
            Text(verbatim: CompactedWords.line(tokens)).font(.subheadline).foregroundStyle(Theme.subtle)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: QuietLineView.height, alignment: .leading)
                .accessibilityIdentifier("compacted-session")
        default: EmptyView()
        }
    }

    private func said(_ task: FinishedTask) -> Text { Text(verbatim: "\(Sealed.visible(task.title)) · \(task.end.words)") }
    @ViewBuilder private func report(_ task: FinishedTask) -> some View {
        if let report = task.report, !report.isEmpty { Text(verbatim: report).textSelection(.enabled) }
    }
    /// The task as the session still keeps it, with an output to read.
    private func printed(_ task: FinishedTask) -> SessionWork.Row? {
        guard let id = task.id else { return nil }
        return board?.list?.tasks.first { $0.id == id && $0.output == true }
    }

    static let height: CGFloat = 36
    /// For pictures (`-quietOpen`, a Debug launch argument): every line starts open. A Release build has none.
    static var startsOpen: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-quietOpen")
        #else
        false
        #endif
    }

    private struct Fold<Title: View, More: View>: View {
        let label: String
        let id: String
        @ViewBuilder let title: Title
        @ViewBuilder let more: More
        @State private var open = QuietLineView.startsOpen
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        var body: some View {
            VStack(alignment: .leading, spacing: 4) {
                Button { withAnimation(reduceMotion || Motion.stillForTests ? nil : .easeOut(duration: 0.2)) { open.toggle() } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        title
                        MossGlyph(.chevronRight, size: 15).rotationEffect(.degrees(open ? 90 : 0))
                            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }.accessibilityHidden(true)
                        Spacer(minLength: 0)
                    }
                    .font(.subheadline).foregroundStyle(Theme.subtle)
                    .frame(minHeight: QuietLineView.height, alignment: .leading)
                    // The free space above and below takes the finger too.
                    .contentShape(.rect.inset(by: -4))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(label)
                .accessibilityValue(open ? phoneText("Open") : phoneText("Closed"))
                .accessibilityHint(open ? phoneText("Hide details") : phoneText("Show details"))
                .accessibilityIdentifier(id)
                if open {
                    VStack(alignment: .leading, spacing: 6) { more }
                        .font(.footnote).foregroundStyle(Theme.subtle)
                        .padding(.leading, 12)
                        .overlay(alignment: .leading) { Rectangle().fill(Color.primary.opacity(0.15)).frame(width: 2) }
                        .padding(.leading, 2).padding(.bottom, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// "Check the labels failed, 2 tasks completed": a long name fades, how it ended stays in sight. The largest letters wrap instead.
private struct FinishedTitle: View {
    let words: FinishedWords
    @Environment(\.dynamicTypeSize) private var typeSize
    private var end: AttributedString {
        var failed = AttributedString(FinishedWords.failed)
        failed.foregroundColor = Theme.failedWord
        return failed + AttributedString(words.rest)
    }
    var body: some View {
        if let before = words.before {
            if words.named, !typeSize.isAccessibilitySize {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(verbatim: before).fadesWhenLong()
                    Text(end).lineLimit(1).fixedSize().layoutPriority(1)
                }
            } else {
                Text(AttributedString(before + " ") + end).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
        } else {
            Text(verbatim: words.rest).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// What the working line says while a request is tried again, with how long the turn has run.
struct RetryWords: View {
    let retry: TurnRetry
    /// When the turn began, by the environment's clock; `nil`: not known here, so no time is said.
    let since: Int64?
    @Environment(\.nowMs) private var fixed
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { clock in
            let now = fixed ?? Int64(clock.date.timeIntervalSince1970 * 1000)
            let time = since.map { ThinkingBlock.duration(max(0, now - $0)) }
            Text(verbatim: [retry.line, time].compactMap { $0 }.joined(separator: "  "))
                .font(.subheadline.monospacedDigit()).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
        }
    }
}
