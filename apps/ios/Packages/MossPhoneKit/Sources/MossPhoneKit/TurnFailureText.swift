import Foundation

extension PhoneWords {
    /// Localize at display time. A provider's own explanation, the untouched technical
    /// detail, and any code this build hasn't seen are never translation keys.
    func failure(_ code: String?, _ message: String) -> String {
        guard language == "ja" else { return message }
        if message == "The local model cannot fit the instructions. Choose a model with a longer context." ||
            message == "This environment could not load the local model. Choose a smaller model." { return text(message) }
        if let m = message.wholeMatch(of: #/(.+) is no longer available\. Choose (.+) or another model in the bot's settings\./#) {
            return phoneText("{0} is no longer available. Choose {1} or another model in the bot's settings.", String(m.1), String(m.2))
        }
        if let m = message.wholeMatch(of: #/(.+) is no longer available\. Choose (.+) or another model for this session\./#) {
            return phoneText("{0} is no longer available. Choose {1} or another model for this session.", String(m.1), String(m.2))
        }
        if let m = message.wholeMatch(of: #/(.+) is unavailable through this provider\. Pick another model in the bot's settings\./#) {
            return phoneText("{0} is unavailable through this provider. Pick another model in the bot's settings.", String(m.1))
        }
        if let m = message.wholeMatch(of: #/(.+) is unavailable through this provider\. Pick another model for this session\./#) {
            return phoneText("{0} is unavailable through this provider. Pick another model for this session.", String(m.1))
        }
        guard let code else { return message == "Something went wrong." ? text(message) : message }
        // Refused because it has ended: the engine's sentence names it, and where to pick another.
        if code == "model_not_found" {
            let ended = notice("model_ended", message)
            if ended != message { return ended }
        }
        guard let patterns = FailureCatalog.patterns[code], let first = patterns.first else { return message }
        let again = "This happened again. "
        let repeated = message.hasPrefix(again)
        let line = repeated ? String(message.dropFirst(again.count)) : message
        let prefix = repeated ? text(again) : ""
        let generic = text("The provider")
        for pattern in patterns + FailureCatalog.common {
            let parts = pattern.components(separatedBy: "{0}")
            if parts.count == 1 {
                if line == pattern { return prefix + text(pattern) }
                continue
            }
            guard line.hasPrefix(parts[0]) else { continue }
            let rest = line.dropFirst(parts[0].count)
            guard let end = rest.range(of: parts[1]), end.lowerBound > rest.startIndex else { continue }
            let name = String(rest[..<end.lowerBound])
            let provider = name.lowercased() == "the provider" ? generic : name == "This model" ? text(name) : name
            let words = prefix + text(pattern, [provider])
            let tail = String(rest[end.upperBound...])
            if tail.isEmpty { return words }
            let said = " " + (provider == generic ? "It" : name) + " said: "
            if tail.hasPrefix(said) {
                return words + " " + text("{0} said: {1}", [provider, String(tail.dropFirst(said.count))])
            }
            return words + tail
        }
        // Earlier engines may give only a short reason under the same code.
        return prefix + text(first, [generic]) + (line.isEmpty ? "" : " " + line)
    }
}
