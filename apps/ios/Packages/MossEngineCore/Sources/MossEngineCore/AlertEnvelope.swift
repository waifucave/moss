import Foundation
import Security
import CryptoKit
import UserNotifications

struct AlertKey: Codable {
    let host: String
    let key: Data
}

struct AlertText: Decodable {
    let title: String
    let body: String
    let bot: String?
    let session: String?
    /// A card that is no bot's and no session's.
    var card: String? = nil
    /// What it is about: what a quiet push names it by.
    var about: String? { bot ?? session ?? card.map { "card:" + $0 } }
    /// The key of `body` where the words are MOSS's own; a bot's words have none.
    var told: Told?
    struct Told: Decodable { let key: String }

    func heading(in language: String) -> String {
        guard language.hasPrefix("ja"), card != nil, bot == nil, session == nil else { return title }
        if let translated = AlertCatalog.headings[title] { return translated }
        for (start, end, pattern) in AlertCatalog.named where title.hasPrefix(start) && title.hasSuffix(end) {
            let name = title.dropFirst(start.count).dropLast(end.count)
            if !name.isEmpty { return pattern.replacingOccurrences(of: "{a}", with: String(name)) }
        }
        return title
    }

    func words(in language: String) -> String {
        guard language.hasPrefix("ja"), let told, let said = AlertCatalog.japanese[told.key] else { return body }
        return said
    }
}

/// What still waits for the person, by what it is about (a bot's id, else a session's, else `card:` and the card's): all a quiet push says. Without it there is too much to name.
struct AlertWaits: Decodable {
    let waits: [String]?
}

enum AlertEnvelope {
    static let service = "moss.phone.push.v1"
    static var group: String? { Bundle.main.object(forInfoDictionaryKey: "MossPushGroup") as? String }

    /// The app's language, kept where the program that opens a push can read it; until the app has said it, the phone's.
    static let languageService = "moss.phone.push.language"
    static var language: String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrAccessGroup as String: group ?? "",
            kSecAttrService as String: languageService, kSecAttrAccount as String: "language", kSecReturnData as String: true
        ]
        var result: CFTypeRef?
        if group != nil, SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data, let kept = String(data: data, encoding: .utf8) { return kept }
        return Locale.preferredLanguages.first ?? "en"
    }

    static func decode(_ info: [AnyHashable: Any]) -> (String, AlertText)? { opened(info) }

    static func waits(_ info: [AnyHashable: Any]) -> (String, AlertWaits)? { opened(info) }

    /// The notifications shown that are over: this environment's, about nothing that still waits.
    static func over(_ shown: [(id: String, host: String, text: AlertText)], host: String, waits: [String]) -> [String] {
        shown.filter { one in one.host == host && !waits.contains { $0 == one.text.about } }.map(\.id)
    }

    /// The notifications shown about the same bot or session: the one that comes now takes their place, and hides nothing of another's.
    static func earlier(_ shown: [(id: String, host: String, text: AlertText)], host: String, than text: AlertText) -> [String] {
        guard let about = text.about else { return [] }
        return shown.filter { one in one.host == host && about == one.text.about }.map(\.id)
    }

    static func shown(_ all: [UNNotification]) -> [(id: String, host: String, text: AlertText)] {
        all.compactMap { one in decode(one.request.content.userInfo).map { (id: one.request.identifier, host: $0.0, text: $0.1) } }
    }

    private static func opened<Said: Decodable>(_ info: [AnyHashable: Any]) -> (String, Said)? {
        guard let group, let blob = info["sealed"] as? [String: String], let kid = blob["kid"], kid.count == 22,
              let nonce = bytes(blob["nonce"]), nonce.count == 12,
              let sealed = bytes(blob["ciphertext"]), sealed.count > 16 else { return nil }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrAccessGroup as String: group,
            kSecAttrService as String: service, kSecAttrAccount as String: kid, kSecReturnData as String: true
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data,
              let item = try? JSONDecoder().decode(AlertKey.self, from: data) else { return nil }
        return open(item, nonce: nonce, sealed: sealed)
    }

    static func open<Said: Decodable>(_ item: AlertKey, nonce: Data, sealed: Data) -> (String, Said)? {
        guard item.key.count == 32, nonce.count == 12,
              let box = try? AES.GCM.SealedBox(combined: nonce + sealed),
              let plain = try? AES.GCM.open(box, using: SymmetricKey(data: item.key)),
              let value = try? JSONDecoder().decode(Said.self, from: plain) else { return nil }
        return (item.host, value)
    }

    private static func bytes(_ s: String?) -> Data? {
        guard var s, s.count <= 3000 else { return nil }
        s = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: s + String(repeating: "=", count: (4 - s.count % 4) % 4))
    }
}
