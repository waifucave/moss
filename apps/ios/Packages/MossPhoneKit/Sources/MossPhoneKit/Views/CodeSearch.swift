import SwiftUI

extension EnvironmentValues {
    @Entry var codeSetting: SettingsPage? = nil
}

/// The action list is local. Searching commands never sends any of the command text to an environment.
enum CodeAction: String, CaseIterable, Identifiable {
    case newSession = "New session", newProject = "New project", library = "Library", projects = "Projects"
    case routines = "Routines", memory = "Instructions and memory", archive = "Earlier conversations"
    case outside = "From other agents", plugins = "Plugins", usage = "Usage"
    case settings = "Settings", addEnvironment = "Add environment", cards = "Questions and approvals"

    var id: String { rawValue }
    static func commandsOnly(_ query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return q.hasPrefix(">") || q.hasPrefix("/")
    }
    static func matching(_ query: String, available: Set<String>) -> [Self] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return [] }
        let words = (commandsOnly(q) ? String(q.dropFirst()) : q).split(whereSeparator: \.isWhitespace)
        return allCases.filter { action in
            guard words.allSatisfy({ action.rawValue.localizedStandardContains(String($0)) }) else { return false }
            switch action {
            case .plugins: return available.contains("plugins")
            case .archive: return available.contains("archive")
            case .outside: return available.contains("outside")
            case .projects, .routines, .memory, .usage: return !available.isEmpty
            default: return true
            }
        }
    }
}

struct CodeSearch: View {
    let client: EngineClient
    let sessions: SessionsListModel
    let settings: SettingsModel
    let query: String
    let computer: String?
    let available: Set<String>
    let pick: (SessionRow) -> Void
    let openSetting: (SettingsPage) -> Void
    let run: (CodeAction) -> Void
    @State private var foundProjects: [ProjectInfo] = []
    @State private var routines: [CodeSchedule] = []
    @State private var files: LibraryPage?
    @State private var searched: Lookup?
    @State private var open: URL?
    @State private var failed = false
    @State private var kept: KeptFiles?
    @State private var expanded = Set<String>()

