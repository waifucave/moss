import Foundation
import UniformTypeIdentifiers
import SwiftUI

struct PageFile: FileDocument {
    static let readableContentTypes = [UTType.data]
    let name: String
    let bytes: Data
    init(configuration: ReadConfiguration) throws { throw CocoaError(.featureUnsupported) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: bytes) }

    init?(_ params: [String: Any]) {
        guard let items = params["contents"] as? [[String: Any]], items.count == 1, items[0]["type"] as? String == "resource",
              let r = items[0]["resource"] as? [String: Any], let uri = r["uri"] as? String, uri.utf16.count <= 2048,
              let leaf = String(uri.prefix { $0 != "?" && $0 != "#" }).components(separatedBy: "/").last?.removingPercentEncoding else { return nil }
        name = leaf.replacingOccurrences(of: #"[\\/:*?"<>|\p{C}\s]+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        guard !name.isEmpty, name.utf8.count <= 240, name.range(of: #"(?i)^(con|prn|aux|nul|com\d|lpt\d)(\.|$)"#, options: .regularExpression) == nil else { return nil }
        if let text = r["text"] as? String, r["blob"] == nil { bytes = Data(text.utf8) }
        else if let blob = r["blob"] as? String, r["text"] == nil, let data = Data(base64Encoded: blob), data.base64EncodedString() == blob { bytes = data }
        else { return nil }
    }
}

extension PageRules {
    /// Keep the reviewed text in step with packages/protocol/src/page-question.ts.
    static func question(_ params: [String: Any]) -> String? {
        guard let messages = params["messages"] as? [[String: Any]], (1...16).contains(messages.count),
              params["tools"] == nil, params["toolChoice"] == nil,
              params["includeContext"] == nil || params["includeContext"] as? String == "none",
              let max = params["maxTokens"] as? NSNumber, CFGetTypeID(max) != CFBooleanGetTypeID(),
              max.doubleValue.rounded() == max.doubleValue, (1...9_007_199_254_740_991).contains(max.int64Value) else { return nil }
        var lines: [String] = []
        if let prompt = params["systemPrompt"] {
            guard let text = prompt as? String else { return nil }
            lines.append(text)
        }
        for message in messages {
            guard let role = message["role"] as? String, role == "user" || role == "assistant", let content = message["content"] else { return nil }
            let blocks = content as? [Any] ?? [content]
            guard (1...16).contains(blocks.count) else { return nil }
            for item in blocks {
                guard let block = item as? [String: Any], block["type"] as? String == "text", let text = block["text"] as? String else { return nil }
                lines.append(text)
            }
        }
        let text = lines.joined(separator: "\n\n").trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{feff}")).subtracting(CharacterSet(charactersIn: "\u{85}")))
        guard (1...2000).contains(text.utf16.count), !text.unicodeScalars.contains(where: { $0.value < 32 && ![9, 10, 13].contains($0.value) }) else { return nil }
        return text
    }
}
