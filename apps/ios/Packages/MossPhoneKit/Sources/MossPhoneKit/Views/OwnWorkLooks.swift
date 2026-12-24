import SwiftUI

/// On a bot's page, under its switch "starts things by itself": what it did by itself over the last 30 days, and when it looks next. The looks that found
/// nothing are one quiet line between, opened by a press. An environment that doesn't offer them shows nothing here.
struct OwnWorkLooks: View {
    let bot: Bot
    let model: SettingsModel
    @Environment(\.nowMs) private var nowOverride
    @State private var listing: OwnWorkListing?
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
                if lines.isEmpty { Text("\(Sealed.visible(bot.name)) hasn't done anything by itself yet.").foregroundStyle(Theme.subtle) }
                ForEach(all ? lines : Array(lines.prefix(10))) { line in
                    switch line {
                    case .look(let look): row(look)
                    case .quiet(let looks, let words):
                        Button { if open.remove(line.id) == nil { open.insert(line.id) } } label: {
                            Text(words).font(.footnote).foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("looks-quiet")
                        if open.contains(line.id) { ForEach(looks) { row($0) } }
                    }
                }
                if !all, lines.count > 10 { Button("Show all") { all = true }.accessibilityIdentifier("looks-all") }
            }
        } header: { if listing != nil { Text("What it did") } }
        .task(id: bot.id) {
            #if DEBUG
            // For pictures: the quiet looks opened.
            if UserDefaults.standard.string(forKey: "botLooks") == "open", let first = await model.looks(of: bot) { listing = first; open = Set(first.lines.map(\.id)) }
            #endif
            // A look runs for minutes: while the page is open its list follows.
            while !Task.isCancelled {
                if let read = await model.looks(of: bot) { listing = read }
                try? await Task.sleep(for: .seconds(10))
            }
        }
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