    private struct Lookup: Equatable {
        let text: String
        let computer: String?
    }
    private var lookup: Lookup { Lookup(text: query.trimmingCharacters(in: .whitespacesAndNewlines), computer: computer) }
    private var commands: Bool { CodeAction.commandsOnly(query) }
    private var projects: [ProjectInfo] {
        foundProjects.filter { row in
            (computer == nil || row.computer == computer) &&
            (row.name.localizedStandardContains(lookup.text) || row.root.localizedStandardContains(lookup.text))
        }
    }
    private var schedules: [CodeSchedule] {
        routines.filter { row in
            (computer == nil || row.computer == computer) &&
            (row.name.localizedStandardContains(lookup.text) || row.computer.localizedStandardContains(lookup.text))
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            group("Actions", CodeAction.matching(query, available: available)) { action in
                Button { run(action) } label: { line(action.rawValue, .arrowRight) }
            }
            if !commands, !lookup.text.isEmpty {
                group("Projects", projects) { row in
                    NavigationLink { ProjectHome(client: client, sessions: sessions, id: row.id, pick: pick) }
                    label: { line(row.name, .folder, row.computer) }
                    .accessibilityIdentifier("search-project-" + row.id)
                }
                group("Routines", schedules, id: \.key) { row in
                    NavigationLink { ScheduleDetail(client: client, sessions: sessions, initial: row, pick: pick) }
                    label: { line(row.name, .clock, row.offline == true ? "Offline" : row.computer) }
                    .disabled(row.offline == true)
                }
                if let kept, let files, searched == lookup {
                    group("Files", files.items) { item in
                        let key = LibraryModel.key(item)
                        let getting = kept.coming[key] != nil
                        Button {
                            if getting { kept.stop(key); return }
                            Task {
                                open = await kept.fetch(key, kept: !item.kept.isEmpty, name: item.name, at: .library(id: item.id))
                                failed = open == nil && kept.refused[key] != nil
                            }
                        } label: { line(item.name, LibraryModel.icon(item.kind), getting ? "Stop getting" : item.on) }
                        .disabled(item.off && !kept.here.contains(key) && !getting)
                    }
                    if files.next != nil || files.asking {
                        NavigationLink {
                            LibraryScreen(client: client, sessions: sessions.rows, search: lookup.text, computer: computer, select: pick)
                        } label: { line("All matching files", .library) }
                    }
                }
                group("Settings", settings.search(lookup.text)) { hit in
                    Button { openSetting(hit.page) } label: { line(hit.title, .gear, hit.tabTitle) }
                }
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 24)
        .modifier(MadeFilePreview(file: $open))
        .background { if let kept { Color.clear.modifier(AsksBeforeLarge(kept: kept)) } }
        .alert("Couldn’t open this file", isPresented: $failed) { Button("OK") {} }
        .onChange(of: lookup) { _, _ in expanded.removeAll() }
        .task(id: !commands && !available.isEmpty) {
            guard !commands, !available.isEmpty else { return }
            async let tables = try? client.codeProjects()
            async let times = try? client.codeSchedules()
            let data = await (tables, times)
            guard !Task.isCancelled else { return }
            foundProjects = data.0?.projects ?? []
            routines = data.1?.routines ?? []
        }
        .task(id: lookup) {
            let asked = lookup
            guard !commands, !asked.text.isEmpty, asked.text.utf16.count <= 200 else { return }
            if kept == nil { kept = KeptFiles(client: client) }
            do {
                try await Task.sleep(for: .milliseconds(300))
                let page = try await client.library(asked.text, cursor: nil, scope: .init(computer: asked.computer))
                try Task.checkCancellation()
                files = page; searched = asked
            } catch { if !Task.isCancelled { files = nil } }
        }
    }

    @ViewBuilder private func group<Row: Identifiable, V: View>(_ title: String, _ rows: [Row], id: KeyPath<Row, String> = \.id, @ViewBuilder content: @escaping (Row) -> V) -> some View where Row.ID == String {
        if !rows.isEmpty {
            Text(title).font(.headline).padding(.top, 8).accessibilityAddTraits(.isHeader)
            let show = expanded.contains(title)
            ForEach(rows.prefix(show ? rows.count : 4), id: id) { row in content(row) }
            if rows.count > 4 {
                Button(show ? "Show fewer" : "Show all \(rows.count)") {
                    if show { expanded.remove(title) } else { expanded.insert(title) }
                }.font(.subheadline.weight(.medium)).frame(minHeight: 44)
            }
        }
    }
    private func line(_ title: String, _ icon: MossIcon, _ note: String? = nil) -> some View {
        HStack(spacing: 12) {
            MossGlyph(icon, size: 20).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: Sealed.visible(title)).fadesWhenLong(wrapLines: 2)
                if let note { Text(verbatim: Sealed.visible(note)).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong() }
            }
        }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
    }
}

/// A press opens the readings for every plan; the most-used allowance is visible here.
struct PlanRing: View {
    let readings: [PlanUsage.Reading]
    let show: () -> Void
    var body: some View {
        if let plan = readings.filter({ $0.usedPercent.isFinite }).max(by: { $0.usedPercent < $1.usedPercent }) {
            let percent = max(0, min(100, plan.usedPercent))
            Button(action: show) {
                Gauge(value: percent, in: 0...100) {
                    Text("Plan usage")
                } currentValueLabel: { Text("\(Int(percent))%").font(.caption.monospacedDigit()) }
                    .gaugeStyle(.accessoryCircularCapacity)
                    .tint(Color.primary)
            }
            .accessibilityLabel("Plan usage, " + Sealed.visible([plan.source, plan.plan, plan.window].filter { !$0.isEmpty }.joined(separator: ", ")))
            .accessibilityValue("\(Int(percent))% used")
        }
    }
}
