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
                    Label(phoneText("Run"), moss: .terminal)
                    Text(verbatim: command.line).font(.footnote.monospaced()).fixedSize(horizontal: false, vertical: true)
                }.frame(minHeight: 44)
            }.disabled(board.busy).buttonStyle(.plain)
        }
    }
}

struct SessionTerminal: View {
    @Environment(\.codeAppearance) private var codeAppearance
    @Bindable var board: WorkBoard
    let row: SessionRow
    @Environment(\.scenePhase) private var scene
    @State private var display = TerminalBuffer()
    @State private var rendered = AttributedString()
    @State private var input = ""
    @State private var hideEntry = false
    @State private var enterAfterSend = true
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
                                if tab.id == board.selectedTab?.id { Label(Sealed.visible(tab.title), moss: .check) }
                                else { Text(Sealed.visible(tab.title)) }
                            }.disabled(tab.away)
                        }
                    } label: {
                        Label(Sealed.visible(board.selectedTab?.title ?? phoneText("Choose terminal")), moss: .chevronsVertical)
                            .fadesWhenLong().frame(minHeight: 44)
                    }
                }
                Spacer()
                Button(phoneText("New terminal"), moss: .plus, action: open).labelStyle(.iconOnly).frame(width: 44, height: 44)
                if board.selectedTab != nil {
                    Button(phoneText("Close terminal"), moss: .close, role: .destructive) { confirmClose = true }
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
                    Text(end.code.map { phoneText("Exited with code {0}", $0) } ?? phoneText("Terminal ended")).font(.footnote)
                } else if watching {
                    keys
                } else { ProgressView("Opening terminal") }
            } else {
                List {
                    ForEach(tabs) { tab in
                        Button { select(tab) } label: {
                            VStack(alignment: .leading) {
                                Text(Sealed.visible(tab.title))
                                Text(tab.away ? phoneText("Offline") : tab.running ? phoneText("Running") : phoneText("Ended")).font(.footnote).foregroundStyle(Theme.subtle)
                            }.frame(minHeight: 44)
                        }.disabled(tab.away)
                    }
                    Button(phoneText("New terminal"), moss: .plus, action: open).disabled(busy)
                }.listStyle(.plain)
            }
        }
        .padding(.horizontal)
        .navigationTitle("Terminal").navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Close this terminal and end its shell?", isPresented: $confirmClose, titleVisibility: .visible) {
            Button("Close terminal", role: .destructive) { send(.close) }
        }
        .task(id: scene == .active ? board.selectedTab?.id : nil) {
            guard scene == .active, let tab = board.selectedTab else { resetDisplay(); watching = false; return }
            await read(tab.id)
        }
        .onDisappear { input = ""; resetDisplay() }
    }

    private func output(_ tab: SessionTab) -> some View {
        ScrollView {
            VStack(alignment: .leading) {
                if display.pipes { Text("Running without a console").font(.caption) }
                if display.clipped { Text("Showing recent output").font(.caption) }
                Text(rendered).font(codeAppearance?.font(.footnote) ?? .footnote.monospaced()).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }.padding(10)
        }
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .background(.quaternary.opacity(0.35), in: .rect(cornerRadius: 12))
        .onGeometryChange(for: Cells.self) { proxy in
            Cells(cols: min(1000, max(2, Int((proxy.size.width - 20) / cellWidth))),
                  rows: min(1000, max(1, Int((proxy.size.height - 20) / cellHeight))))
        } action: {
            size = $0
            display.resize(cols: size.cols, rows: size.rows)
            rendered = display.styled
        }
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
                    let prefix = display.applicationKeys ? "\u{1b}O" : "\u{1b}["
                    key("Esc", "\u{1b}"); key("Tab", "\t"); key("Ctrl-C", "\u{3}"); key("Ctrl-D", "\u{4}")
                    key("↑", prefix + "A"); key("↓", prefix + "B"); key("←", prefix + "D"); key("→", prefix + "C")
                    key("Return", "\r"); key("Backspace", "\u{7f}"); key("Delete", "\u{1b}[3~")
                    key(phoneText("Home"), prefix + "H"); key(phoneText("End"), prefix + "F")
                    key(phoneText("Page up"), "\u{1b}[5~"); key("Page down", "\u{1b}[6~")
                    Menu("Ctrl") {
                        ForEach(1...26, id: \.self) { n in
                            if let letter = Unicode.Scalar(n + 64), let value = Unicode.Scalar(n) {
                                Button("Ctrl-" + String(letter)) { send(.write(String(value), paste: false)) }
                            }
                        }
                    }.frame(minWidth: 44, minHeight: 44)
                }
            }
            HStack {
                Menu {
                    Toggle("Return after sending", isOn: $enterAfterSend)
                    Toggle("Hide input", isOn: $hideEntry)
                        .disabled(!input.isEmpty)
                } label: { MossGlyph(.controls, size: 20).frame(width: 44, height: 44) }
                .accessibilityLabel("Terminal input options")
                Group {
                    if hideEntry { SecureField("Hidden input", text: $input) }
                    else { TextField("Terminal input", text: $input, axis: .vertical).lineLimit(1...4) }
                }.textFieldStyle(.roundedBorder).font(.callout.monospaced())
                    .autocorrectionDisabled().textInputAutocapitalization(.never).privacySensitive()
                Button(phoneText("Send"), moss: .send) {
                    let multiline = input.contains(where: \.isNewline)
                    let line = multiline || !enterAfterSend ? input : input + "\r"
                    send(.write(line, paste: multiline), clearing: hideEntry ? nil : input)
                    if hideEntry { input = "" }
                }.labelStyle(.iconOnly).frame(width: 44, height: 44).disabled(input.utf16.count >= 65_536 || (!enterAfterSend && input.isEmpty))
            }
        }.disabled(busy)
    }

    private func key(_ name: String, _ bytes: String) -> some View {
        Button(name) { send(.write(bytes, paste: false)) }.frame(minWidth: 44, minHeight: 44)
    }

    private func select(_ tab: SessionTab?) {
        guard board.selectedTab?.id != tab?.id else { return }
        input = ""; hideEntry = false; enterAfterSend = true
        resetDisplay(); watching = false; unavailable = false
        board.selectedTab = tab
    }

    private func resetDisplay() {
        if hideEntry { input = "" }
        display = TerminalBuffer()
        display.resize(cols: size.cols, rows: size.rows)
        rendered = AttributedString()
    }

    private func receive(_ part: TerminalText) {
        let previous = display.alternate
        display.receive(part)
        if previous != display.alternate { enterAfterSend = !display.alternate }
        rendered = display.styled
    }

    private func open() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let key = try await board.client.openTerminal(row.id, on: row.computer, cols: size.cols, rows: size.rows)
                let tab = SessionTab(id: key, title: phoneText("Terminal {0}", board.ownTabs.count + 1), running: true, away: false)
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
            resetDisplay(); receive(initial); watching = true
            for await part in updates {
                guard !Task.isCancelled, tab == board.selectedTab?.id else { return }
                receive(part)
            }
        } catch { }
        if !Task.isCancelled, tab == board.selectedTab?.id { watching = false; unavailable = display.end == nil }
    }
}

