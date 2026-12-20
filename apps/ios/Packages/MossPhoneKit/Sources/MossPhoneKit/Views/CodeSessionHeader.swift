import SwiftUI

struct CodeSessionHeader: View {
    let session: SessionControls
    let onBrowser: (() -> Void)?
    let siteIcon: String?

    var body: some View {
        let row = session.row
        // At 3× the leading disc starts at 60 px and spans 132 px. The title
        // starts at 228 px, leaving 12 pt after the disc on every phone width.
        HStack(spacing: 12) {
            RoundButton(symbol: "chevron.backward", label: "Sessions", action: session.open)
                .accessibilityIdentifier("sidebar-open")
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title ?? "Session").font(.subheadline.weight(.semibold))
                    .fadesWhenLong(alwaysFade: true)
                Text([row.computer, row.project].filter { !$0.isEmpty }.joined(separator: " • "))
                    .font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(row.title ?? "Session")
            .accessibilityValue([row.computer, row.project].filter { !$0.isEmpty }.joined(separator: ", "))
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("session-title")
            if let onBrowser {
                Button(action: onBrowser) { SiteMark(icon: siteIcon).frame(width: 44, height: 44) }
                    .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel("Browser").accessibilityIdentifier("browser-button")
            }
            Menu {
                Section {
                    Button("New session", systemImage: "square.and.pencil", action: session.create)
                }
                Section(row.title ?? "Session") {
                    Button("Copy session ID", systemImage: "doc.on.doc") { UIPasteboard.general.string = row.id }
                }
            } label: {
                Image(systemName: "ellipsis").font(.body.bold()).frame(width: 44, height: 44)
                    .glassEffect(.regular.interactive(), in: .circle)
            }
            .menuOrder(.fixed).buttonStyle(.plain).accessibilityLabel("Session actions").accessibilityIdentifier("session-more")
        }
        .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 12)
        .accessibilityElement(children: .contain).accessibilityIdentifier("session-top")
    }
}

struct CodeAnswerActions: View {
    let message: ChatMessage

    var body: some View {
        // 16 pt symbols on the same baseline as the 12 pt time. Keep the
        // targets 44 pt high even though the visible symbols are much smaller.
        HStack(spacing: 0) {
            Button { UIPasteboard.general.string = message.text } label: {
                Image(systemName: "doc.on.doc").frame(width: 44, height: 44)
            }.accessibilityLabel("Copy answer")
            ShareLink(item: message.text) {
                Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
            }.accessibilityLabel("Share answer")
            Text(Date(timeIntervalSince1970: Double(message.at) / 1000),
                 format: .dateTime.weekday(.wide).hour().minute())
                .font(.caption).padding(.leading, 6)
        }
        .font(.callout).foregroundStyle(Theme.subtle).buttonStyle(.plain)
        .padding(.leading, -12)
    }
}
