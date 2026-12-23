import SwiftUI

/// The strip at the page's other side in a wide window, as on the desktop: what belongs to the open bot (its screen, another computer's
/// screen, its memory, its settings). Wide enough for each entry's
/// name beside its icon to begin with; an entry that shows something widens it and leaves the icons.
struct BotSideStrip: View {
    enum Entry: String, CaseIterable, Identifiable {
        case screen = "Screen", environment = "Another computer", memory = "Memory"
        var id: String { rawValue }
        var icon: MossIcon { switch self { case .screen: .monitor; case .environment: .devices; case .memory: .memory } }
    }
    static let page: CGFloat = 304
    /// The rail with the names.
    static let named: CGFloat = 236
    static func width(_ entry: Entry?) -> CGFloat { entry == nil ? named : HostRail.width + page }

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
            VStack(alignment: .leading, spacing: entry == nil ? 4 : 12) {
                ForEach(Entry.allCases) { item in
                    Button { entry = entry == item ? nil : item } label: {
                        label(item.icon, item.rawValue)
                            .background(entry == item ? Color(uiColor: .secondarySystemFill) : .clear, in: Capsule())
                    }
                    .sideRow(item.rawValue, id: "side-" + item.rawValue, selected: entry == item)
                }
                Spacer(minLength: 0)
                Button(action: onSettings) { label(.controls, "Settings") }
                    .sideRow("Bot settings", id: "side-settings", selected: false)
            }
            .padding(.top, BotTopBar.buttonTop - BotTopBar.raised(windowControls))
            .padding(.horizontal, (HostRail.width - 44) / 2)
            .frame(width: entry == nil ? Self.named : HostRail.width)
        }
        .frame(maxHeight: .infinity)
    }

    /// The icon keeps its place in the row while the name beside it comes and goes.
    private func label(_ icon: MossIcon, _ name: String) -> some View {
        HStack(spacing: 12) {
            MossGlyph(icon, size: 22)
            if entry == nil {
                Text(name).lineLimit(1).minimumScaleFactor(0.7).transition(.opacity)
                Spacer(minLength: 0)
            }
        }
        .foregroundStyle(.primary)
        .padding(.horizontal, 11).frame(height: 44)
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

private extension View {
    func sideRow(_ name: String, id: String, selected: Bool) -> some View {
        buttonStyle(.plain).contentShape(.capsule)
            .contentShape(.hoverEffect, .capsule).hoverEffect(.highlight)
            .accessibilityLabel(name).accessibilityIdentifier(id)
            .accessibilityAddTraits(selected ? [.isSelected] : [])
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
