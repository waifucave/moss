import Foundation

/// How a bot's command that waited for the person stands (`CommandApprovalNote`, in a `note` event's `approval`), read
/// in the person's own words. The sentences are the desktop window's, word for word (`approvalNote()` in
/// apps/moss/src/main/engine.ts); a test reads that file and fails when its words change. The same keys serve both phone apps.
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

    /// The same eleven templates as the desktop. The slot holds the name or exit code.
    enum Words {
        static let running = "You allowed this command; it is running."
        static let allowed = "You allowed this command; {0} will run it."
        static let declined = "You declined this command."
        static let finished = "The command you allowed finished."
        static let finishedExit = "The command you allowed finished with exit {0}."
        static let stoppedPaused = "The command you allowed was stopped when the bots were paused."
        static let stopped = "{0} stopped the command you allowed."
        static let timedOut = "The command you allowed ran past its time limit and was ended."
        static let cutOff = "The command you allowed was cut off before it finished."
        static let notRun = "The command you allowed didn't run."
        static let lapsed = "The approval lapsed; the command didn't run."
        static let all = [running, allowed, declined, finished, finishedExit, stoppedPaused, stopped, timedOut, cutOff, notRun, lapsed]
    }

    /// The sentence for the person; `who` is the bot's name, "the bot" when unknown. `nil` for an outcome this phone doesn't know.
    public func sentence(who: String?) -> String? {
        let name = who.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } ?? phoneText("the bot")
        func fill(_ template: String) -> String {
            switch template {
            case Words.allowed: return phoneText(template, name)
            case Words.stopped: return phoneText(template, String(name.prefix(1)).uppercased() + String(name.dropFirst()))
            case Words.finishedExit: return phoneText(template, exitCode.map(String.init) ?? phoneText("unknown"))
            default: return phoneText(template)
            }
        }
        switch outcome {
        case .running: return fill(Words.running)
        case .allowed: return fill(Words.allowed)
        case .declined: return fill(Words.declined)
        case .finished: return fill(exitCode == 0 ? Words.finished : Words.finishedExit)
        case .stopped: return fill(stoppedBy == "pause" ? Words.stoppedPaused : Words.stopped)
        case .timedOut: return fill(Words.timedOut)
        case .cutOff: return fill(Words.cutOff)
        case .notRun: return fill(Words.notRun)
        case .lapsed: return fill(Words.lapsed)
        case .other: return nil
        }
    }

    /// The command's first line with control characters turned into spaces, trimmed, shortened to 120 characters with "…";
    /// `nil` when nothing is left.
    public var commandLine: String? {
        let first = command.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        // A run of control characters is one space, as on the desktop (`/[\u0000-\u001f\u007f]+/g`).
        var scalars = String.UnicodeScalarView()
        var inRun = false
        for u in first.unicodeScalars {
            if u.value < 0x20 || u.value == 0x7f {
                if !inRun { scalars.append(" ") }
                inRun = true
            } else {
                scalars.append(u)
                inRun = false
            }
        }
        let flat = String(scalars).trimmingCharacters(in: .whitespacesAndNewlines)
        if flat.isEmpty { return nil }
        let units = Array(flat.utf16)
        return units.count > 120 ? String(decoding: units.prefix(119), as: UTF16.self) + "…" : flat
    }
}
