import Foundation
import OpenUI

// The words a reply's interface draws itself, and how a value the bot wrote becomes words: ports of the desktop's
// client/openui/strings.ts and `words()` (components.tsx), so a phone shows and sends what the desktop does.

/// The interface's own words (strings.ts, verbatim). Everything else in a block is the bot's.
enum VisualStrings {
    /// The accessibility name of a drawn block.
    static let region = "Interface from the bot"
    static let noValue = "(none)"
    static let yes = "Yes"
    /// A Select's empty choice when the bot gave no placeholder.
    static let selectPlaceholder = "Choose\u{2026}"

    enum ChartKind { case bar, line }

    /// A chart's spoken summary: "Bar chart: Q1. Series: Sales, Costs; labels Jan, Feb."
    static func chart(_ kind: ChartKind, title: String?, series: [String], labels: [String]) -> String {
        let head = kind == .bar ? "Bar" : "Line"
        let titled = (title?.isEmpty ?? true) ? "" : ": \(title!)"
        let seriesWord = series.count == 1 ? "Series" : "Series:"
        return "\(head) chart\(titled). \(seriesWord) \(series.joined(separator: ", ")); labels \(labels.joined(separator: ", "))."
    }
}

/// A value as the words it shows (the desktop's `words()`): a string as it is; a finite number rounded to 12
/// significant digits, then written as JavaScript writes it ("3", never "3.0"; "48.3"); a boolean "true" / "false";
/// anything else (null, an array, a component) no words.
enum VisualWords {
    static func of(_ value: OpenUIValue?) -> String {
        guard let value else { return "" }
        if let s = value.stringValue { return s }
        if let n = value.numberValue { return number(n) }
        if let b = value.boolValue { return b ? "true" : "false" }
        return ""
    }

    static func number(_ x: Double) -> String {
        guard x.isFinite else { return "" }
        return OpenUIValue.number(rounded12(x)).displayString
    }

    /// JavaScript `Number(x.toPrecision(12))`. (A value exactly half-way at the 12th digit, which only a whole
    /// number of 13 or more digits ending in 5 can be, rounds to even here where JavaScript rounds up.)
    static func rounded12(_ x: Double) -> Double {
        guard x != 0 else { return 0 }
        return Double(String(format: "%.11e", x)) ?? x
    }
}