private extension TerminalBuffer {
    var styled: AttributedString {
        var result = AttributedString()
        for span in spans {
            var part = AttributedString(span.text)
            let ink = span.ink
            if ink.foreground != nil || ink.background != nil || ink.reverse {
                let neutral = ink.background == nil && [0, 7, 8, 15].contains(Int(ink.foreground ?? 0))
                let front: Color = neutral ? .primary : ink.foreground.map(Self.ansi) ?? .primary
                let back = ink.background.map(Self.ansi) ?? Color(uiColor: .systemBackground)
                part.foregroundColor = ink.reverse ? back : front
                part.backgroundColor = ink.reverse ? front : back
            }
            if ink.intense { part.font = .footnote.monospaced().bold() }
            result.append(part)
        }
        return result
    }

    static func ansi(_ code: UInt8) -> Color {
        let n = Int(code)
        if n < 16 {
            let palette: [Color] = [.black, .red, .green, .yellow, .blue, .purple, .cyan, .white]
            return palette[n % 8]
        }
        if n >= 232 { return Color(white: Double(8 + (n - 232) * 10) / 255) }
        let x = n - 16
        func channel(_ v: Int) -> Double { v == 0 ? 0 : Double(55 + v * 40) / 255 }
        return Color(red: channel(x / 36), green: channel(x / 6 % 6), blue: channel(x % 6))
    }
}
