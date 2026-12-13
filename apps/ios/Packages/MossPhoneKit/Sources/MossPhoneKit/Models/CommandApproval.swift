import Foundation

/// How a bot's command that waited for the person stands (`CommandApprovalNote`, in a `note` event's `approval`), read
/// in the person's own words. The sentences are the desktop window's, word for word (`approvalNote()` in
/// apps/moss/src/main/engine.ts); a test reads that file and fails when its words change. They are kept here and nowhere else.
public struct CommandApproval: Hashable, Sendable {
    public enum Outcome: Hashable, Sendable {
        case allowed, declined, running, finished, stopped, timedOut, cutOff, notRun, lapsed
        /// An outcome this phone doesn't know (a newer engine's): the note is drawn as its label and words.
        case other(String)
    }

    public var outcome: Outcome
    public var exitCode: Int?
    /// `bot` or `pause` (the bots were paused); anything else reads as the bot's own stop.
    public var stoppedBy: String?
    /// The command's first line, as the engine sent it.
    public var command: String

    public init(outcome: Outcome, exitCode: Int? = nil, stoppedBy: String? = nil, command: String = "") {
        self.outcome = outcome; self.exitCode = exitCode; self.stoppedBy = stoppedBy; self.command = command
    }

    /// The eleven sentences. `${who}` is the bot's name (or "the bot"), `${Who}` the same with its first letter capitalised,
    /// `${exit}` the exit code (or "unknown").
    enum Words {
        static let running = "You allowed this command; it is running."
        static let allowed = "You allowed this command; ${who} will run it."
        static let declined = "You declined this command."
        static let finished = "The command you allowed finished."
        static let finishedExit = "The command you allowed finished with exit ${exit}."
        static let stoppedPaused = "The command you allowed was stopped when the bots were paused."
        static let stopped = "${Who} stopped the command you allowed."
        static let timedOut = "The command you allowed ran past its time limit and was ended."
        static let cutOff = "The command you allowed was cut off before it finished."
        static let notRun = "The command you allowed didn't run."
        static let lapsed = "The approval lapsed; the command didn't run."
        static let all = [running, allowed, declined, finished, finishedExit, stoppedPaused, stopped, timedOut, cutOff, notRun, lapsed]
    }

    /// The sentence for the person; `who` is the bot's name, "the bot" when unknown. `nil` for an outcome this phone doesn't know.
    public func sentence(who: String?) -> String? { nil }

    /// The command's first line with control characters turned into spaces, trimmed, shortened to 120 characters with "…";
    /// `nil` when nothing is left.
    public var commandLine: String? { nil }
}
