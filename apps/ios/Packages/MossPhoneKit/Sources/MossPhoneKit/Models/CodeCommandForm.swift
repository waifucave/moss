import Foundation
import CoreFoundation

/// Composer offers carry only a name and a description. Read the current argument
/// schema when the person chooses a command. The engine validates the request.
struct CodeCommandForm: Identifiable, Sendable {
    let id: String
    let type: String?
    let field: String?
    let required: [String]

    struct Invalid: Error { let hint: String }

    static func read(_ name: String) -> HostRequest<Self> {
        .make("command.list") { data, _ in
            let list = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            guard let commands = list?["commands"] as? [[String: Any]],
                  let item = commands.first(where: { $0["name"] as? String == name }) else { throw SessionPanelUnavailable() }
            if item["hold"] as? Bool == true { throw Invalid(hint: phoneText("This command needs its keyboard shortcut on the environment.")) }
            guard let schema = item["args"] as? [String: Any] else {
                return Self(id: name, type: nil, field: nil, required: [])
            }
            let required = schema["required"] as? [String] ?? []
            let properties = schema["properties"] as? [String: Any] ?? [:]
            let strings: [String] = properties.keys.filter { (properties[$0] as? [String: Any])?["type"] as? String == "string" }
            let candidates = required.isEmpty ? strings : required
            let field = candidates.count == 1 && strings.contains(candidates[0]) ? candidates[0] : nil
            return Self(id: name, type: schema["type"] as? String ?? "object", field: field, required: required)
        }
    }

    var hint: String {
        switch type {
        case nil: return phoneText("This command takes no arguments.")
        case "string": return phoneText("Text")
        case "integer", "number": return phoneText("Number")
        case "boolean": return "true / false"
        case "array": return "JSON [ ]"
        default: return field.map { Sealed.visible($0) } ?? "JSON { } " + Sealed.visible(required.joined(separator: ", "))
        }
    }

    func request(_ line: String) throws -> HostRequest<String> {
        let text = line.trimmingCharacters(in: .whitespacesAndNewlines)
        var params: [String: Any] = ["name": id]
        let invalid = Invalid(hint: type == nil ? hint : phoneText("Expected {0}", hint))
        switch type {
        case nil:
            guard text.isEmpty else { throw invalid }
        case "string": params["args"] = text
        case "boolean":
            guard let value = try? JSONDecoder().decode(Bool.self, from: Data(text.utf8)) else { throw invalid }
            params["args"] = value
        case "number", "integer":
            guard let value = try? JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed) as? NSNumber,
                  CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite else { throw invalid }
            params["args"] = value
        case "array":
            guard let array = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [Any] else { throw invalid }
            params["args"] = array
        default:
            if text.isEmpty && required.isEmpty { params["args"] = [String: Any]() }
            else if text.hasPrefix("{") {
                guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
                    throw Invalid(hint: phoneText("Enter a JSON object."))
                }
                params["args"] = object
            } else if let field, !text.isEmpty { params["args"] = [field: text] }
            else { throw invalid }
        }
        guard JSONSerialization.isValidJSONObject(params) else { throw invalid }
        return .make("command.run", params) { data, visible in
            guard let answer = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw SessionPanelUnavailable() }
            guard let value = answer["result"], !(value is NSNull) else { return phoneText("Done") }
            let object = value as? [String: Any]
            let text: String
            if let words = value as? String ?? object?["text"] as? String ?? object?["message"] as? String { text = words }
            else { text = String(decoding: try JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed), as: UTF8.self) }
            let line = visible(String(text.prefix(300))).split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return line.isEmpty ? phoneText("Done") : line
        }
    }
}
