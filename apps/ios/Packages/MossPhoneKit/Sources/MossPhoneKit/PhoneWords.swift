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
