import Foundation
import Observation

/// The first question of a side chat, before there is one: the chat begins with it (looking at the page makes nothing). The desktop's
/// `beside.ts` and `SideChat.tsx`, with its words.
@MainActor @Observable
final class SideAsk {
    static let menu = "Side chats"
    static let about = "Ask about this in a side chat"
    static let placeholder = "Ask beside this session"
    static let earlier = "Earlier side chats"
    static let hint = "Ask something beside this session. Its agent works on, and nothing from here reaches it."
    nonisolated static func off(_ agent: String) -> String { "\(agent) can't hold a side chat yet." }

    struct Pending: Equatable {
        let words, id: String
    }
    let session: String
    /// The answer it is about, as it was written; `nil`: none, or the person took it off.
    var about: String?
    var draft = ""
    private(set) var going = false
    private(set) var note: String?
    @ObservationIgnored private let client: any EngineClient

    init(session: String, about: String?, client: any EngineClient) { self.session = session; self.about = about; self.client = client }

    /// The question's words and the answer they quote wait for their session: the sheet they are written in may be swiped away. Words
    /// on their way are not waiting: they come back only where they didn't go.
    private var place: String { "ask:" + session }
    private var quotePlace: String { "about:" + session }
    @ObservationIgnored private weak var store: SessionsListModel?
    func restore(from sessions: SessionsListModel) {
        store = sessions
        guard draft.isEmpty, let words = sessions.unsent[place] else { return }
        draft = words
        if about == nil { about = sessions.unsent[quotePlace] }
    }
    func keep(in sessions: SessionsListModel) {
        guard !going else { return }
        sessions.unsent[place] = draft.isEmpty ? nil : draft
        sessions.unsent[quotePlace] = draft.isEmpty ? nil : about
    }

    var canSend: Bool { !going && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Begins the chat with the question. `nil`: there is none, `note` says why, and the words stay.
    func send() async -> (chat: String, unsent: Pending?)? {
        guard canSend else { return nil }
        going = true
        note = nil
        defer { going = false }
        store?.unsent[place] = nil
        store?.unsent[quotePlace] = nil
        do {
            let begun = try await Self.begin(beside: session, Self.asking(draft.trimmingCharacters(in: .whitespacesAndNewlines), about: about), client: client)
            draft = ""
            about = nil
            return begun
        } catch let e as EnvironmentRefused { note = e.words }
        catch { note = phoneText("That didn't work. Try again.") }
        // The sheet may be gone: the words wait for the next one, unless others were written there since.
        if let store, store.unsent[place] == nil {
            store.unsent[place] = draft
            store.unsent[quotePlace] = about
        }
        return nil
    }

    /// Once the chat is there, words that didn't go wait in its own box.
    static func begin(beside session: String, _ words: String, client: any EngineClient) async throws -> (chat: String, unsent: Pending?) {
        guard let chat = try await client.act(session: session, .sideChat) else { throw MessageBoxNotOffered() }
        guard !words.isEmpty else { return (chat, nil) }
        let message = Pending(words: words, id: UUID().uuidString)
        do { try await client.send(session: chat, text: words, clientMessageId: message.id, images: [], files: []) }
        catch { return (chat, message) }
        return (chat, nil)
    }

    /// The most of an answer a question quotes: the side chat remembers the conversation, so its beginning says which one is meant.
    nonisolated static let quoted = 280
    /// An answer as a question quotes it: its words without their Markdown, cut between two words.
    nonisolated static func quote(of answer: String) -> String {
        var words = answer
        for (mark, instead) in [("```[^\\n]*\\n?", ""), ("(?m)^\\s*(?:[-*+]|\\d+\\.|#{1,6}|>)\\s+", ""), ("\\*\\*|__|`", ""), ("\\[([^\\]]+)\\]\\([^)]*\\)", "$1"), ("\\s+", " ")] {
            words = words.replacingOccurrences(of: mark, with: instead, options: .regularExpression)
        }
        words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard words.count > quoted else { return words }
        let cut = words.prefix(quoted + 1)
        return String(cut.lastIndex(of: " ").map { $0 > cut.startIndex ? cut[..<$0] : cut.prefix(quoted) } ?? cut.prefix(quoted))
    }
    /// The person's question, with the words it is about quoted over it.
    nonisolated static func asking(_ question: String, about: String?) -> String {
        let words = about.map(quote(of:)) ?? ""
        return words.isEmpty ? question : "\u{201c}\(words)\u{201d}\n\n\(question)"
    }
}
