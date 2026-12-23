#if DEBUG
import SwiftUI

/// The screen the audit's own rows are measured on (`-settingsTab audit-box-pale` or `audit-box-clear`): a box that scrolls, whose edge
/// cuts a text off above its letters, as a question's options stand at the largest text size.
struct AuditBox: ViewModifier {
    static let cut = "Below the edge"
    let page: String?

    func body(content: Content) -> some View {
        if let page, page.hasPrefix("audit-box-") { box(pale: page == "audit-box-pale") } else { content }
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
            // What shows on under the box, as the page does under a question: the audit reads these faint letters as the cut-off text's own.
            // Drawn, so they are no text of their own to it.
            Canvas { drawing, _ in drawing.draw(Text("Under the box").font(.system(size: 40)).foregroundStyle(Color(white: 0.85)), at: .zero, anchor: .topLeading) }
                .frame(height: 60).accessibilityHidden(true)
            Spacer()
        }
        .padding(24).padding(.top, 60).background(Color.white)
    }
}
#endif
