import SwiftUI

struct CommandChoices: View {
    let message: ChatMessage
    let board: WorkBoard
    var body: some View {
        ForEach(ReplyCommand.choices(message)) { command in
            Button {
                board.change {
                    let tab = try await board.client.runCommand(board.id, command: command)
                    board.selectedTab = SessionTab(id: tab, title: command.line, running: true, away: false)
                    board.showing = .terminal
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Label("Run", moss: .terminal)
                    Text(verbatim: command.line).font(.footnote.monospaced()).fixedSize(horizontal: false, vertical: true)
                }.frame(minHeight: 44)
            }.disabled(board.busy).buttonStyle(.plain)
        }
    }
}

struct SessionTerminal: View {
    @Bindable var board: WorkBoard
    let row: SessionRow
    @Environment(\.scenePhase) private var scene
    @State private var display = TerminalBuffer()
    @State private var input = ""
    @State private var busy = false
    @State private var watching = false
    @State private var unavailable = false
    @State private var confirmClose = false
    @State private var size = Cells(cols: 80, rows: 24)
    @ScaledMetric(relativeTo: .footnote) private var cellWidth: CGFloat = 7.85
    @ScaledMetric(relativeTo: .footnote) private var cellHeight: CGFloat = 16
    private struct Cells: Equatable { let cols, rows: Int }

