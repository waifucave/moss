import SwiftUI

/// A session's side chats: the list, and one of them read and answered as any conversation.
struct SideChatsSheet: View {
    let session: String
    let cards: CardsModel
    @State var chat: String?
    /// The question a new one begins with; `nil`: this session can't hold another.
    @State var ask: SideAsk?
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.dismiss) private var dismiss
    @State private var open: ConversationModel?
    @State private var renaming = false
    @State private var title = ""
    @State private var deleting: SessionRow?
    @State private var failed = false
    @State private var refusal: String?
    private var chats: [SessionRow] { sessions.beside.of(session) }
    private var shown: SessionRow? { chats.first { $0.id == chat } }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if shown != nil {
                    Button { chat = nil } label: { MossGlyph(.chevronLeft, size: 22).frame(width: 44, height: 44).contentShape(.rect) }
                        .buttonStyle(.plain).accessibilityLabel("All side chats").accessibilityIdentifier("side-chats-back")
                }
                Text(shown?.sideTitle ?? (chats.isEmpty && ask != nil ? phoneText("Side chat") : phoneText(SideAsk.menu))).font(.headline).fadesWhenLong(wrapLines: 1)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("side-chats-title")
                Spacer(minLength: 8)
                if let shown {
                    Menu {
                        Button(phoneText("Rename"), menu: .pencil) { title = shown.title ?? ""; renaming = true }.accessibilityIdentifier("side-chat-rename")
                        if sessions.offersDeletion(shown) {
                            Button(phoneText("Delete"), menu: .trash, role: .destructive) { deleting = shown }.accessibilityIdentifier("side-chat-delete")
                        }
                    } label: { MossGlyph(.more, size: 22).frame(width: 44, height: 44).contentShape(.rect) }
                        .buttonStyle(.plain).accessibilityLabel("Session actions").accessibilityIdentifier("side-chat-more")
                }
                Button("Done") { dismiss() }.frame(minHeight: 44)
            }
            .padding(.leading, shown == nil ? 20 : 8).padding(.trailing, 20).padding(.vertical, 6)
            if let shown, let open {
                AnyView(ConversationScreen(model: open, cards: cards))
                    .environment(\.botControls, nil).environment(\.sessionControls, nil)
                    .id(shown.id)
            } else {
                list
                if let ask { AskBeside(ask: ask) { begun in
                    sessions.keepQuestion(begun.unsent, in: begun.chat)
                    if !sessions.beside.of(session).contains(where: { $0.id == begun.chat }) { await sessions.load() }
                    chat = begun.chat
                } }
            }
        }
        .alert(phoneText("Rename"), isPresented: $renaming) {
            TextField("Title", text: $title)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                guard let id = shown?.id else { return }
                let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
                Task { do { try await sessions.organize(id, .title(name)) } catch { refusal = (error as? EnvironmentRefused)?.words; failed = true } }
            }
            .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || title.utf16.count > 200)
        }
        .modifier(ConfirmSessionDeletion(model: sessions, target: $deleting))
        .alert("Couldn’t update the session", isPresented: $failed) { Button("OK") {} } message: {
            if let refusal { Text(verbatim: refusal) }
        }
        .tint(.primary)
        // Its words stand over a conversation, which doesn't shine through them (an iPad's sheet lets it).
        .presentationBackground(Color(uiColor: .systemBackground))
        .onChange(of: shown?.id, initial: true) { _, id in
            if let open { sessions.keepSideDraft(open) }
            open = id.flatMap { id in chats.first { $0.id == id } }.map(sessions.conversation)
        }
        .onAppear { ask?.restore(from: sessions) }
        .onDisappear { if let open { sessions.keepSideDraft(open) }; ask?.keep(in: sessions) }
    }

    @ViewBuilder private var list: some View {
        if chats.isEmpty, ask != nil {
            Text(phoneText(SideAsk.hint)).font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                .padding(.horizontal, 40).frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("side-chat-hint")
        } else if chats.isEmpty {
            // The last one was deleted on a computer while this was open.
            ContentUnavailableView { Label(phoneText("No side chats"), moss: .chat, size: 48) }
        } else {
            List { Section { ForEach(chats) { row in
                Button { chat = row.id } label: {
                    HStack(spacing: 10) {
                        FadingLabel(row.sideTitle, moss: .chat, wrapLines: 2)
                        Spacer(minLength: 0)
                        if row.badge == .needsYou { NeedsYouTag() } else if row.badge != .none { Text(phoneText(row.badge.rawValue)).font(.caption).foregroundStyle(Theme.subtle) }
                    }
                    .frame(minHeight: 44).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
                .accessibilityLabel(row.sideTitle).accessibilityValue(phoneText(row.badge.rawValue))
                .accessibilityIdentifier("side-chat-" + row.id)
            } } header: { if ask != nil { Text(phoneText(SideAsk.earlier)) } } }
            .listStyle(.plain)
        }
    }
}

