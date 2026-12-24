import SwiftUI

/// On a bot's page, under its switch "starts things by itself": its last looks for something to do and what came of them. Ten, and all of the last 30 days
/// when asked for. An environment that doesn't offer them shows nothing here.
struct OwnWorkLooks: View {
    let bot: Bot
    let model: SettingsModel
    @State private var listing: OwnWorkListing?
    @State private var all = false

    private func moment(_ ms: Int64) -> String { Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .abbreviated, time: .shortened) }

    var body: some View {
        Section {
            if let looks = listing?.looks {
                if looks.isEmpty { Text("\(Sealed.visible(bot.name)) hasn't looked for anything yet.").foregroundStyle(Theme.subtle) }
                ForEach(all ? looks : Array(looks.prefix(10))) { look in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(look.line).foregroundStyle(look.found == nil ? AnyShapeStyle(Theme.subtle) : AnyShapeStyle(.primary))
                        if let under = look.under { Text(under).font(.footnote).foregroundStyle(Theme.subtle) }
                        Text(moment(look.at)).font(.footnote).foregroundStyle(Theme.subtle)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("look-row-" + look.outcome)
                }
                if !all, looks.count > 10 { Button("Show all \(looks.count)") { all = true }.accessibilityIdentifier("looks-all") }
            }
        } header: { if listing != nil { Text("Last looks") } }
        .task(id: bot.id) {
            // A look runs for minutes: while the page is open its list follows.
            while !Task.isCancelled {
                if let now = await model.looks(of: bot) { listing = now }
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }
}
