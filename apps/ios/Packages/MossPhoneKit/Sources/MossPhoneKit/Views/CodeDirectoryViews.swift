import SwiftUI

enum DirectoryPlace: String, Identifiable {
    case projects = "Projects", instructions = "Instructions and memory"
    case routines = "Routines"
    case plugins = "Plugins"
    case configuration = "Settings as JSON"
    case archive = "Earlier conversations", outside = "From other agents", usage = "Usage"
    var id: String { rawValue }
}

struct DirectorySheet: View {
    let place: DirectoryPlace
    let client: EngineClient
    let sessions: SessionsListModel
    let pick: (SessionRow) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Group {
                switch place {
                case .projects: CodeProjects(client: client, sessions: sessions) { row in dismiss(); pick(row) }
                case .routines: CodeRoutines(client: client, sessions: sessions) { row in dismiss(); pick(row) }
                case .instructions: CodingInstructions(client: client)
                case .plugins: PluginCatalogueScreen(client: client)
                case .configuration: CodeConfigurationView(client: client)
                case .archive: EarlierSessions(client: client)
                case .outside: OutsideList(client: client, sessions: sessions) { row in dismiss(); pick(row) }
                case .usage: UsageList(client: client, sessions: sessions)
                }
            }
            .navigationTitle(phoneText(place.rawValue)).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }.tint(.primary)
    }
}

struct MessageMatches: View {
    let client: EngineClient
    let query: String
    let sessions: SessionsListModel
    let pick: (SessionRow) -> Void
    @State private var found: SessionMatches?
    @State private var searched = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if searched == query, let found {
                if !found.hits.isEmpty { Text("In conversations").font(.headline) }
                ForEach(found.hits, id: \.session) { hit in
                    if let row = sessions.rows.first(where: { $0.id == hit.session && $0.archived != true }) {
                        Button {
                            if let seq = hit.seq { sessions.match = (row.id, seq) }
                            pick(row)
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(row.title ?? row.untitled).font(.body.weight(.medium)).fadesWhenLong()
                                Text(Sealed.visible(hit.text)).font(.subheadline).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 3)
                            }.frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).contentShape(.rect)
                        }.buttonStyle(.plain)
                    }
                }
                ForEach(found.old, id: \.id) { old in
                    NavigationLink {
                        EarlierMessages(client: client, id: old.id).navigationTitle(Sealed.visible(old.title ?? phoneText("Earlier conversation")))
                    } label: { Label(Sealed.visible(old.title ?? phoneText("Earlier conversation")), moss: .archive).frame(minHeight: 44) }
                }
                if found.reading { ProgressView("Searching conversations") }
                if found.cut { Text("Some earlier conversations weren’t searched.").font(.footnote) }
                if let away = found.away, !away.isEmpty { Text("Offline · \(Sealed.visible(away.joined(separator: ", ")))").font(.footnote) }
            }
        }
        .padding(.horizontal, 24)
        .task(id: query) {
            let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty, words.utf16.count <= 200 else { return }
            do {
                try await Task.sleep(for: .milliseconds(300))
                while !Task.isCancelled {
                    let got = try await client.findSessions(words)
                    try Task.checkCancellation()
                    found = got; searched = query
                    if !got.reading { return }
                    try await Task.sleep(for: .seconds(2))
                }
            } catch { if !Task.isCancelled { found = nil } }
        }
    }
}

