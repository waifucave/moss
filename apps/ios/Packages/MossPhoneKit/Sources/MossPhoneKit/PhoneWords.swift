import Foundation
import Observation
import SwiftUI

/// The language is a preference of this app on this device. No setting is sent to the environment.
@Observable
final class PhoneWords {
    static let current = PhoneWords()
    private static let key = "moss.phone.language"
    private static let japanese = Bundle.module.url(forResource: "ja", withExtension: "lproj").flatMap(Bundle.init(url:))
    private let defaults: UserDefaults
    private(set) var choice: String

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        choice = defaults.string(forKey: Self.key) ?? "system"
    }

    func choose(_ language: String) {
        choice = ["en", "ja"].contains(language) ? language : "system"
        defaults.set(choice, forKey: Self.key)
    }

    static func resolve(_ choice: String, system: String) -> String {
        if choice == "en" || choice == "ja" { return choice }
        return Locale(identifier: system).language.languageCode?.identifier == "ja" ? "ja" : "en"
    }

    // Let iOS negotiate the app's localizations, including its per-app override
    // and a second supported language when the first preference isn't shipped.
    var language: String { Self.resolve(choice, system: Bundle.main.preferredLocalizations.first ?? "en") }
    var locale: Locale {
        if choice == "system", Locale.current.language.languageCode?.identifier == language { return .current }
        return Locale(identifier: language == "ja" ? "ja_JP" : "en_US")
    }

    /// Only call with a UI sentence, never a message, name or command. Insert the arguments once,
    /// after choosing a trusted resource. A brace or percent sign in a name stays literal.
    func text(_ english: String, _ arguments: [Any] = []) -> String {
        let pattern = language == "ja"
            ? Self.japanese?.localizedString(forKey: english, value: english, table: nil) ?? english
            : english
        guard !arguments.isEmpty else { return pattern }
        var result = ""
        var start = pattern.startIndex
        for match in pattern.matches(of: #/\{([0-9]+)\}/#) {
            guard let index = Int(match.1), arguments.indices.contains(index) else { continue }
            result += pattern[start..<match.range.lowerBound]
            result += String(describing: arguments[index])
            start = match.range.upperBound
        }
        result += pattern[start...]
        return result
    }
}

/// Counts that have a word of their own for one.
enum CountWords {
    static func needYou(_ count: Int) -> String { count == 1 ? phoneText("1 needs you") : phoneText("{0} need you", count) }
    static func sessions(_ count: Int) -> String { count == 1 ? phoneText("1 session") : phoneText("{0} sessions", count) }
}

func phoneText(_ english: String, _ arguments: Any...) -> String {
    PhoneWords.current.text(english, arguments)
}

/// The environment's own sentences that a person meets on a phone: it has them in English alone. Any other line stays as it is said.
func engineWords(_ said: String) -> String {
    if let m = said.wholeMatch(of: #/Fill in (.+) first: the steps on (.+)'s page say where it comes from\./#) {
        return phoneText("Fill in {0} first: the steps on {1}'s page say where it comes from.", String(m.1), String(m.2))
    }
    if said == "Type a folder or file, like ~/Private" { return phoneText("Type a folder or file, like ~/Private.") }
    return phoneText(said)
}

