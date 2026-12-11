import Foundation
import OpenUI

// Where a control's `@OpenUrl` goes: a port of the desktop's links.ts (`safeLink`, `targetOf`, `wordsShowTarget`) and
// components.tsx's `destination`, one rule on every surface: http and https with a host, and mailto. One press opens
// at most the first link of its plan that may open; the control shows where it goes after its words (a web link's
// host, a mail link's address) unless they already say it. Markdown's links follow the same rule (`Markdown.isOpenable`).
enum VisualLinks {
    /// The link's absolute URL when it may open, else nil: it starts with its scheme, it parses, the scheme is http,
    /// https or mailto, and an http or https link has a host (a mailto link needs none).
    static func safe(_ raw: String?) -> URL? {
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
              text.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:", options: .regularExpression) != nil,
              let url = URL(string: text), let scheme = url.scheme?.lowercased()
        else { return nil }
        switch scheme {
        case "mailto": return url
        case "http", "https":
            guard let host = url.host(percentEncoded: false), !host.isEmpty else { return nil }
            return url
        default: return nil
        }
    }

    /// Where a safe link goes, for the reader: a web link's host (with a port if it has one), a mail link's address.
    static func target(of url: URL) -> String? {
        if url.scheme?.lowercased() == "mailto" {
            let address = url.path(percentEncoded: false)
            return address.isEmpty ? nil : address
        }
        guard let host = url.host(percentEncoded: false)?.lowercased(), !host.isEmpty else { return nil }
        return url.port.map { "\(host):\($0)" } ?? host
    }

    /// True when the control's words already say where it goes (the URL itself, or just its host).
    static func wordsShowTarget(_ words: String, _ url: URL) -> Bool {
        func bare(_ s: String) -> String {
            var t = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            for prefix in ["https://", "http://", "mailto:"] where t.hasPrefix(prefix) { t.removeFirst(prefix.count); break }
            while t.hasSuffix("/") { t.removeLast() }
            return t
        }
        let plain = bare(words)
        if plain.isEmpty { return false }
        if plain == bare(url.absoluteString) { return true }
        return target(of: url).map { plain == $0.lowercased() } ?? false
    }

    /// The URLs a plan's `@OpenUrl` steps name, in order, as written.
    static func openSteps(_ plan: OpenUIActionPlan?) -> [String] {
        guard let plan else { return [] }
        return plan.action.steps.compactMap { step in
            if case .openURL(let written) = step { return written.string }
            return nil
        }
    }

    /// Where a press of this control would go: the first `@OpenUrl` step that may open, and where it goes to show
    /// after `shown` (nil when the words already say it).
    static func destination(_ plan: OpenUIActionPlan?, shown: String) -> (url: URL, host: String?)? {
        guard let url = openSteps(plan).lazy.compactMap({ safe($0) }).first else { return nil }
        let host = target(of: url)
        return (url, host != nil && !wordsShowTarget(shown, url) ? host : nil)
    }

    /// Whether a press may send the person's message: no action (the label is sent), `@ToAssistant`, or a library
    /// action (the desktop's `sends`).
    static func sends(_ plan: OpenUIActionPlan?) -> Bool {
        guard let plan else { return true }
        return plan.action.steps.contains { step in
            switch step {
            case .continueConversation, .custom: return true
            default: return false
            }
        }
    }

    /// Whether the plan has an `@OpenUrl` step at all.
    static func opens(_ plan: OpenUIActionPlan?) -> Bool { !openSteps(plan).isEmpty }
}