    private var tabs: [SessionTab] {
        var all = row.terminals ?? []
        for tab in board.ownTabs where !all.contains(where: { $0.id == tab.id }) { all.append(tab) }
        if let tab = board.selectedTab, !all.contains(where: { $0.id == tab.id }) { all.append(tab) }
        return all
    }

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                if !tabs.isEmpty {
                    Menu {
                        ForEach(tabs) { tab in
                            Button { select(tab) } label: {
                                if tab.id == board.selectedTab?.id { Label(Sealed.visible(tab.title), systemImage: "checkmark") }
                                else { Text(Sealed.visible(tab.title)) }
                            }.disabled(tab.away)
                        }
                    } label: {
                        Label(Sealed.visible(board.selectedTab?.title ?? "Choose terminal"), systemImage: "chevron.up.chevron.down")
                            .fadesWhenLong().frame(minHeight: 44)
                    }
                }
                Spacer()
                Button("New terminal", systemImage: "plus", action: open).labelStyle(.iconOnly).frame(width: 44, height: 44)
                if board.selectedTab != nil {
                    Button("Close terminal", systemImage: "xmark", role: .destructive) { confirmClose = true }
                        .labelStyle(.iconOnly).frame(width: 44, height: 44)
                }
            }.disabled(busy)
            Text(verbatim: Sealed.visible([row.computer, row.place].filter { !$0.isEmpty }.joined(separator: " · ")))
                .font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong()
            if let tab = board.selectedTab {
                output(tab)
                if unavailable {
                    Text("The terminal connection ended. Open the tab again to read its latest output.").font(.footnote)
                    Button("Back to terminals") { select(nil) }
                } else if let end = display.end {
                    Text(end.code.map { "Exited with code \($0)" } ?? "Terminal ended").font(.footnote)
                } else if watching {
                    keys
                } else { ProgressView("Opening terminal") }
            } else {
                List {
                    ForEach(tabs) { tab in
                        Button { select(tab) } label: {
                            VStack(alignment: .leading) {
                                Text(Sealed.visible(tab.title))
                                Text(tab.away ? "Offline" : tab.running ? "Running" : "Ended").font(.footnote).foregroundStyle(Theme.subtle)
                            }.frame(minHeight: 44)
                        }.disabled(tab.away)
                    }
                    Button("New terminal", systemImage: "plus", action: open).disabled(busy)
                }.listStyle(.plain)
            }
        }
        .padding(.horizontal)
        .navigationTitle("Terminal").navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Close this terminal and end its shell?", isPresented: $confirmClose, titleVisibility: .visible) {
            Button("Close terminal", role: .destructive) { send(.close) }
        }
        .task(id: scene == .active ? board.selectedTab?.id : nil) {
            guard scene == .active, let tab = board.selectedTab else { display = TerminalBuffer(); watching = false; return }
            await read(tab.id)
        }
        .onDisappear { input = ""; display = TerminalBuffer() }
    }

    private func output(_ tab: SessionTab) -> some View {
        ScrollView {
            VStack(alignment: .leading) {
                if display.pipes { Text("Running without a console").font(.caption) }
                if display.clipped { Text("Showing recent output").font(.caption) }
                Text(verbatim: display.display).font(.footnote.monospaced()).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }.padding(10)
        }
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .background(.quaternary.opacity(0.35), in: .rect(cornerRadius: 12))
        .onGeometryChange(for: Cells.self) { proxy in
            Cells(cols: min(1000, max(2, Int((proxy.size.width - 20) / cellWidth))),
                  rows: min(1000, max(1, Int((proxy.size.height - 20) / cellHeight))))
        } action: { size = $0 }
        .task(id: size) {
            guard board.ownTabs.contains(where: { $0.id == tab.id }), scene == .active, display.end == nil else { return }
            try? await Task.sleep(for: .milliseconds(150))
            if !Task.isCancelled {
                try? await board.client.terminalAction(board.id, tab: tab.id, .resize(cols: size.cols, rows: size.rows))
            }
        }
    }

    private var keys: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) {
                    key("Esc", "\u{1b}"); key("Tab", "\t"); key("Ctrl-C", "\u{3}"); key("Ctrl-D", "\u{4}")
                    key("↑", "\u{1b}[A"); key("↓", "\u{1b}[B"); key("←", "\u{1b}[D"); key("→", "\u{1b}[C")
                }
            }
            HStack {
                TextField("Terminal input", text: $input, axis: .vertical)
                    .lineLimit(1...4).textFieldStyle(.roundedBorder).font(.callout.monospaced())
                    .autocorrectionDisabled().textInputAutocapitalization(.never).privacySensitive()
                Button("Send", systemImage: "return") {
                    let multiline = input.contains(where: \.isNewline)
                    send(.write(multiline ? input : input + "\r", paste: multiline), clearing: input)
                }.labelStyle(.iconOnly).frame(width: 44, height: 44).disabled(input.utf16.count >= 65_536)
            }
        }.disabled(busy)
    }

    private func key(_ name: String, _ bytes: String) -> some View {
        Button(name) { send(.write(bytes, paste: false)) }.frame(minWidth: 44, minHeight: 44)
    }

    private func select(_ tab: SessionTab?) {
        guard board.selectedTab?.id != tab?.id else { return }
        input = ""; display = TerminalBuffer(); watching = false; unavailable = false
        board.selectedTab = tab
    }

    private func open() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let key = try await board.client.openTerminal(row.id, on: row.computer, cols: size.cols, rows: size.rows)
                let tab = SessionTab(id: key, title: "Terminal \(board.ownTabs.count + 1)", running: true, away: false)
                board.ownTabs.append(tab); select(tab)
            } catch { board.failed = true }
        }
    }

    private func send(_ action: TerminalAction, clearing: String? = nil) {
        guard !busy, let tab = board.selectedTab else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await board.client.terminalAction(row.id, tab: tab.id, action)
                if clearing == input { input = "" }
                if case .close = action { board.ownTabs.removeAll { $0.id == tab.id }; select(nil) }
            } catch { board.failed = true }
        }
    }

    private func read(_ tab: String) async {
        watching = false; unavailable = false
        do {
            let (initial, updates) = try await board.client.watchTerminal(row.id, tab: tab)
            try Task.checkCancellation()
            display = TerminalBuffer(); display.receive(initial); watching = true
            for await part in updates {
                guard !Task.isCancelled, tab == board.selectedTab?.id else { return }
                display.receive(part)
            }
        } catch { }
        if !Task.isCancelled, tab == board.selectedTab?.id { watching = false; unavailable = display.end == nil }
    }
}
