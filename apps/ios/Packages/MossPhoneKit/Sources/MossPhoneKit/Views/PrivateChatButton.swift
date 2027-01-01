import SwiftUI

/// A private chat has no place in recents, the persisted tab bar or the shared draft store.
struct PrivateChatButton: View {
    private struct Open: Identifiable {
        let id: String
        let model: ConversationModel
    }
    let client: EngineClient
    let computer: String
    let cards: CardsModel
    let connected: Bool
    @State private var enabled = false
    @State private var active: Open?
    @State private var busy = false
    @State private var failure = false
    @State private var confirm = false
    @State private var closingFailed = false
    @State private var resumed: String?
    /// Why not, where the environment says it.
    @State private var why: String?

    private func open(_ id: String) {
        let row = SessionRow(id: id, computer: computer, title: phoneText("Private chat"), status: .idle, startedAt: 0, updatedAt: 0, backend: AgentLook.mossCode, chat: true)
        active = Open(id: id, model: ConversationModel(source: .session(row), client: client))
    }

    var body: some View {
        Group {
            if enabled {
                Button {
                    if let resumed { open(resumed); return }
                    busy = true
                    Task {
                        defer { busy = false }
                        do { open(try await client.beginPrivate(computer: computer, model: nil, effort: nil)) }
                        catch { why = (error as? EnvironmentRefused)?.words; failure = true }
                    }
                } label: { MossGlyph(.lock, size: 20).frame(minWidth: 44, minHeight: 44) }
                .accessibilityLabel(resumed == nil ? phoneText("New private chat") : phoneText("Resume private chat"))
                .disabled(busy || !connected)
            } else { Color.clear.frame(width: 0, height: 0).accessibilityHidden(true) }
        }
        .task(id: connected) {
            guard connected else { return }
            if let state = try? await client.phoneControls(), !Task.isCancelled {
                enabled = state.features.contains("private")
                resumed = state.privateChats.first
                if let active, !state.privateChats.contains(active.id) { self.active = nil }
            }
        }
        .alert("Couldn’t open a private chat", isPresented: $failure) { Button("OK") {} } message: { if let why { Text(verbatim: Sealed.visible(why)) } }
        .fullScreenCover(item: $active) { chat in
            NavigationStack {
                ConversationScreen(model: chat.model, cards: cards)
                    .environment(\.closePrivateChat, { confirm = true })
            }
            .interactiveDismissDisabled()
            .tint(.primary)
            .confirmationDialog("Close and delete this private chat?", isPresented: $confirm, titleVisibility: .visible) {
                Button("Close and delete", role: .destructive) {
                    busy = true
                    Task {
                        defer { busy = false }
                        do {
                            try await client.endPrivate(chat.id)
                            chat.model.stopListening()
                            active = nil
                            resumed = nil
                        } catch { why = (error as? EnvironmentRefused)?.words; closingFailed = true }
                    }
                }.disabled(busy)
                Button("Cancel", role: .cancel) {}
            } message: { Text("Closing deletes the chat and its files. The same happens if the phone stays disconnected for a minute.") }
            .alert("Couldn’t confirm the chat was closed", isPresented: $closingFailed) { Button("OK") {} } message: { if let why { Text(verbatim: Sealed.visible(why)) } }
        }
    }
}
