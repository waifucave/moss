import Foundation

/// Resources/Demo/demo.json, in the phone's language. Android reads the same file.
struct DemoContent: Decodable, Sendable {
    struct Said: Decodable, Sendable { let me: Bool?; let ago: Int64; let text: String }
    struct DemoBot: Decodable, Sendable { let id, name: String; let face: BotFaceSpec; let unread: Bool?; let messages: [Said] }
    struct DemoSession: Decodable, Sendable { let id, title, root: String; let chat: Bool?; let ago: Int64; let messages: [Said] }
    struct Asks: Decodable, Sendable { let ask: String; let fields: [[String]]; let allow, deny, yes, no: String }
    /// A key a bot asks for with a card. What is typed there is never read.
    struct Key: Decodable, Sendable { let name, purpose, yes, no: String }
    struct Reply: Decodable, Sendable { let when: [String]; let doing: String; let say: String?; let card: Asks?; var key: Key? }

    let environment, otherwise, otherwiseCode, picture: String
    let bots: [DemoBot]
    let replies: [Reply]
    let sessions: [DemoSession]
    let repliesCode: [Reply]

    static func read(language: String = PhoneWords.current.language) -> DemoContent {
        struct Both: Decodable { let en, ja: DemoContent }
        let both = try! JSONDecoder().decode(Both.self, from: Data(contentsOf: Bundle.module.url(forResource: "demo", withExtension: "json")!))
        return language == "ja" ? both.ja : both.en
    }

    /// The answer to `text`: the first whose words it holds.
    func reply(to text: String, code: Bool) -> Reply {
        let said = text.lowercased()
        return (code ? repliesCode : replies).first { $0.when.contains { said.contains($0) } }
            ?? Reply(when: [], doing: phoneText("Thinking"), say: code ? otherwiseCode : otherwise, card: nil)
    }
}
