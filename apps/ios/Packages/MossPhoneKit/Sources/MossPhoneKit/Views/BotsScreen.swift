import SwiftUI

extension View {
    /// A list row with no background, no separator and the screen's 20 pt side margins.
    func listRow(top: CGFloat = 0, bottom: CGFloat = 0) -> some View {
        self.listRowInsets(EdgeInsets(top: top, leading: 20, bottom: bottom, trailing: 20))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }
}

struct BotSearch: View {
    let rows: [BotRow]
    let client: any EngineClient
    let pick: (Bot, String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var searching = true
    @State private var hits: [Hit] = []
    @State private var running = false
    @State private var failed = false

    struct Hit: Identifiable {
        let bot: Bot
        let message: ChatMessage
        var id: String { bot.id + "/" + message.id }
    }

    var body: some View {
        NavigationStack {
            List {
                ForEach(rows.filter { query.isEmpty || $0.bot.name.localizedCaseInsensitiveContains(query) }) { row in
                    Button { pick(row.bot, nil) } label: {
                        HStack {
                            BotFaceView(name: row.bot.name, face: row.bot.face, mood: (row.bot.state ?? .idle).faceMood, size: 32)
                            Text(row.bot.name).fadesWhenLong(wrapLines: 1)
                        }.frame(minHeight: 44)
                    }
                }
                ForEach(hits) { hit in
                    Button { pick(hit.bot, hit.message.id) } label: {
                        VStack(alignment: .leading) {
                            Text(hit.bot.name).font(.headline)
                            Text(hit.message.text).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 3)
                        }.frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("match-" + hit.message.id)
                }
                if running { ProgressView("Searching messages") }
                if failed { Text("Some messages couldn’t be searched.") }
            }
            .listStyle(.plain)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .searchable(text: $query, isPresented: $searching, placement: .toolbarPrincipal, prompt: "Search bots and what was said")
            // Escape on an attached keyboard leaves the field first: with nothing typed that is leaving the search.
            .onChange(of: searching) { _, on in if !on, query.isEmpty, AttachedKeyboard.shared.here { dismiss() } }
            .task(id: query) { await search(query.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
    }

    private func search(_ text: String) async {
        hits = []; failed = false; running = !text.isEmpty
        guard !text.isEmpty else { return }
        do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
        // Search the newest page of every bot before going back through history.
        var pages = rows.map { ($0.bot, Optional<Int64>.none) }
        while !pages.isEmpty && !Task.isCancelled {
            var next: [(Bot, Int64?)] = []
            for (bot, before) in pages {
                guard !Task.isCancelled else { return }
                do {
                    let page = try await client.searchPage(bot: bot.id, cursor: before)
                    guard !Task.isCancelled else { return }
                    hits += page.messages.reversed().compactMap { message in
                        guard message.role != .note, message.text.localizedCaseInsensitiveContains(text) else { return nil }
                        return Hit(bot: bot, message: message)
                    }
                    if let at = page.next, at < (before ?? Int64.max) { next.append((bot, at)) }
                } catch { if !Task.isCancelled { failed = true } }
            }
            pages = next
        }
        if !Task.isCancelled { running = false }
    }
}
