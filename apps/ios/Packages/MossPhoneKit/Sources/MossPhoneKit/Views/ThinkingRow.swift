import SwiftUI

/// A coding session's reasoning block as one quiet row (the desktop's `ThinkingRow`, in the phone's own shape): its title
/// (the action), "Thinking" while it runs or "Thought" once done, then the time it took; a press opens its text in place
/// under a thin rule, or the one line that says the provider kept it hidden. Plain ink, never a colour; a long title fades
/// at its end, and wraps at the accessibility sizes.
struct ThinkingRow: View {
    let block: ThinkingBlock
    /// The conversation's turn runs: a live block in it is running.
    let turnRunning: Bool
    @State private var open = ThinkingRow.startsOpen
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var still: Bool { systemReduceMotion || Motion.stillForTests }

    /// For pictures (`-thinkingOpen`, a Debug launch argument): every row that can open starts open. A Release build has none.
    static var startsOpen: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-thinkingOpen")
        #else
        false
        #endif
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    /// One line faded at its end; at the accessibility sizes the whole title, wrapped (never cut with "…").
    @ViewBuilder private var title: some View {
        let text = Text(verbatim: label).font(.footnote).foregroundStyle(Theme.subtle)
        if typeSize.isAccessibilitySize {
            text.fixedSize(horizontal: false, vertical: true)
        } else {
            text.fadesWhenLong()
        }
    }

    private var running: Bool { block.isRunning(turnRunning: turnRunning) }
    private var canOpen: Bool { block.canOpen(turnRunning: turnRunning) }
    private var label: String {
        if let title = block.title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return block.label(turnRunning: turnRunning)
        }
        if running { return phoneText(ThinkingBlock.running) }
        guard let ms = block.durationMs else { return phoneText(ThinkingBlock.done) }
        return phoneText("Thought it through · {0}", ThinkingBlock.duration(ms))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { if canOpen { withAnimation(still ? nil : .easeOut(duration: 0.2)) { open.toggle() } } } label: {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    title
                        .modifier(Breathing(on: running && !still))
                    if canOpen {
                        MossGlyph(.chevronRight, size: 15)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Theme.subtle)
                            .rotationEffect(.degrees(open ? 90 : 0))
                            .accessibilityHidden(true)
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canOpen)
            .accessibilityLabel(label)
            .accessibilityValue(canOpen ? (open ? phoneText("Open") : phoneText("Closed")) : "")
            .accessibilityHint(canOpen ? (open ? phoneText("Hides the reasoning") : phoneText("Shows the reasoning")) : "")
            .accessibilityAddTraits(running ? .updatesFrequently : [])
            .accessibilityIdentifier("thinking-\(block.blockId)")

            if open && canOpen {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: block.hidden ? phoneText(ThinkingBlock.hiddenText) : block.body)
                        .font(.footnote)
                        .foregroundStyle(Theme.subtle)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    if block.truncated && !block.hidden {
                        Text(verbatim: phoneText(ThinkingBlock.truncatedText)).font(.caption2).foregroundStyle(Theme.subtle)
                    }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Color.primary.opacity(0.15)).frame(width: 2) }
                .padding(.leading, 2)
                .padding(.bottom, 4)
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, open && canOpen ? 7 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// A running row's title breathes, as the desktop's does; still when motion is reduced.
private struct Breathing: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        if on {
            MovesWhileSeen { seen in
                // (As many pictures as the dots: from one to the next its ink changes by two hundredths at most.)
                TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !seen)) { tl in
                    let t = tl.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2) / 2
                    #if DEBUG
                    let _ = CalmWatch.drew("title")
                    #endif
                    content.opacity(0.55 + 0.45 * (0.5 + 0.5 * cos(t * 2 * .pi)))
                }
            }
        } else {
            content
        }
    }
}
