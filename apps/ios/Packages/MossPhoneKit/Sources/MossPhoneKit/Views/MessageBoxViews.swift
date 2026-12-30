import SwiftUI

/// A line that can't be used is grey by its own colour alone: the system's plain style would dim the reason it gives once more.
private struct CommandLineStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.5 : 1) }
}

/// What stands over a coding session's composer: the commands of a typed `/`, and the messages that wait for the running turn's end.
struct CommandList: View {
    let rows: [SlashCommand]
    let pick: (SlashCommand) -> Void
    /// The glass card's edge, as the open composer's.
    static let radius: CGFloat = 28
    @ScaledMetric(relativeTo: .body) private var row: CGFloat = 56
    /// Four rows stand whole; of more, three and the beginning of the next, and they scroll. Over the keyboard there is room for no more.
    private var more: Bool { rows.count > 4 }
    private var height: CGFloat { more ? row * 3.6 + 8 : CGFloat(rows.count) * row + 16 }
    private static let fade: CGFloat = 32

    var body: some View {
        ScrollView(.vertical) {
            LazyVStack(spacing: 0) {
                ForEach(rows) { c in
                    Button { pick(c) } label: {
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(verbatim: "/" + c.name).font(.body).foregroundStyle(c.off == nil ? Color.primary : Theme.subtle).fadesWhenLong(wrapLines: 1).layoutPriority(1)
                                if let takes = c.takes { Text(verbatim: takes).font(.subheadline).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1) }
                            }
                            if let off = c.off { Text(verbatim: off).font(.footnote).foregroundStyle(Theme.subtle).modifier(FadingLines(lines: 2)).multilineTextAlignment(.leading) }
                            else if !c.about.isEmpty { Text(verbatim: c.about).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1) }
                        }
                        .padding(.horizontal, 20)
                        .frame(maxWidth: .infinity, minHeight: row, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(CommandLineStyle())
                    .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
                    .accessibilityLabel("/" + c.name).accessibilityValue(c.off ?? c.about)
                    .accessibilityIdentifier("command-" + c.name)
                    // Last, so that it is said of the whole line, too.
                    .disabled(c.off != nil)
                }
            }
            .padding(.top, 8).padding(.bottom, more ? Self.fade : 8)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollIndicators(.hidden)
        // On a small phone it gives way before the box does.
        .frame(minHeight: min(row * 1.6, height), idealHeight: height, maxHeight: height)
        .layoutPriority(-1)
        // A row at the foot fades out, never cut through its words.
        .mask {
            VStack(spacing: 0) {
                Color.black
                LinearGradient(colors: [.black, .black.opacity(more ? 0 : 1)], startPoint: .top, endPoint: .bottom).frame(height: Self.fade)
            }
        }
        .background { RoundedRectangle(cornerRadius: Self.radius, style: .continuous).fill(ComposerView.openGround) }
        .clipShape(.rect(cornerRadius: Self.radius, style: .continuous))
        .glassEffect(.regular, in: .rect(cornerRadius: Self.radius, style: .continuous))
        .dynamicTypeSize(...ComposerMetrics.fieldCap)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain).accessibilityIdentifier("commands")
    }
}

/// The messages that wait: each a line with what can be done with it.
struct WaitingMessages: View {
    let messages: [MessageBox.Waiting]
    /// A message sent now joins the running turn; false: it takes its place.
    let joins: Bool
    let sendNow: (MessageBox.Waiting) -> Void
    let takeBack: (MessageBox.Waiting) -> Void
    @ScaledMetric(relativeTo: .subheadline) private var row: CGFloat = 44

    var body: some View {
        ScrollView(.vertical) {
            VStack(spacing: 0) { ForEach(messages) { line($0) } }.padding(.vertical, 2)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollIndicators(.hidden)
        .frame(height: min(CGFloat(messages.count), 3.5) * max(row, 44) + 4)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22, style: .continuous))
        .dynamicTypeSize(...ComposerMetrics.fieldCap)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain).accessibilityLabel("Waiting messages").accessibilityIdentifier("waiting-messages")
    }

    private func line(_ m: MessageBox.Waiting) -> some View {
        let files = m.images + m.files
        return HStack(spacing: 0) {
            Text(verbatim: m.words.replacingOccurrences(of: "\n", with: " ")).font(.subheadline).fadesWhenLong(wrapLines: 1)
                .accessibilityLabel(m.words)
            if files > 0 { Text(files == 1 ? phoneText("1 file") : phoneText("{0} files", files)).font(.footnote).foregroundStyle(Theme.subtle).fixedSize().padding(.leading, 8) }
            Spacer(minLength: 8)
            act(.arrowUp, joins ? phoneText("Send now") : phoneText("Stop and send now")) { sendNow(m) }
            act(.close, phoneText("Take back")) { takeBack(m) }
        }
        .padding(.leading, 18).padding(.trailing, 4)
        .frame(minHeight: max(row, 44))
        .accessibilityElement(children: .contain).accessibilityIdentifier("waiting-\(m.seq)")
    }

    private func act(_ icon: MossIcon, _ label: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            MossGlyph(icon, size: 18).foregroundStyle(Theme.subtle).dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(label)
    }
}
