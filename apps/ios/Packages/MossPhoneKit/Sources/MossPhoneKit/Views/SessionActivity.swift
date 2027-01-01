import SwiftUI

extension ChatMessage {
    func reportSource(in rows: [SessionRow], current: String) -> SessionRow? {
        guard !takenBack, let source = reportSession ?? agent, source != current else { return nil }
        return rows.first { $0.id == source && !$0.isTask && $0.archived != true }
    }
}

struct ReportSourceLink: View {
    let message: ChatMessage
    @Environment(\.sessionControls) private var controls
    @Environment(SessionsListModel.self) private var sessions
    var body: some View {
        if let controls, let row = message.reportSource(in: sessions.rows, current: controls.row.id) {
            Button { controls.openSession(row) } label: {
                Label(Sealed.visible(row.title ?? row.untitled), moss: .open)
                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            }.buttonStyle(.plain).accessibilityHint("Open the conversation this message came from")
        }
    }
}

/// In-memory history belongs to one linked environment. Store destinations, never drafts or model objects.
struct SessionTrail {
    enum Place: Equatable {
        case home, canvas, environments, library, notices, cards, newSession, newProject, search, archive, shard
        case settings([SettingsPage]), directory(DirectoryPlace), session(String)
        case panel(String, CodePanel), work(String, WorkBoard.Place)
        var sessionID: String? {
            switch self {
            case .session(let id), .panel(let id, _), .work(let id, _): id
            default: nil
            }
        }
        var overlay: Bool {
            switch self {
            case .home, .session, .canvas, .environments: false
            default: true
            }
        }
    }

    private var places: [Place] = []
    private var index = -1
    mutating func open(_ place: Place) {
        guard index < 0 || places[index] != place else { return }
        // Dismissing a sheet or backing out of a Settings page doesn't erase the way forward.
        if index > 0, places[index].overlay, places[index - 1] == place {
            index -= 1
            return
        }
        places = Array(places.prefix(index + 1).suffix(49)) + [place]
        index = places.count - 1
    }
    mutating func go(to spot: Int) { if places.indices.contains(spot) { index = spot } }
    func destination(_ step: Int, among rows: [SessionRow]) -> (index: Int, place: Place)? {
        guard step == 1 || step == -1, index >= 0 else { return nil }
        var spot = index + step
        while places.indices.contains(spot) {
            let item = places[spot]
            let valid = item.sessionID.map { id in rows.contains { $0.id == id && $0.archived != true } } ?? true
            if item != places[index], valid { return (spot, item) }
            spot += step
        }
        return nil
    }
}

@MainActor @Observable
final class CodePageSelection {
    var panel: (String, CodePanel)?
    var work: (String, WorkBoard.Place)?
    var settings: [SettingsPage] = []
    /// How wide the window's page is, its panel column in it (an iPad's).
    var room: CGFloat = 0
    /// The panels that stand beside the chat: the window draws them, beside its tab row too.
    var column: Column?
    struct Column { let board: WorkBoard; let controls: SessionControls }
    /// For pictures and tests (Debug, `-panels`): opened once the session's page is there.
    @ObservationIgnored var opens: [String] = []
    init(opens: [String] = []) { self.opens = opens }
}

extension EnvironmentValues {
    @Entry var codePages: CodePageSelection? = nil
}

public struct SessionPullLine: Codable, Hashable, Sendable {
    let number: Int64
    let repo, state: String
    let checks: String?
    public init(number: Int64, repo: String, state: String, checks: String?) {
        self.number = number; self.repo = repo; self.state = state; self.checks = checks
    }
}

public struct SessionRequest: Codable, Hashable, Sendable {
    let n: Int64
    let what: String
    let path, url, tab: String?
    public init(n: Int64, what: String, path: String?, url: String?, tab: String?) {
        self.n = n; self.what = what; self.path = path; self.url = url; self.tab = tab
    }
    func file(in root: String?) -> FolderMatches.Hit? {
        guard what == "file", let root, let path else { return nil }
        let prefix = root.hasSuffix("/") ? root : root + "/"
        let relative = path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : path
        guard !relative.hasPrefix("/"), !relative.contains("\\"), !relative.contains(":"),
              !["home/", "disk/", "bots/"].contains(where: { relative.hasPrefix($0) && !path.hasPrefix(prefix) }),
              relative.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({ !$0.isEmpty && $0 != ".." && $0 != "." }) else { return nil }
        return .init(path: relative, folder: false, line: nil, text: nil)
    }
}

extension SessionRow {
    var pullSummary: String? {
        guard let pulls, let first = pulls.first else { return nil }
        let more = pulls.count > 1 ? " +\(pulls.count - 1)" : ""
        let checks = pulls.contains { $0.checks == "failed" } ? "failed" : first.checks
        return Sealed.visible(["PR #\(first.number)" + more, first.state.capitalized, checks.map { phoneText("Checks ") + $0 }].compactMap { $0 }.joined(separator: " · "))
    }
}