private struct EarlierSessions: View {
    let client: EngineClient
    @State private var query = ""
    @State private var items: [SessionArchive.Row] = []
    @State private var cursor: String?
    @State private var loading = false
    @State private var failed = false
    @State private var next: String?
    var body: some View {
        List {
            ForEach(items) { row in
                NavigationLink {
                    EarlierMessages(client: client, id: row.id).navigationTitle(Sealed.visible(row.title ?? phoneText("Earlier conversation")))
                } label: {
                    VStack(alignment: .leading) {
                        Text(Sealed.visible(row.title ?? phoneText("Untitled"))).fadesWhenLong()
                        Text(phoneText("{0} messages", row.messages)).font(.caption).foregroundStyle(Theme.subtle)
                    }
                }
            }
            if loading { ProgressView() }
            else if failed { Text("Couldn’t load the archive.") }
            else if let cursor { Button("Show more") { next = cursor } }
            else if items.isEmpty { Text("No earlier conversations") }
        }
        .searchable(text: $query, prompt: phoneText("Search the archive"))
        .onChange(of: query) { _, _ in next = nil; items = [] }
        .task(id: [query, next ?? ""]) {
            failed = false; loading = true
            do {
                if !query.isEmpty { try await Task.sleep(for: .milliseconds(300)) }
                let page = try await client.earlierSessions(query, cursor: next)
                try Task.checkCancellation()
                if next == nil { items = [] }
                items += page.sessions; cursor = page.cursor
            } catch { if !Task.isCancelled { failed = true } }
            if !Task.isCancelled { loading = false }
        }
    }
}

private struct EarlierMessages: View {
    let client: EngineClient
    let id: String
    @State private var messages: [ArchivedMessages.Row] = []
    @State private var cursor: String?
    @State private var next: String?
    @State private var failed = false
    @State private var loading = true
    var body: some View {
        List {
            ForEach(messages, id: \.seq) { m in
                VStack(alignment: .leading, spacing: 6) {
                    Text(m.type == "user_message" ? phoneText("You") : m.type == "assistant_message" ? phoneText("Agent") : phoneText("Message omitted"))
                        .font(.subheadline.weight(.medium)).foregroundStyle(Theme.subtle)
                    if let words = m.text { Text(verbatim: Sealed.visible(words)).textSelection(.enabled) }
                }
            }
            if loading { ProgressView() }
            else if failed { Text("Couldn’t load the conversation.") }
            else if let cursor { Button("Show more") { next = cursor } }
            else if messages.isEmpty { Text("No messages") }
        }
        .task(id: next) {
            loading = true
            do {
                let page = try await client.earlierMessages(id, cursor: next)
                try Task.checkCancellation()
                messages += page.events; cursor = page.cursor
            } catch { failed = !Task.isCancelled }
            loading = false
        }
    }
}

private struct OutsideList: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let pick: (SessionRow) -> Void
    @State private var result: OutsideSessions?
    @State private var selected: OutsideSessions.Row?
    @State private var busy = true
    @State private var failed = false
    @State private var query = ""
    var body: some View {
        List {
            if busy { ProgressView() }
            if let result {
                if result.sessions.isEmpty { Text("No saved sessions") }
                ForEach(result.sessions.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) || $0.folder.localizedCaseInsensitiveContains(query) }) { row in
                    Button { selected = row } label: {
                        VStack(alignment: .leading) {
                            Text(verbatim: Sealed.visible(row.title)).fadesWhenLong()
                            Text(verbatim: Sealed.visible([row.backend, row.folder].compactMap { $0 }.joined(separator: " · ")))
                                .font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong()
                        }.frame(minHeight: 44)
                    }
                }
                if let missing = result.failed, !missing.isEmpty { Text("Unavailable · \(Sealed.visible(missing.joined(separator: ", ")))") }
            }
            if failed { Text("Couldn’t open the saved session. Check its environment.") }
        }
        .disabled(busy)
        .searchable(text: $query, prompt: phoneText("Find a saved session"))
        .task {
            do { result = try await client.outsideSessions() } catch { failed = !Task.isCancelled }
            busy = false
        }
        .confirmationDialog("Open this conversation in MOSS Code?", isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }), titleVisibility: .visible, presenting: selected) { row in
            Button("Open session") {
                busy = true; failed = false
                Task {
                    defer { busy = false }
                    do {
                        let id = try await client.openOutside(row.token)
                        await sessions.load()
                        guard let session = sessions.rows.first(where: { $0.id == id }) else { throw SessionPanelUnavailable() }
                        pick(session)
                    } catch { failed = true }
                }
            }
        } message: { row in Text(Sealed.visible(row.title + "\n" + row.folder)) }
    }
}

