import Foundation
import OpenUI

// Where a control's `@OpenUrl` goes: a port of the desktop's links.ts (`safeLink`, `targetOf`, `wordsShowTarget`) and
// components.tsx's `destination`, for the phone's rule: http and https only, with a host. One press opens at most the
// first link of its plan that may open; the control shows that link's host after its words unless they already say it.
enum VisualLinks {
    /// The link's absolute URL when it may open (http or https with a non-empty host), else nil.
    static func safe(_ raw: String?) -> URL? {
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
              text.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:", options: .regularExpression) != nil,
              let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", let host = url.host(percentEncoded: false), !host.isEmpty
        else { return nil }
        return url
    }

    /// Where a safe link goes, for the reader: its host, with a port if it has one.
    static func target(of url: URL) -> String? {
        guard let host = url.host(percentEncoded: false), !host.isEmpty else { return nil }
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

    /// Where a press of this control would go: the first `@OpenUrl` step that may open, and its host to show after
    /// `shown` (nil when the words already say it).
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
