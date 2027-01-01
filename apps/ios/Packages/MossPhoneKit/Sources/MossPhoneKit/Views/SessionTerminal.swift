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
    @Environment(\.dynamicTypeSize) private var letters
    @Bindable var board: WorkBoard
    let row: SessionRow
    @Environment(\.scenePhase) private var scene
    @State private var terminal = TerminalModel()
    @State private var input = ""
    @State private var hideEntry = false
    @State private var enterAfterSend = true
    @State private var busy = false
    @State private var watching = false
    @State private var unavailable = false
    @State private var confirmClose = false
    @State private var size = TerminalModel.Size()
    /// The letters are so large that a program's line is wider than the page.
    @State private var wide = false

    private var tabs: [SessionTab] {
        var all = row.terminals ?? []
        for tab in board.ownTabs where !all.contains(where: { $0.id == tab.id }) { all.append(tab) }
        if let tab = board.selectedTab, !all.contains(where: { $0.id == tab.id }) { all.append(tab) }
        return all
    }
    private func own(_ tab: SessionTab) -> Bool { board.ownTabs.contains { $0.id == tab.id } }
    private func measure(_ tab: SessionTab) -> TerminalModel.Size { own(tab) ? size : TerminalModel.agents }
    private var ended: Bool { terminal.buffer.end != nil }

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
                        // Not a label of the system's: that one ends a long name in dots.
                        HStack(spacing: 8) {
                            MossGlyph(.chevronsVertical, size: 18).dynamicTypeSize(...ComposerMetrics.iconCap)
                            Text(verbatim: Sealed.visible(board.selectedTab?.title ?? phoneText("Choose terminal"))).fadesWhenLong(wrapLines: 2)
                        }.frame(minHeight: 44).contentShape(.rect)
                    }
                }
                Spacer()
                Button(phoneText("New terminal"), moss: .plus, action: open).labelStyle(.iconOnly).frame(width: 44, height: 44)
                if board.selectedTab != nil {
                    Button(phoneText("Close terminal"), moss: .close, role: .destructive) { confirmClose = true }.accessibilityIdentifier("terminal-close")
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
                } else if let end = terminal.buffer.end {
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
            guard scene == .active, let tab = board.selectedTab else {
                // The page isn't kept in the system's picture of the app; what was typed still goes, or waits until the terminal answers again.
                if hideEntry { input = "" }
                terminal.hold(); terminal.clear(size); watching = false
                return
            }
            await read(tab)
        }
        .onDisappear { input = ""; terminal.typing = false; terminal.connect(); terminal.clear(size) }
        .onAppear { if let tab = board.selectedTab { connect(tab) } }
    }

    /// The font the terminal is drawn in, and measured with.
    private var font: UIFont {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(letters))
        if let name = codeAppearance?.name, let own = UIFont(name: name, size: UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 13, compatibleWith: traits)) { return own }
        return .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: traits).pointSize, weight: .regular)
    }

    private func output(_ tab: SessionTab) -> some View {
        let font = font
        let sideways = wide || (!own(tab) && terminal.buffer.alternate)
        return ScrollView(sideways ? [.vertical, .horizontal] : .vertical) {
            LazyVStack(alignment: .leading, spacing: 0) {
                if terminal.buffer.pipes { Text("Running without a console").font(.caption) }
                if terminal.buffer.clipped { Text("Showing recent output").font(.caption) }
                Group {
                    ForEach(terminal.blocks) { Text($0.text) }
                    Text(terminal.screen).accessibilityIdentifier("terminal-screen")
                }
                .font(Font(font)).textSelection(.enabled)
                .fixedSize(horizontal: sideways, vertical: true)
                .frame(maxWidth: sideways ? nil : .infinity, alignment: .leading)
            }.padding(10)
        }
        .defaultScrollAnchor(.bottomLeading, for: .sizeChanges)
        // Lines and columns run as the program counts them, whatever the language.
        .environment(\.layoutDirection, .leftToRight)
        .background(.quaternary.opacity(0.35), in: .rect(cornerRadius: 12))
        .contentShape(.rect(cornerRadius: 12))
        .onTapGesture { if watching, !ended { terminal.typing = true } }
        .background {
            TerminalKeyboard(typing: $terminal.typing, press: { terminal.press($0, $1) }, type: { terminal.type($0, $1) }, paste: { terminal.paste($0) })
                .frame(width: 1, height: 1).accessibilityHidden(true)
        }
        .accessibilityAction(named: phoneText("Keyboard")) { terminal.typing = true }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { fit($0, font) }
        .onChange(of: font) { _, font in fit(frame, font) }
        .task(id: Fit(size: size, tab: tab.id, here: scene == .active)) {
            guard own(tab), scene == .active, !ended else { return }
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            await terminal.tell(tab.id, size) { try await board.client.terminalAction(board.id, tab: tab.id, .resize(cols: $0.cols, rows: $0.rows)) }
        }
    }

    /// What a terminal's program is told: also when its tab comes to the front again, or the app does, with another size than before.
    private struct Fit: Hashable { let size: TerminalModel.Size, tab: String, here: Bool }
    @State private var frame = CGSize.zero
    /// As many columns and lines as stand on the page; no program is given fewer than forty columns and ten lines (the page scrolls to the rest).
    private func fit(_ frame: CGSize, _ font: UIFont) {
        self.frame = frame
        guard frame.width > 20, frame.height > 20 else { return }
        let cell = ("0" as NSString).size(withAttributes: [.font: font]).width
        let cols = Int(((frame.width - 20) / cell).rounded(.down)), rows = Int(((frame.height - 20) / font.lineHeight).rounded(.down))
        wide = cols < 40
        size = TerminalModel.Size(cols: min(500, max(40, cols)), rows: min(160, max(10, rows)))
        if let tab = board.selectedTab, own(tab) { terminal.resize(size) }
    }

    private var keys: some View {
        VStack(spacing: 0) {
            if AttachedKeyboard.shared.here, terminal.typing {
                Text("The terminal keeps Tab. F6 leaves it.").font(.caption).foregroundStyle(Theme.subtle)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 6) {
                Button { terminal.typing.toggle() } label: {
                    MossGlyph(terminal.typing ? .hideKeyboard : .keyboard, size: 20).frame(width: 44, height: 44)
                }
                .accessibilityLabel(terminal.typing ? phoneText("Hide keyboard") : phoneText("Keyboard"))
                .accessibilityIdentifier("terminal-keyboard")
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        key("Esc", .escape); key("Tab", .tab)
                        hold("Ctrl", phoneText("Control"), .control); hold("Alt", phoneText("Option"), .option)
                        arrow(.arrowLeft, phoneText("Left"), .left); arrow(.arrowUp, phoneText("Up"), .up)
                        arrow(.arrowDown, phoneText("Down"), .down); arrow(.arrowRight, phoneText("Right"), .right)
                        letter("Ctrl-C", "c"); letter("Ctrl-D", "d")
                        key("⇧Tab", .tab, .shift)
                        key(phoneText("Return"), .enter); key(phoneText("Backspace"), .backspace); key(phoneText("Delete"), .delete)
                        key(phoneText("Home"), .home); key(phoneText("End"), .end)
                        key(phoneText("Page up"), .pageUp); key(phoneText("Page down"), .pageDown)
                        PasteButton(payloadType: String.self) { texts in
                            let text = texts.joined(separator: "\n")
                            Task { @MainActor in terminal.paste(text) }
                        }.labelStyle(.iconOnly).buttonBorderShape(.capsule).tint(Theme.accent).frame(minWidth: 44, minHeight: 44)
                        Menu {
                            ForEach(1...12, id: \.self) { n in Button { terminal.press(.function(n)) } label: { Text(verbatim: "F\(n)") } }
                        } label: { Text(verbatim: "F1–F12").fixedSize() }
                            .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minWidth: 44, minHeight: 44)
                    }
                }
                .environment(\.layoutDirection, .leftToRight)
                .accessibilityIdentifier("terminal-keys")
            }
            // A whole line, with the keyboard's help or hidden: while the keys go to the terminal itself the room is its own.
            if !terminal.typing || AttachedKeyboard.shared.alone { entry }
        }
    }

    private var entry: some View {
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
        }.disabled(busy)
    }

    private func key(_ name: String, _ key: TerminalKey, _ held: TerminalKey.Held = []) -> some View {
        Button { terminal.press(key, held) } label: { Text(verbatim: name).fixedSize() }.modifier(TerminalKeyLook())
    }
    private func arrow(_ icon: MossIcon, _ name: String, _ key: TerminalKey) -> some View {
        Button { terminal.press(key) } label: { MossGlyph(icon, size: 18) }.modifier(TerminalKeyLook()).accessibilityLabel(name)
    }
    private func letter(_ name: String, _ letter: String) -> some View {
        Button { terminal.type(letter, .control) } label: { Text(verbatim: name).fixedSize() }.modifier(TerminalKeyLook())
    }
    /// Held for the next key, and filled meanwhile.
    private func hold(_ word: String, _ name: String, _ one: TerminalKey.Held) -> some View {
        let on = terminal.held.contains(one)
        return Button { terminal.hold(one) } label: { Text(verbatim: word).fixedSize() }
            .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(on ? Color(uiColor: .systemBackground) : .primary)
            .background(on ? Theme.inverse : .clear, in: Capsule())
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityLabel(name).accessibilityAddTraits(on ? .isSelected : [])
    }

    private func select(_ tab: SessionTab?) {
        guard board.selectedTab?.id != tab?.id else { return }
        input = ""; hideEntry = false; enterAfterSend = true
        terminal.typing = false
        terminal.clear(size); watching = false; unavailable = false
        board.selectedTab = tab
        connect(tab)
    }

    private func connect(_ tab: SessionTab?) {
        guard let tab else { terminal.connect(); return }
        let client = board.client, session = row.id
        terminal.connect(write: { text, paste in
            try await client.terminalAction(session, tab: tab.id, .write(text, paste: paste))
        }, failed: { board.fails($0) })
    }

    private func receive(_ part: TerminalText) {
        let previous = terminal.buffer.alternate
        terminal.receive(part)
        if previous != terminal.buffer.alternate { enterAfterSend = !terminal.buffer.alternate }
    }

    private func open() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let first = size
                let key = try await board.client.openTerminal(row.id, on: row.computer, cols: first.cols, rows: first.rows)
                terminal.opened(key, first)
                let tab = SessionTab(id: key, title: phoneText("Terminal {0}", board.ownTabs.count + 1), running: true, away: false)
                board.ownTabs.append(tab); select(tab)
                terminal.typing = true
            } catch { board.fails(error) }
        }
    }

    private func send(_ action: TerminalAction, clearing: String? = nil) {
        guard !busy, let tab = board.selectedTab else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                // What was typed before it goes first.
                await terminal.settled()
                try await board.client.terminalAction(row.id, tab: tab.id, action)
                if clearing == input { input = "" }
                if case .close = action { board.ownTabs.removeAll { $0.id == tab.id }; select(nil) }
            } catch { board.fails(error) }
        }
    }

    private func read(_ tab: SessionTab) async {
        watching = false; unavailable = false
        do {
            let (initial, updates) = try await board.client.watchTerminal(row.id, tab: tab.id)
            try Task.checkCancellation()
            terminal.clear(measure(tab)); receive(initial); terminal.draw(); watching = true
            terminal.begin()
            if AttachedKeyboard.shared.alone, !ended { terminal.typing = true }
            for await part in updates {
                guard !Task.isCancelled, tab.id == board.selectedTab?.id else { return }
                receive(part)
            }
        } catch { }
        if !Task.isCancelled, tab.id == board.selectedTab?.id { watching = false; unavailable = !ended; terminal.typing = false; connect(tab) }
    }
}

/// A key in the row over the keyboard: held down, it goes on.
private struct TerminalKeyLook: ViewModifier {
    func body(content: Content) -> some View {
        content.buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
            .buttonRepeatBehavior(.enabled).frame(minWidth: 44, minHeight: 44)
    }
}