/// The box the first question is written in, with the answer it is about quoted over it. The chat begins as it is sent.
struct AskBeside: View {
    @Bindable var ask: SideAsk
    /// The chat is there.
    let begun: ((chat: String, unsent: SideAsk.Pending?)) async -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let note = ask.note {
                Text(note).font(.subheadline).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4).accessibilityIdentifier("side-ask-refused")
            }
            VStack(alignment: .leading, spacing: 4) {
                if let about = ask.about {
                    HStack(spacing: 10) {
                        Text(verbatim: SideAsk.quote(of: about)).font(.subheadline).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2)
                            .padding(.leading, 10).overlay(alignment: .leading) { Capsule().fill(Theme.subtle).frame(width: 3) }
                            .accessibilityIdentifier("side-ask-about")
                        Spacer(minLength: 0)
                        Button { ask.about = nil } label: { MossGlyph(.dismiss, size: 21).frame(width: 44, height: 44).contentShape(.rect) }
                            .buttonStyle(.plain).accessibilityLabel("Don't quote this")
                    }
                    .padding(.leading, 16).padding(.trailing, 4)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    TextField(phoneText(SideAsk.placeholder), text: $ask.draft, prompt: Text(phoneText(SideAsk.placeholder)).foregroundStyle(Theme.subtle), axis: .vertical).lineLimit(1...6).focused($focused)
                        .padding(.vertical, 11).accessibilityIdentifier("side-ask-field")
                    Button { Task { if let made = await ask.send() { await begun(made) } } } label: {
                        Group { if ask.going { ProgressView() } else { MossGlyph(.arrowUp, size: 20).foregroundStyle(Color(uiColor: .systemBackground)) } }
                            .frame(width: 32, height: 32).background(ask.going ? Color.clear : Color.primary.opacity(ask.canSend ? 1 : 0.25), in: .circle)
                            .frame(width: 44, height: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain).disabled(!ask.canSend).accessibilityLabel("Ask").accessibilityIdentifier("side-ask-send")
                }
                .padding(.leading, 16).padding(.trailing, 2)
            }
            .padding(.top, ask.about == nil ? 0 : 6)
            .background(Theme.softButton, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .disabled(ask.going)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        // Asked about an answer, the person writes at once.
        .task { if ask.about != nil { try? await Task.sleep(for: .milliseconds(500)); focused = true } }
    }
}

/// Under a session's title while a side chat of it needs the person: the way straight to that side chat.
struct SideChatWaits: View {
    let session: String
    let open: (String) -> Void
    @Environment(SessionsListModel.self) private var sessions

    var body: some View {
        if let chat = sessions.beside.waiting(session).first {
            Button { open(chat.id) } label: {
                HStack(spacing: 10) {
                    Label(chat.sideTitle, moss: .chat).font(.subheadline.weight(.medium)).fadesWhenLong(alwaysFade: true)
                    Spacer(minLength: 0)
                    NeedsYouTag().font(.caption).layoutPriority(1)
                }
                .padding(.horizontal, 14).frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
            .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
            .accessibilityLabel(chat.sideTitle + phoneText(", side chat")).accessibilityValue("Needs you")
            .accessibilityIdentifier("side-chat-waits")
        }
    }
}