private struct UsageList: View {
    let client: EngineClient
    let sessions: SessionsListModel
    @State private var computer: String?
    @State private var days = 7
    @State private var group = "model"
    @State private var amounts: UsageTotals?
    @State private var plans: PlanUsage?
    @Environment(\.nowMs) private var now
    @State private var rows: [CodeUsageRows.Row] = []
    @State private var cursor: String?
    @State private var next: String?
    @State private var until = Int64(Date().timeIntervalSince1970 * 1000)
    @State private var loading = true
    @State private var failed = false
    private var since: Int64 { until - Int64(days) * 86_400_000 }

    var body: some View {
        List {
            Section {
                Picker("Environment", selection: $computer) {
                    Text("Linked environment").tag(String?.none)
                    ForEach(Set(sessions.rows.map(\.computer)).sorted(), id: \.self) { Text($0).tag(Optional($0)) }
                }
                Picker("Period", selection: $days) {
                    ForEach([1, 7, 30], id: \.self) { Text($0 == 1 ? phoneText("24 hours") : phoneText("{0} days", $0)).tag($0) }
                }
                Picker("Group by", selection: $group) {
                    ForEach(["model", "day", "source", "computer", "session"], id: \.self) { key in
                        Text(key == "computer" ? phoneText("Environment") : phoneText(key.capitalized)).tag(key)
                    }
                }
            }
            if let plans {
                let lines = plans.rows(now: now ?? until)
                if !lines.isEmpty || plans.unread?.isEmpty == false {
                    Section("Plans") {
                        if lines.isEmpty { Text("No plans read yet").foregroundStyle(Theme.subtle) }
                        ForEach(lines) { line in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(verbatim: line.title).foregroundStyle(line.quiet ? Theme.subtle : Color.primary)
                                if let part = line.part { ProgressView(value: part).tint(line.quiet ? Theme.subtle : Color.primary) }
                                ForEach([line.status, line.detail, line.note ?? ""].filter { !$0.isEmpty }, id: \.self) {
                                    Text(verbatim: $0).font(.footnote).foregroundStyle(Theme.subtle)
                                }
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("usage-plan-\(line.id)")
                        }
                    }
                }
            }
            if let amounts {
                Section("Totals") {
                    if amounts.groups.isEmpty { Text("No usage in this period") }
                    ForEach(amounts.groups.indices, id: \.self) { i in
                        let value = amounts.groups[i]
                        amount(value.key, value.inputTokens, value.outputTokens, value.costUsd)
                    }
                }
            }
            Section("Activity") {
                ForEach(rows) { row in
                    VStack(alignment: .leading) {
                        Text(Date(timeIntervalSince1970: Double(row.at) / 1000), format: .dateTime.month().day().hour().minute()).font(.caption)
                        amount(row.model ?? row.source, row.inputTokens, row.outputTokens, row.costUsd)
                    }
                }
                if loading { ProgressView() }
                else if failed { Text("Couldn’t load usage.") }
                else if let cursor { Button("Show more") { next = cursor } }
            }
        }
        .task(id: [computer ?? "", String(days), group]) {
            next = nil; cursor = nil; rows = []; amounts = nil; plans = nil
            loading = true; failed = false
            async let p = try? client.planUsage(on: computer)
            async let t = try? client.usageTotals(on: computer, from: since, to: until, group: group)
            async let page = try? client.usageRows(on: computer, from: since, to: until, cursor: nil)
            let (current, total, first) = await (p, t, page)
            guard !Task.isCancelled else { return }
            plans = current; amounts = total; rows = first?.rows ?? []; cursor = first?.next
            failed = total == nil || first == nil; loading = false
        }
        .task(id: next) {
            guard let next else { return }
            loading = true
            do {
                let page = try await client.usageRows(on: computer, from: since, to: until, cursor: next)
                try Task.checkCancellation()
                rows += page.rows; cursor = page.next
            } catch { failed = !Task.isCancelled }
            if !Task.isCancelled { loading = false }
        }
    }
    private func amount(_ name: String, _ input: Int64, _ output: Int64, _ cost: Double?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: Sealed.visible(name)).fadesWhenLong()
            Text(phoneText("{0} in · {1} out", input, output)).font(.footnote.monospacedDigit()).foregroundStyle(Theme.subtle)
            if let cost { Text(cost, format: .currency(code: "USD")).font(.footnote) }
        }
    }
}
