import Foundation
import Security
import CryptoKit

struct AlertKey: Codable {
    let host: String
    let key: Data
}

struct AlertText: Decodable {
    let title: String
    let body: String
    let bot: String?
    let session: String?
}

enum AlertEnvelope {
    static let service = "moss.phone.push.v1"
    static var group: String? { Bundle.main.object(forInfoDictionaryKey: "MossPushGroup") as? String }

    static func decode(_ info: [AnyHashable: Any]) -> (String, AlertText)? {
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

    static func open(_ item: AlertKey, nonce: Data, sealed: Data) -> (String, AlertText)? {
        guard item.key.count == 32, nonce.count == 12,
              let box = try? AES.GCM.SealedBox(combined: nonce + sealed),
              let plain = try? AES.GCM.open(box, using: SymmetricKey(data: item.key)),
              let value = try? JSONDecoder().decode(AlertText.self, from: plain) else { return nil }
        return (item.host, value)
    }

    private static func bytes(_ s: String?) -> Data? {
        guard var s, s.count <= 3000 else { return nil }
        s = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: s + String(repeating: "=", count: (4 - s.count % 4) % 4))
    }
}
