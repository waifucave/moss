#if DEBUG
import SwiftUI

/// The screen the audit's own rows are measured on (`-settingsTab audit-box-pale` or `audit-box-clear`): a box that scrolls, whose edge
/// cuts a text off above its letters, as a question's options stand at the largest text size.
struct AuditBox: ViewModifier {
    static let cut = "Below the edge"
    let page: String?

    func body(content: Content) -> some View {
        if let page, page.hasPrefix("audit-box-") { box(pale: page == "audit-box-pale") }
        else if let page, page.hasPrefix("audit-name-") { name(String(page.dropFirst("audit-name-".count))) } else { content }
    }

    /// A bot's name as it stands in the bar, for the check that measures it: on the page's plain ground (`clear`), in pale letters (`pale`), and with a line of
    /// the chat right behind its letters and no glass between them (`line`).
    private func name(_ way: String) -> some View {
        ZStack {
            Color(uiColor: .systemBackground)
            if way == "line" { Text("like to clear the old build folder").font(.body).foregroundStyle(.primary).lineLimit(1).fixedSize().offset(x: 5, y: 7).accessibilityHidden(true) }
            Text("Alpha").font(.body).foregroundStyle(way == "pale" ? Color(uiColor: UIColor { UIColor(white: $0.userInterfaceStyle == .dark ? 0.24 : 0.8, alpha: 1) }) : .primary)
                .padding(.horizontal, 40).padding(.vertical, 20)
                .accessibilityElement(children: .contain).accessibilityLabel("Alpha").accessibilityIdentifier("bot-top-name")
        }
        .ignoresSafeArea()
    }

    private func box(pale: Bool) -> some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(1..<6) { Text("Line \($0)").font(.system(size: 20)).frame(height: 48) }
                    Text(Self.cut).font(.system(size: 48)).foregroundStyle(pale ? Color(white: 0.8) : .black)
                    ForEach(6..<14) { Text("Line \($0)").font(.system(size: 20)).frame(height: 48) }
                }
                .frame(maxWidth: .infinity, alignment: .leading).foregroundStyle(.black)
            }
            // Five lines and the empty top of the sixth: its letters begin below.
            .frame(height: 248)
            // What shows on under the box, as the page does under a question: the audit reads these faint strokes as the cut-off text's own
            // letters. Shapes, so they are nothing of their own to it.
            HStack(spacing: 9) { ForEach(0..<20) { _ in Rectangle().fill(Color(white: 0.85)).frame(width: 7, height: 34) } }
                .padding(.vertical, 8)
            Spacer()
        }
        .padding(24).padding(.top, 60).background(Color.white)
    }
}
#endif
