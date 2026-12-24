import Foundation

/// What a bot does by itself (`bot.looks`): its looks for something to do over the last 30 days, the newest first, and when it looks next. The same as Android's
/// `OwnWork.kt` and the Mac's `OwnWork.tsx`.
public struct OwnWorkListing: Decodable, Sendable, Equatable {
    public var looks: [OwnWorkLook]
    public var next: Int64?
    public init(looks: [OwnWorkLook], next: Int64? = nil) { self.looks = looks; self.next = next }

    /// What it did, the newest first. Looks that came to nothing (nothing found, stopped at the limit, not finished) are folded; one that goes on, or the very
    /// last one when it was stopped or didn't finish, stands by itself at the top.
    public var lines: [Line] {
        let acted = looks.contains(where: \.says)
        var out: [Line] = []
        for (i, look) in looks.enumerated() {
            if look.says || look.outcome == "running" || (i == 0 && look.end != OwnWorkLook.nothing) { out.append(.look(look)); continue }
            if case .quiet(let before, _)? = out.last { out[out.count - 1] = .quiet(before + [look], words: Self.words(before.count + 1, acted)) }
            else { out.append(.quiet([look], words: Self.words(1, acted))) }
        }
        return out
    }
    private static func words(_ n: Int, _ acted: Bool) -> String {
        let times = n == 1 ? (acted ? "once more" : "once") : "\(n) \(acted ? "more " : "")times"
        return "Looked \(times), nothing to do"
    }

    public enum Line: Equatable, Identifiable, Sendable {
        case look(OwnWorkLook), quiet([OwnWorkLook], words: String)
        /// A fold goes by its oldest look: a new one may join at its front.
        public var id: Int64 { switch self { case .look(let l): l.at; case .quiet(let all, _): all.last?.at ?? 0 } }
    }

    /// "Next look around 6 PM", by the nearest hour.
    public static func nextWords(_ at: Int64, now: Int64, calendar: Calendar = .current, locale: Locale = .current) -> String {
        let hour = Date(timeIntervalSince1970: (Double(at) / 3_600_000).rounded() * 3600), today = Date(timeIntervalSince1970: Double(now) / 1000)
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: today) ?? today
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        let day = calendar.isDate(hour, inSameDayAs: today) ? "" : calendar.isDate(hour, inSameDayAs: tomorrow) ? "tomorrow " : hour.formatted(style.weekday(.abbreviated)) + " "
        style = style.hour()
        return "Next look \(day)around \(hour.formatted(style))"
    }
}

public struct OwnWorkLook: Decodable, Sendable, Equatable, Identifiable {
    public let at: Int64
    /// `running`, `nothing`, `did`, `stopped`, `failed`; one this build doesn't know reads as nothing.
    public let outcome: String
    /// What it found to do, and how what it then wrote begins.
    public let found: String?
    public let said: String?
    public var id: Int64 { at }
    public init(at: Int64, outcome: String, found: String? = nil, said: String? = nil) {
        self.at = at; self.outcome = outcome; self.found = found; self.said = said
    }

    static let nothing = "Nothing to do"
    /// It did something, or had written already when it was cut off.
    var says: Bool { outcome == "did" || said != nil }
    /// What came of it, in words.
    var end: String {
        switch outcome {
        case "running": "Looking now"
        case "stopped": "Stopped at its limit"
        case "failed": "Didn't finish"
        case "did": "Done"
        default: Self.nothing
        }
    }
    public var line: String { found.map(Sealed.visible) ?? end }
    /// Under the line: what it wrote, or how it ended.
    public var under: String? {
        if let said { return "Wrote: " + Sealed.visible(said) }
        if outcome == "did" { return "Done, without a message to you" }
        return found == nil ? nil : end
    }
    /// When it was, the same everywhere: "Today 4:26 PM", "Wed", "Dec 18".
    public func day(now: Int64, calendar: Calendar = .current, locale: Locale = .current) -> String {
        let then = Date(timeIntervalSince1970: Double(at) / 1000), today = Date(timeIntervalSince1970: Double(now) / 1000)
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        if calendar.isDate(then, inSameDayAs: today) { return "Today " + then.formatted(style.hour().minute()) }
        return now - at < 6 * 86_400_000 ? then.formatted(style.weekday(.abbreviated)) : then.formatted(style.month(.abbreviated).day())
    }
}
