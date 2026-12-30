import Foundation

/// Words as every search compares them, by the desktop's rules (`plain` of the plugin SDK, `plain-text.ts`), as Android's `SearchWords.kt`.
enum SearchWords {
    /// Small letters, accents off ("Cafe" finds "café"), wide and narrow letters alike ("２０２６" is "2026"), a run of spaces or lines as one space.
    /// A kana keeps its voiced mark: か is not が.
    static func plain(_ text: String) -> String {
        var letters = String.UnicodeScalarView(), spaced = false
        for s in text.decomposedStringWithCompatibilityMapping.unicodeScalars {
            if s.properties.isWhitespace {
                if !spaced { letters.append(" ") }
                spaced = true
                continue
            }
            switch s.properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark: if s.value != 0x3099, s.value != 0x309A { continue }
            default: break
            }
            spaced = false
            letters.append(s)
        }
        return String(letters).precomposedStringWithCanonicalMapping.lowercased()
    }

    private static let parts = try? NSRegularExpression(pattern: "「([^」]*)」?|『([^』]*)』?|(?<=^|[\\s」』])\"(.*?)(?:\"(?=\\s|$)|$)|[^\\s「『]+")
    /// What was typed, as the words that all have to be there. What stands between quotes is one word, spaces and all; while it is typed the closing
    /// one may still be missing. A quote inside a word (27") is a sign like any other; the Japanese 「…」 and 『…』 stand without spaces around them.
    static func typed(_ query: String) -> [String] {
        let text = plain(query).replacing(#/[“”„]/#, with: "\""), whole = text as NSString
        return (parts?.matches(in: text, range: NSRange(location: 0, length: whole.length)) ?? []).compactMap { found in
            let part = (1...3).map { found.range(at: $0) }.first { $0.location != NSNotFound } ?? found.range
            let word = whole.substring(with: part).trimmingCharacters(in: .whitespaces)
            return word.isEmpty ? nil : word
        }
    }

    static func fits(_ text: String, _ words: [String]) -> Bool { words.isEmpty || fits(plain: plain(text), words) }
    /// `plain`: the text as `plain(_:)` gave it.
    static func fits(plain: String, _ words: [String]) -> Bool { words.allSatisfy { plain.range(of: $0, options: .literal) != nil } }

    /// Where in the text as written the words stand together, else the first of them.
    static func place(of words: [String], in text: String) -> Range<String.Index>? {
        var letters: [Character] = [], at: [String.Index] = []
        for i in text.indices {
            let sign = text[i]
            for c in sign.isASCII && !sign.isWhitespace ? sign.lowercased() : plain(String(sign)) where c != " " || letters.last != " " {
                letters.append(c)
                at.append(i)
            }
        }
        func find(_ word: String) -> Range<Int>? {
            let w = Array(word)
            guard let first = w.first, letters.count >= w.count else { return nil }
            return (0...(letters.count - w.count)).first { letters[$0] == first && letters[$0..<($0 + w.count)].elementsEqual(w) }.map { $0..<($0 + w.count) }
        }
        let found = find(words.joined(separator: " ")) ?? words.compactMap(find).min { $0.lowerBound < $1.lowerBound }
        return found.map { at[$0.lowerBound]..<text.index(after: at[$0.upperBound - 1]) }
    }
}