/// What the environment says beside a model of the two clouds that run Claude: its price there, or that the chosen place doesn't have it. Any other line
/// stays as it is said.
func modelWords(_ said: String) -> String {
    if let m = said.wholeMatch(of: #/(\$\d+(?:\.\d+)?) in · (\$\d+(?:\.\d+)?) out / 1M tokens/#) { return phoneText("{0} in · {1} out / 1M tokens", String(m.1), String(m.2)) }
    if let m = said.wholeMatch(of: #/(.+) isn't available with “(.+)”\. (.+)/#) {
        return phoneText("{0} isn't available with “{1}”.", String(m.1), phoneText(String(m.2))) + " " + phoneText(String(m.3))
    }
    return said
}

/// The local model's download says how far it is (`localFilesChoices` in the engine's settings list), so these lines hold numbers, or a folder: each is known
/// by its fixed parts.
private let downloadLines = [
    "On this environment, {0}",
    "Downloading, {0}% of {1}",
    "Goes on by itself, {0}% of {1}",
    "Paused, {0}% of {1}",
    "Off, with {0}% of {1} downloaded",
    "Download, {0}",
    "It needs 3 GB of free space, and there is {0}.",
    "It can't be saved in {0}. See whether that disk works and MOSS may write there.",
]

/// A choice of one of the environment's settings, as this phone says it.
func choiceWords(_ setting: String, _ said: String) -> String {
    guard setting == "model.localFiles" else { return phoneText(said) }
    for line in downloadLines {
        let fixed = line.replacingOccurrences(of: "{1}", with: "{0}").components(separatedBy: "{0}")
        guard said.hasPrefix(fixed[0]), said.hasSuffix(fixed[fixed.count - 1]) else { continue }
        var rest = said.dropFirst(fixed[0].count).dropLast(fixed[fixed.count - 1].count)
        var values: [Any] = []
        for part in fixed.dropFirst().dropLast() {
            guard let at = rest.range(of: part) else { break }
            values.append(String(rest[..<at.lowerBound]))
            rest = rest[at.upperBound...]
        }
        values.append(String(rest))
        if values.count == fixed.count - 1 { return PhoneWords.current.text(line, values) }
    }
    return phoneText(said)
}

/// What the engine writes on a card about a tool, with names in it: each line is known by its fixed parts (`packages/app-release/src/card-language.ts` says
/// the same on the desktop).
private let cardLines = [
    "{0} wants to spend money with {1} from {2} on {3}.", "{0} wants to spend money with {1} from {2}.",
    "{0} wants to use {1} from {2} on {3}.", "{0} wants to use {1} from {2}.",
    "Always: {0} may use {1} from {2} on {3}, whatever it is given", "Always: {0} may use {1} from {2}, whatever it is given",
    "One of your pictures goes to {0}.", "{0} of your pictures go to {1}.", "Use {0}?", "About ${0}", "From about ${0}",
]
private let quoteParts = ["1 picture", "billed by tokens", "{0} pictures", "about ${0}", "from about ${0}", "{0} from {1}"]
private let counted = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"]
private let askers: Set<String> = ["A session of yours", "A coding agent", "your own sessions"]

/// The names in `said` where it is `line`, each between fixed parts that stand in it once: a name that holds one of them can't be told from the line.
private func namesIn(_ line: String, _ said: String) -> [String]? {
    var fixed: [String] = [], from = line.startIndex
    for slot in line.matches(of: #/\{[0-9]\}/#) { fixed.append(String(line[from..<slot.range.lowerBound])); from = slot.range.upperBound }
    fixed.append(String(line[from...]))
    if fixed.count == 1 { return said == line ? [] : nil }
    guard let first = fixed.first, let last = fixed.last, said.count >= first.count + last.count, said.hasPrefix(first), said.hasSuffix(last) else { return nil }
    var rest = String(said.dropFirst(first.count).dropLast(last.count)), names: [String] = []
    for part in fixed.dropFirst().dropLast() {
        let pieces = rest.components(separatedBy: part)
        guard pieces.count == 2 else { return nil }
        names.append(pieces[0]); rest = pieces[1]
    }
    names.append(rest)
    return names.contains("") ? nil : names
}
private func saidAs(_ lines: [String], _ said: String) -> String? {
    for line in lines {
        guard let names = namesIn(line, said) else { continue }
        return PhoneWords.current.text(line, names.map { n -> Any in
            if line.hasPrefix("{0} of your"), let count = counted.firstIndex(of: n) { return count + 1 }
            return askers.contains(n) ? phoneText(n) : n
        })
    }
    return nil
}

/// A sentence the engine wrote for a card, as this phone says it; one it doesn't know stays as it came.
func cardWords(_ said: String) -> String {
    PhoneWords.current.language == "ja" ? saidAs(cardLines, said) ?? said : said
}

/// A row of what a call costs: the engine's price, and what MOSS Pictures says of it, piece by piece. Any other row is as it came.
func cardRowWords(_ label: String, _ value: String) -> (label: String, value: String) {
    guard PhoneWords.current.language == "ja" else { return (label, value) }
    if label == "Price" { return (phoneText(label), saidAs(cardLines, value) ?? phoneText(value)) }
    guard label.hasSuffix(" says") else { return (label, value) }
    return (phoneText("{0} says", String(label.dropLast(5))),
            label == "MOSS Pictures says" ? value.components(separatedBy: " · ").map { saidAs(quoteParts, $0) ?? $0 }.joined(separator: " · ") : value)
}

/// Why an environment doesn't keep a coding routine (`code-routines/service.ts`). Any other line stays as it is said.
func routineWords(_ said: String) -> String {
    if let m = said.wholeMatch(of: #/There is a routine named (.+) on (.+) already\./#) { return phoneText("There is a routine named {0} on {1} already.", String(m.1), String(m.2)) }
    return phoneText(said)
}

public extension View {
    /// LocalizedStringKey literals read the same generated tables from the app bundle.
    /// Keep the view tree, active sheet and draft intact when changing languages.
    func phoneLanguage() -> some View {
        modifier(PhoneLanguageModifier())
    }
}

private struct PhoneLanguageModifier: ViewModifier {
    func body(content: Content) -> some View {
        content.environment(\.locale, PhoneWords.current.locale)
    }
}

extension CardOption {
    /// Limit translations to the app's own controls for this kind of answer.
    var phoneLabel: String {
        switch kind {
        case .approve where ["Allow", "Allow once", "Always", "Always allow", "Approve", "Confirm", "Continue", "Yes", "Unlock"].contains(label):
            return phoneText(label)
        case .deny where ["Deny", "Refuse", "No", "Not now", "Cancel", "Don’t unlock", "Reject"].contains(label):
            return phoneText(label)
        default: return label
        }
    }
}

/// The language the app speaks now, for what speaks outside its window (a push).
public enum PhoneLanguage {
    @MainActor public static var current: String { PhoneWords.current.language }
}
