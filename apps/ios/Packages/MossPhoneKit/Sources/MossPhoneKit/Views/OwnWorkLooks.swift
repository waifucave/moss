import SwiftUI

/// On a bot's page, under its switch "starts things by itself": what it did by itself over the last 30 days, and when it looks next. The looks that found
/// nothing are one quiet line between, opened by a press. An environment that doesn't offer them shows nothing here.
/// The form it stands in reads the list (`follow`): a section with nothing in it yet is never drawn, so it can't load itself.
struct OwnWorkLooks: View {
    let bot: Bot
    let model: SettingsModel
    let listing: OwnWorkListing?
    @Environment(\.nowMs) private var nowOverride
    @State private var open: Set<Int64> = []
    @State private var all = false

    private var now: Int64 { nowOverride ?? Int64(Date().timeIntervalSince1970 * 1000) }
    private var on: Bool { model.botTabs(bot.id).flatMap(\.entries).first { $0.id == "bot:\(bot.id).ownWork" }?.value != .bool(false) }

    var body: some View {
        Section {
            if let listing {
                let lines = listing.lines
                if let next = listing.next, on {
                    Text(OwnWorkListing.nextWords(next, now: now)).font(.footnote).foregroundStyle(Theme.subtle).accessibilityIdentifier("look-next")
                }
                if lines.isEmpty { Text(phoneText("{0} hasn't done anything by itself yet.", Sealed.visible(bot.name))).foregroundStyle(Theme.subtle) }
                ForEach(all ? lines : Array(lines.prefix(10))) { line in
                    switch line {
                    case .look(let look): row(look)
                    case .quiet(let looks, let words):
                        Button { if open.remove(line.id) == nil { open.insert(line.id) } } label: {
                            HStack(spacing: 8) {
                                Text(words).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
                                MossGlyph(.chevronDown, size: 16).rotationEffect(.degrees(isOpen(line.id) ? 180 : 0))
                            }
                            .foregroundStyle(Theme.subtle).contentShape(.rect)
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("looks-quiet")
                        if isOpen(line.id) { ForEach(looks) { row($0) } }
                    }
                }
                if !all, lines.count > 10 { Button("Show all") { all = true }.accessibilityIdentifier("looks-all") }
            }
        } header: { if listing != nil { Text("What it did") } }
    }

    /// Reads the list for as long as the page is open: a look runs for minutes, and the list follows it.
    static func follow(_ bot: Bot, _ model: SettingsModel, _ told: (OwnWorkListing) -> Void) async {
        while !Task.isCancelled {
            if let read = await model.looks(of: bot) { told(read) }
            try? await Task.sleep(for: .seconds(10))
        }
    }

    private func isOpen(_ id: Int64) -> Bool {
        #if DEBUG
        // For pictures: the quiet looks opened.
        if UserDefaults.standard.string(forKey: "botLooks") == "open" { return true }
        #endif
        return open.contains(id)
    }

    private func row(_ look: OwnWorkLook) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(look.day(now: now)).font(.footnote).foregroundStyle(Theme.subtle)
            Text(look.line).foregroundStyle(look.found == nil ? AnyShapeStyle(Theme.subtle) : AnyShapeStyle(.primary))
            if let under = look.under { Text(under).font(.footnote).foregroundStyle(Theme.subtle) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("look-row-" + look.outcome)
    }
}
