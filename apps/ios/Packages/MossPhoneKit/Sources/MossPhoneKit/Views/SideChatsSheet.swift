import SwiftUI

/// A session's side chats: the list, and one of them read and answered as any conversation.
struct SideChatsSheet: View {
    let session: String
    let cards: CardsModel
    @State var chat: String?
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.dismiss) private var dismiss
    @State private var open: ConversationModel?

    private var chats: [SessionRow] { sessions.beside.of(session) }
    private var shown: SessionRow? { chats.first { $0.id == chat } }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if shown != nil {
                    Button { chat = nil } label: { MossGlyph(.chevronLeft, size: 22).frame(width: 44, height: 44).contentShape(.rect) }
                        .buttonStyle(.plain).accessibilityLabel("All side chats").accessibilityIdentifier("side-chats-back")
                }
                Text(shown?.sideTitle ?? "Side chats").font(.headline).fadesWhenLong(wrapLines: 1)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("side-chats-title")
                Spacer(minLength: 8)
                Button("Done") { dismiss() }.frame(minHeight: 44)
            }
            .padding(.leading, shown == nil ? 20 : 8).padding(.trailing, 20).padding(.vertical, 6)
            if let shown, let open {
                AnyView(ConversationScreen(model: open, cards: cards))
                    .environment(\.botControls, nil).environment(\.sessionControls, nil)
                    .id(shown.id)
            } else {
                list
            }
        }
        .tint(.primary)
        .onChange(of: shown?.id, initial: true) { _, id in open = id.flatMap { id in chats.first { $0.id == id } }.map(sessions.conversation) }
    }

    @ViewBuilder private var list: some View {
        if chats.isEmpty {
            // The last one was deleted on a computer while this was open.
            ContentUnavailableView { Label("No side chats", moss: .chat, size: 48) }
        } else {
            List(chats) { row in
                Button { chat = row.id } label: {
                    HStack(spacing: 10) {
                        Label(row.sideTitle, moss: .chat).fadesWhenLong(wrapLines: 2)
                        Spacer(minLength: 0)
                        if row.badge == .needsYou { NeedsYouTag() } else if row.badge != .none { Text(row.badge.rawValue).font(.caption).foregroundStyle(Theme.subtle) }
                    }
                    .frame(minHeight: 44).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
                .accessibilityLabel(row.sideTitle).accessibilityValue(row.badge.rawValue)
                .accessibilityIdentifier("side-chat-" + row.id)
            }
        }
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
            .accessibilityLabel(chat.sideTitle + ", side chat").accessibilityValue("Needs you")
            .accessibilityIdentifier("side-chat-waits")
        }
    }
}
