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
    @Environment(\.dynamicTypeSize) private var letters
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
            .toolbar { ToolbarItem(placement: .confirmationAction) { BarButton(words: phoneText("Done"), sign: .check, large: letters.isAccessibilitySize) { dismiss() } } }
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
    /// It went unanswered: that is no "nothing found".
    @State private var failed = false
    @State private var attempt = 0
    private struct Ask: Equatable { let words: String, attempt: Int }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if failed {
                Text("In conversations").font(.headline)
                Text("Couldn’t load from this environment").font(.subheadline).foregroundStyle(Theme.subtle)
                Button("Try again") { attempt += 1 }.buttonStyle(.plain).frame(minHeight: 44).accessibilityIdentifier("search-conversations-again")
            }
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
        .task(id: Ask(words: query, attempt: attempt)) {
            failed = false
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
            } catch { if !Task.isCancelled { found = nil; failed = true } }
        }
    }
}

extension Array where Element: Identifiable {
    /// The list with those of `more` it doesn't hold yet.
    func adding(_ more: [Element]) -> [Element] {
        var seen = Set(map(\.id))
        return self + more.filter { seen.insert($0.id).inserted }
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
                // This page runs again when one comes back to it: what is listed already is not listed twice.
                items = (next == nil ? [] : items).adding(page.sessions); cursor = page.cursor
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

struct UsageList: View {
    let client: EngineClient
    let sessions: SessionsListModel
    @State private var computer: String?
    @State private var days = 7
    @State private var measure = UsageMeasure.cost
    @State private var group = UsageSplit.source
    @State private var perDay: UsageTotals?
    @State private var amounts: UsageTotals?
    /// The same use by model: what the sum is told from.
    @State private var models: UsageTotals?
    /// The bots' and the sessions' names by their ids, and what each bot did by itself.
    @State private var names: [String: String] = [:]
    @State private var own: [String: UsageTotals.Total] = [:]
    @State private var services: [String: [UsageTotals.Total]] = [:]
    @State private var plans: PlanUsage?
    /// The environments whose plans the person has opened here: reading them again for another period is no new opening.
    @State private var seen: Set<String> = []
    @Environment(\.nowMs) private var now
    @State private var rows: [CodeUsageRows.Row] = []
    @State private var cursor: String?
    @State private var next: String?
    @State private var opened = Int64(Date().timeIntervalSince1970 * 1000)
    private var until: Int64 { now ?? opened }
    @State private var loading = true
    @State private var failed = false
    private var since: Int64 { UsagePeriod.from(days, until: until) }

    var body: some View {
        List {
            Section {
                Picker("Environment", selection: $computer) {
                    Text("Linked environment").tag(String?.none)
                    ForEach(Set(sessions.rows.map(\.computer)).sorted(), id: \.self) { Text($0).tag(Optional($0)) }
                }
                Picker("Period", selection: $days) {
                    ForEach(UsagePeriod.all, id: \.self) { Text(UsagePeriod.title($0)).tag($0) }
                }
                Picker("Show", selection: $measure) {
                    ForEach(UsageMeasure.allCases, id: \.self) { Text($0.title).tag($0) }
                }
                Picker("Group by", selection: $group) {
                    ForEach(UsageSplit.allCases, id: \.self) { Text($0.title).tag($0) }
                }
            }
            if let plans {
                let lines = plans.rows(now: until)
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
            if let perDay, !perDay.groups.isEmpty {
                let drawn = perDay.drawn(measure)
                Section(drawn.perDay(perDay.sum.total.basis)) { UsageChart(days: perDay.days(from: since, to: until, by: drawn)) }
            }
            if let amounts {
                Section("Totals") {
                    if amounts.groups.isEmpty { Text("No usage in this period") }
                    else {
                        let all = amounts.headline(measure, models: models)
                        line(all.large, all.beside, note: all.note)
                            .accessibilityIdentifier("usage-sum")
                    }
                    ForEach(amounts.lines(by: group, drawn: amounts.drawn(measure, models: models), names: names, own: own, services: services)) { value in
                        line(value.title, value.words, note: value.speed, quiet: value.own || value.service, share: value.service ? nil : value.share).padding(.leading, value.own || value.service ? 16 : 0)
                            .accessibilityIdentifier(value.service ? "usage-service" : value.own ? "usage-own" : "usage-line")
                    }
                }
            }
            Section("Activity") {
                ForEach(rows) { row in
                    VStack(alignment: .leading) {
                        Text(Date(timeIntervalSince1970: Double(row.at) / 1000), format: .dateTime.month().day().hour().minute()).font(.caption)
                        line(row.model ?? PlanWords.source(row.source), UsageTotals.Total(key: "", inputTokens: row.inputTokens, outputTokens: row.outputTokens, costUsd: row.costUsd, reportedUsd: row.reportedUsd, inPlan: row.inPlan).words)
                    }
                }
                if loading { ProgressView() }
                else if failed { Text("Couldn’t load usage.") }
                else if let cursor { Button("Show more") { next = cursor } }
            }
        }
        .task(id: [computer ?? "", String(days), group.rawValue]) {
            next = nil; cursor = nil; rows = []; amounts = nil; models = nil; plans = nil; names = [:]; own = [:]; services = [:]
            loading = true; failed = false
            let opening = seen.insert(computer ?? "").inserted
            async let p = try? client.planUsage(on: computer, opened: opening)
            async let t = try? client.usageTotals(on: computer, from: since, to: until, group: group.rawValue, bot: nil)
            async let m = group == .model ? nil : (try? await client.usageTotals(on: computer, from: since, to: until, group: UsageSplit.model.rawValue, bot: nil))
            async let page = try? client.usageRows(on: computer, from: since, to: until, cursor: nil)
            let (current, total, byModel, first) = await (p, t, m, page)
            guard !Task.isCancelled else { return }
            plans = current; amounts = total; models = group == .model ? total : byModel; rows = first?.rows ?? []; cursor = first?.next
            failed = total == nil || first == nil; loading = false
            if group == .session { names = Dictionary(sessions.rows.map { ($0.id, $0.title ?? $0.untitled) }, uniquingKeysWith: { a, _ in a }) }
            if let total, group == .bot || group == .session { await details(total, split: group) }
        }
        .task(id: [computer ?? "", String(days)]) {
            perDay = nil
            let found = try? await client.usageTotals(on: computer, from: since, to: until, group: UsageSplit.day.rawValue, bot: nil)
            if !Task.isCancelled { perDay = found }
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
    /// Fetch only the groups visible by cost or by tokens.
    private func details(_ total: UsageTotals, split: UsageSplit) async {
        let ids = Set(UsageMeasure.allCases.flatMap { total.lines(by: split, drawn: $0).map(\.id) }).subtracting(["-", "\u{0}rest"])
        let from = since, to = until, on = computer, client = self.client
        if split == .bot {
            let known = (try? await client.bots()) ?? []
            guard !Task.isCancelled else { return }
            names = Dictionary(known.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        }
        let parts = await withTaskGroup(of: (String, [UsageTotals.Total]).self) { tasks in
            for id in ids {
                tasks.addTask {
                    let result: UsageTotals?
                    if split == .bot { result = try? await client.usageTotals(on: on, from: from, to: to, group: "kind", bot: id) }
                    else { result = try? await client.usageForSession(on: on, from: from, to: to, session: id) }
                    return (id, result?.groups ?? [])
                }
            }
            var found: [String: [UsageTotals.Total]] = [:]
            for await (id, part) in tasks { found[id] = part }
            return found
        }
        if !Task.isCancelled {
            services = parts
            own = parts.compactMapValues { $0.first { $0.key == "own" } }
        }
    }

    private func line(_ title: String, _ words: String, note: String? = nil, quiet: Bool = false, share: Int? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: Sealed.visible(title)).foregroundStyle(quiet ? Theme.subtle : Color.primary).fadesWhenLong()
                Text(verbatim: words).font(.footnote.monospacedDigit()).foregroundStyle(Theme.subtle)
                if let note { Text(verbatim: note).font(.footnote).foregroundStyle(Theme.subtle) }
            }
            if let share {
                Spacer(minLength: 0)
                Text(verbatim: "\(share)%").font(.footnote.monospacedDigit()).foregroundStyle(Theme.subtle).fixedSize()
                    .accessibilityLabel(phoneText("{0}% of all", share))
            }
        }
        .accessibilityElement(children: .combine)
    }
}
