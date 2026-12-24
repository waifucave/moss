import Foundation

/// What a bot does by itself (`bot.looks`): its looks for something to do over the last 30 days, the newest first. Android's `OwnWork.kt` is the same.
public struct OwnWorkListing: Decodable, Sendable, Equatable {
    public var looks: [OwnWorkLook]
    public init(looks: [OwnWorkLook]) { self.looks = looks }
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

    /// What came of it, in words; nil where what it found says it all.
    var end: String? {
        switch outcome {
        case "running": "Looking now"
        case "did": nil
        case "stopped": "Stopped at its limit"
        case "failed": "Didn't finish"
        default: "Nothing to do"
        }
    }
    public var line: String { found.map(Sealed.visible) ?? end ?? "Nothing to do" }
    /// Under the line: how it ended, or what it wrote.
    public var under: String? {
        if outcome == "did" { return said.map { "Wrote: " + Sealed.visible($0) } ?? "Done, without a message to you" }
        return found == nil ? nil : end
    }
}
