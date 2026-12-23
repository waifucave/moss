import SwiftUI

/// The strip at the page's other side in a wide window, as on the desktop: what belongs to the open bot (its screen, another computer's
/// screen, its memory, its settings). As thin as the bots' strip to begin with; an entry that shows something widens it.
struct BotSideStrip: View {
    enum Entry: String, CaseIterable, Identifiable {
        case screen = "Screen", environment = "Another computer", memory = "Memory"
        var id: String { rawValue }
        var icon: MossIcon { switch self { case .screen: .monitor; case .environment: .devices; case .memory: .memory } }
    }
    static let page: CGFloat = 304
    static func width(_ entry: Entry?) -> CGFloat { HostRail.width + (entry == nil ? 0 : page) }

    let bot: Bot
    @Binding var entry: Entry?
    let onSettings: () -> Void
    @Environment(\.openEnvironmentScreen) private var openScreen
    @Environment(\.windowControls) private var windowControls

    var body: some View {
        HStack(spacing: 0) {
            if let entry {
                VStack(alignment: .leading, spacing: 14) {
                    Text(entry.rawValue).font(.headline).frame(height: 44).accessibilityAddTraits(.isHeader)
                    words(entry)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 20).padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
                .frame(width: Self.page, alignment: .leading)
                .transition(.opacity)
            }
            VStack(spacing: 12) {
                ForEach(Entry.allCases) { item in
                    Button { entry = entry == item ? nil : item } label: {
                        MossGlyph(item.icon, size: 22).foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .background(entry == item ? Color(uiColor: .secondarySystemFill) : .clear, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .railButton(item.rawValue, id: "side-" + item.rawValue, selected: entry == item)
                }
                Spacer(minLength: 0)
                Button(action: onSettings) { MossGlyph(.controls, size: 22).foregroundStyle(.primary) }
                    .buttonStyle(.plain)
                    .railButton("Bot settings", id: "side-settings")
            }
            .padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
            .frame(width: HostRail.width)
        }
        .frame(maxHeight: .infinity)
    }

    @ViewBuilder private func words(_ entry: Entry) -> some View {
        switch entry {
        case .screen:
            VStack(spacing: 4) {
                Text("Nothing on \(bot.name)’s screen").font(.subheadline.weight(.semibold))
                Text("When \(bot.name) uses a tool that shows its work, like the browser, you can watch it here.").font(.footnote).foregroundStyle(Theme.subtle)
            }
            .multilineTextAlignment(.center).padding(16)
            .frame(maxWidth: .infinity, minHeight: 168)
            .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        case .environment:
            Button("Watch a computer’s screen") { openScreen?(nil) }.buttonStyle(.bordered).tint(.primary)
        case .memory:
            Text("\(bot.name) hasn’t written any memory yet.").font(.footnote).foregroundStyle(Theme.subtle)
        }
    }
}

/// The button at the very corner that opens it; on a phone's page there is none.
struct SideStripButton: View {
    @Environment(\.drawerDocked) private var docked
    @Environment(\.botControls) private var controls
    var body: some View {
        if docked, let side = controls?.side {
            Button(action: side) { MossGlyph(.panel, size: 22) }.accessibilityLabel("Sidebar").accessibilityIdentifier("side-open")
        }
    }
}
