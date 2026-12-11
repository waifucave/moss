import OpenUI
import SwiftUI

// MOSS's OpenUI Lang components, drawn natively: the desktop's catalogue (plugins/moss/plugins/conversation/client/
// openui/catalog.ts) under the same names, with the same props in the same positional order, so a block a bot writes
// draws on the phone as on the desktop. Each type's `///` summary is the catalogue's description, word for word (it is
// what the spec carries); a prop carries no `///` comment (the catalogue gives its props none). Swift names are
// prefixed `VA` so they never clash with SwiftUI's own (Button, List, Table, Slider, Form).
//
// Everything the bot wrote is drawn as text: no HTML, no image, no colour of the bot's. Colours are the theme's.

// MARK: Layout and text

/// The box everything sits in: the root of every program.
@OpenUIName("Card")
@OpenUIComponent
struct VACard: View {
    var children: OpenUIChildren
    var body: some View {
        VStack(alignment: .leading, spacing: 12) { children }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(VisualTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(VisualTheme.hairline, lineWidth: 0.5))
    }
}

/// TextContent's sizes (the catalogue's enum, in its order).
enum VATextSize: String, OpenUIChoice {
    case small
    case `default`
    case large
}

/// A paragraph of plain text (no Markdown).
@OpenUIName("TextContent")
@OpenUIComponent
struct VATextContent: View {
    var text: String
    var size: VATextSize?
    var body: some View {
        Text(verbatim: text)
            .font(size == .small ? .footnote : size == .large ? .title3 : .body)
            .foregroundStyle(Color.primary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}