public struct TurnChanges: Decodable, Sendable {
    struct Edit: Decodable, Sendable {
        let call, path: String
        let hunks: [SessionChanges.Hunk]?
    }
    let edits: [Edit]
    let dropped: Bool
    var notice: String?
}

struct TurnChangesView: View {
    let board: WorkBoard
    let calls: [String]
    @State private var edits: [TurnChanges.Edit] = []
    @State private var warning: String?
    @State private var loading = true
    var body: some View {
        List {
            if let warning { Text(Sealed.visible(warning)).font(.footnote) }
            ForEach(edits.indices, id: \.self) { i in
                let edit = edits[i]
                Section {
                    if let hunks = edit.hunks {
                        ForEach(hunks.indices, id: \.self) { j in
                            let hunk = hunks[j]
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Sealed.visible(hunk.header)).foregroundStyle(Theme.subtle)
                                ForEach(hunk.lines.indices, id: \.self) { n in
                                    let line = hunk.lines[n]
                                    let mark = line.kind == "add" ? "+" : line.kind == "del" ? "−" : " "
                                    Text(verbatim: mark + " " + Sealed.visible(line.text))
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(line.kind == "add" ? Color.green.opacity(0.13) : line.kind == "del" ? Color.red.opacity(0.13) : .clear)
                                }
                            }.font(.footnote.monospaced()).textSelection(.enabled)
                        }
                    } else { Text("The lines of this change weren’t kept.") }
                } header: { Text(verbatim: Sealed.visible(edit.path)) }
            }
            if loading { ProgressView() }
            else if edits.isEmpty && warning == nil { Text("No recorded changes") }
        }
        .navigationTitle("Changes in this turn").navigationBarTitleDisplayMode(.inline)
        .task {
            do {
                for i in stride(from: 0, to: calls.count, by: 20) {
                    let result = try await board.client.turnChanges(board.id, calls: Array(calls[i..<min(i + 20, calls.count)]))
                    try Task.checkCancellation()
                    edits += result.edits
                    if let notice = result.notice { warning = notice; break }
                    if result.dropped { warning = phoneText("The oldest changes are no longer available.") }
                }
            } catch { if !Task.isCancelled { warning = phoneText("Couldn’t load the recorded changes.") } }
            loading = false
        }
    }
}

/// A request from the agent is a link. The person chooses when to bring it to the front.
struct SessionActivity: View {
    let row: SessionRow
    let board: WorkBoard
    let changes: () -> Void
    @State private var seen: Int64?
    var body: some View {
        if let model = board.conversation, model.isRunning, !model.reconnecting, let start = model.turnClock {
            TimelineView(.periodic(from: .now, by: 1)) { time in
                let elapsed = ThinkingBlock.duration(max(0, Int64(time.date.timeIntervalSince1970 * 1000) - start))
                let count = row.turnTokens.map { phoneText("{0} tokens", $0) }
                Text([phoneText("Working"), elapsed, count].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote.monospacedDigit()).foregroundStyle(Theme.subtle)
            }
        }
        if row.many == nil, let list = board.list, list.running > 0 {
            let commands = list.activeCommands
            Button { board.showing = .tasks } label: {
                let words = commands == list.running ? (commands == 1 ? phoneText("1 background command") : phoneText("{0} background commands", commands)) :
                    (list.running == 1 ? phoneText("1 running task") : phoneText("{0} running tasks", list.running))
                let summary = [words, commands == list.running ? nil : list.commandCount].compactMap { $0 }.joined(separator: " · ")
                let total = board.conversation?.turnClock == nil ? row.turnTokens : nil
                Text(total.map { summary + phoneText(" · {0} tokens", $0) } ?? summary).font(.footnote.monospacedDigit())
                    .frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityHint("Show background tasks")
        }
        if let request = row.shows, seen != request.n {
            switch request.what {
            case "tasks": link("View background tasks", request) { board.showing = .tasks }
            case "terminal":
                if board.features.contains("terminals"), let tab = row.terminals?.first(where: { $0.id == request.tab }) {
                    link(phoneText("View terminal"), request) { board.selectedTab = tab; board.showing = .terminal }
                }
            case "changes": link("View changes", request, action: changes)
            case "page":
                if let url = request.url, let address = SessionBrowser.webAddress(url) {
                    link(phoneText("Review web page"), request) { board.suggestedPage = address; board.showing = .browser }
                }
            case "file":
                if let file = request.file(in: row.root) {
                    link(phoneText("View ") + Sealed.visible(file.target.file ?? file.path), request) { board.showing = .file(file) }
                }
            default: EmptyView()
            }
        }
    }

    private func link(_ title: String, _ request: SessionRequest, action: @escaping () -> Void) -> some View {
        Button { seen = request.n; action() } label: {
            Text(verbatim: title).font(.subheadline.weight(.medium)).underline().fadesWhenLong().frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
