import Foundation
import OpenUI
import OpenUILang

// The library OpenUI's renderer draws a reply's blocks with: the desktop catalogue's components (catalog.ts's
// COMPONENTS, in its order), its root and its three groups. The engine builds a bot's prompt from the desktop's
// catalogue; the phone only parses and draws, so the two must agree name for name (VisualSpecTests holds them to
// plugins/moss/plugins/conversation/openui-spec.json).
enum VisualLibrary {
    /// The fence tag of a block the phone draws (OpenUI's own; the desktop's FENCE_TAG).
    static let fenceTag = "openui-lang"

    /// The most source one block may hold (UTF-16 units, the desktop's MAX_BLOCK): a longer block shows as its code,
    /// and the parser never runs on it.
    static let maxBlock = 65_536

    /// catalog.ts's COMPONENTS, in its order.
    static let components: [any OpenUIComponentType.Type] = [
        VACard.self, VACardHeader.self, VATextContent.self, VACallout.self, VAStat.self, VASeparator.self, VAStack.self,
        VAList.self, VAListItem.self, VATable.self, VABarChart.self, VALineChart.self, VASeries.self,
        VAButton.self, VAButtons.self, VAForm.self, VAFormControl.self, VAInput.self, VATextArea.self, VASelect.self,
        VARadioGroup.self, VACheckBoxGroup.self, VAOption.self, VASlider.self,
    ]

    /// catalog.ts's GROUPS.
    static let groups: [OpenUIGroup] = [
        OpenUIGroup("Layout and text", [VACard.self, VACardHeader.self, VATextContent.self, VACallout.self, VAStat.self,
                                         VASeparator.self, VAStack.self]),
        OpenUIGroup("Lists, tables and charts", [VAList.self, VAListItem.self, VATable.self, VABarChart.self,
                                                  VALineChart.self, VASeries.self]),
        OpenUIGroup("Buttons and forms", [VAButton.self, VAButtons.self, VAForm.self, VAFormControl.self, VAInput.self,
                                           VATextArea.self, VASelect.self, VARadioGroup.self, VACheckBoxGroup.self,
                                           VAOption.self, VASlider.self]),
    ]

    /// The library, built once. A wrong definition would stop the app here: `validated()` is the same build that
    /// throws instead, for the tests.
    static let library = OpenUILibrary(root: VACard.self, components: components, componentGroups: groups)

    static func validated() throws -> OpenUILibrary {
        try OpenUILibrary.validated(root: VACard.self, components: components, componentGroups: groups)
    }

    /// The parser over the library's own spec, built once (nil only if OpenUI could not read its own spec).
    static let parser: OpenUILang.Library? = try? OpenUILang.Library(json: LangText(library.specJSON))

    /// Whether a whole block is a program this library can draw (the desktop's `drawable()`): not over `maxBlock`,
    /// it has an entry, and it names only components the library has. Anything else shows as the code it is.
    @MainActor static func drawable(_ code: String, coding: Bool = false) -> Bool {
        guard code.utf16.count <= maxBlock, let parser = coding ? CodeLibrary.parser : Self.parser else { return false }
        let key = (coding ? "code:" : "base:") + code
        if let known = verdicts[key] { return known }
        let verdict = verdict(parser.parse(LangText(code)))
        if verdicts.count >= 64 { verdicts.removeAll() }
        verdicts[key] = verdict
        return verdict
    }

    /// Verdicts already given, by block text (a conversation redraws its replies often; each block is parsed once).
    @MainActor private static var verdicts: [String: Bool] = [:]

    /// The verdict on one parse: an entry, and no unknown component or failed parse.
    static func verdict(_ result: OpenUILang.ParseResult) -> Bool {
        if result.root == nil && result.rootExpression == nil { return false }
        return !result.meta.errors.contains { $0.code == .unknownComponent || $0.code == .parseFailed }
    }
}

/// What a reply's interface would draw, for tests outside this package (the real-engine flow): read from the program
/// with the same parser and verdict the drawn block uses.
public enum VisualAnswers {
    /// The code of each top-level `openui-lang` block of `reply` that this phone draws (not shown as code).
    @MainActor public static func drawnBlocks(in reply: String) -> [String] {
        Markdown.segments(Markdown.blocks(reply)).compactMap { segment in
            if case .visual(let code, _) = segment, VisualLibrary.drawable(code) { return code }
            return nil
        }
    }

    /// The words of every Button and ListItem in a block's program, in order: what a press of each would send.
    @MainActor public static func pressLabels(in code: String) -> [String] {
        guard let parser = VisualLibrary.parser,
              let root = parser.parse(LangText(code)).evaluateRoot(OpenUILang.EvaluationContext()) else { return [] }
        var out: [String] = []
        func walk(_ value: OpenUIValue) {
            switch value.kind {
            case .element(let e): visit(e)
            case .array(let a): a.items.forEach(walk)
            case .object(let o): o.entries.forEach { walk($0.value) }
            default: break
            }
        }
        func visit(_ e: OpenUILang.ElementNode) {
            if e.typeName == "Button", let label = e.props["label"]?.stringValue { out.append(label) }
            if e.typeName == "ListItem", let title = e.props["title"]?.stringValue { out.append(title) }
            for (_, v) in e.props.entries { walk(v) }
        }
        visit(root)
        return out
    }
}
