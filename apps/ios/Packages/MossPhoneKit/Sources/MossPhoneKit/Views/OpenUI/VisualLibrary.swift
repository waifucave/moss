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

    static let components: [any OpenUIComponentType.Type] = [VACard.self, VATextContent.self]

    static let groups: [OpenUIGroup] = [
        OpenUIGroup("Layout and text", [VACard.self, VATextContent.self]),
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
    static func drawable(_ code: String) -> Bool {
        guard code.utf16.count <= maxBlock, let parser else { return false }
        return verdict(parser.parse(LangText(code)))
    }

    /// The verdict on one parse: an entry, and no unknown component or failed parse.
    static func verdict(_ result: OpenUILang.ParseResult) -> Bool {
        if result.root == nil && result.rootExpression == nil { return false }
        return !result.meta.errors.contains { $0.code == .unknownComponent || $0.code == .parseFailed }
    }
}
