import SwiftUI
import UIKit

// Storage has its own namespace. A drawing such as Templates can use its natural name.
@MainActor private enum GlyphCache {
    static var outlines: [MossIcon: Path] = [:]
    static let templates = NSCache<NSString, UIImage>()
}

extension MossIcon {
    // The first button on screen shouldn't have to parse the whole editor library.
    @MainActor var outline: Path {
        if let ready = GlyphCache.outlines[self] { return ready }
        let drawing = (try? SVGPath.path(pathData)) ?? Path()
        GlyphCache.outlines[self] = drawing
        return drawing
    }
    var mirrored: Bool {
        switch self {
        case .sidebar, .arrowLeft, .chevronLeft, .chevronRight, .chevronsLeft, .reply: true
        default: false
        }
    }

    /// UIKit controls and system menus use a template so the same drawing follows the current tint.
    /// `zoom` draws it larger inside the same square, so a bar's button keeps its size; `weight` thickens its lines.
    @MainActor func template(side: CGFloat, scale: CGFloat? = nil, selectedTab: Bool = false, zoom: CGFloat = 1, weight: CGFloat = 1) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        if let scale { format.scale = scale }
        let key = "\(rawValue) / \(side) / \(format.scale) / \(selectedTab) / \(zoom) / \(weight)" as NSString
        if let ready = GlyphCache.templates.object(forKey: key) { return ready }
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { renderer in
            let context = renderer.cgContext
            context.translateBy(x: side * (1 - zoom) / 2, y: side * (1 - zoom) / 2)
            context.scaleBy(x: zoom * side / Self.gridSize, y: zoom * side / Self.gridSize)
            context.setLineWidth(Self.stroke * weight)
            context.setLineCap(.round)
            context.setLineJoin(.round)
            if selectedTab, let parts = tabLayers {
                for layer in parts {
                    context.setBlendMode(layer.erase ? .clear : .normal)
                    context.addPath(layer.path.cgPath)
                    context.drawPath(using: layer.fill ? .fillStroke : .stroke)
                }
            } else {
                context.addPath(outline.cgPath)
                // A pen wider than a dot leaves a hole in its middle.
                context.drawPath(using: self == .more && weight > 1 ? .fillStroke : .stroke)
            }
        }
        let tinted = image.withRenderingMode(.alwaysTemplate)
        let result = mirrored ? tinted.imageFlippedForRightToLeftLayoutDirection() : tinted
        GlyphCache.templates.setObject(result, forKey: key)
        return result
    }

    // The selection lens uses the same silhouette. Knock the small details out of the solid
    // template so that they show the lens behind it in either appearance.
    private var tabLayers: [(path: Path, erase: Bool, fill: Bool)]? {
        switch self {
        case .chat, .folder, .calendar, .monitor, .canvas, .home, .grid, .library, .plugin, .laptop, .memory, .agent: break
        default: return nil
        }
        return try? pathData.components(separatedBy: " M").enumerated().map { index, section in
            let path = try SVGPath.path(index == 0 ? section : "M" + section)
            let erase = switch self {
            case .calendar: index >= 3
            case .chat, .folder, .home, .memory: index > 0
            case .agent: index > 2
            default: false
            }
            return (path, erase, section.hasSuffix("Z") || self == .home || self == .laptop)
        }
    }
}

// Keep real Label and Button values in menus. UIKit extracts the template from the label's image.
extension Label where Title == Text, Icon == Image {
    @MainActor init(_ title: String, moss icon: MossIcon, size: CGFloat = 20) {
        let image = Image(uiImage: icon.template(side: size)).renderingMode(.template)
        self.init { Text(title) } icon: { image }
    }
    /// A bar's button in MOSS Code (`CodeMark`).
    @MainActor init(_ title: String, moss icon: MossIcon, mark: CodeMark) {
        let image = Image(uiImage: icon.template(side: CodeMark.barSide, zoom: mark.zoom, weight: mark.weight)).renderingMode(.template)
        self.init { Text(title) } icon: { image }
    }
}

/// How MOSS Code's bars and menus draw the shared icons: a back arrow and three dots as heavy as the title beside them, and a menu's
/// icons as tall as its words.
struct CodeMark {
    static let barSide: CGFloat = 20
    static let menuSide: CGFloat = 22
    let zoom: CGFloat
    let weight: CGFloat
    static let back = CodeMark(zoom: 1.42, weight: 1.2)
    static let more = CodeMark(zoom: 1.1, weight: 1.9)
}

/// What opens a menu of the system's from a bar. The picture alone, named for the screen reader: while a menu stands open over a `Label` with
/// a title, iOS keeps working on the button under it and the app never comes to rest.
struct BarMenuSign: View {
    let words: String
    let sign: MossIcon
    let mark: CodeMark
    var body: some View {
        Image(uiImage: sign.template(side: CodeMark.barSide, zoom: mark.zoom, weight: mark.weight)).renderingMode(.template)
            .frame(width: 32) // As wide as the other buttons of the bar.
            .accessibilityLabel(words)
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    @MainActor init(_ title: String, moss icon: MossIcon, role: ButtonRole? = nil, action: @escaping () -> Void) {
        self.init(role: role, action: action) { SwiftUI.Label(title, moss: icon) }
    }
    /// A row of one of MOSS Code's menus. A menu colours only the words of what can't be undone: the icon brings the same red.
    @MainActor init(_ title: String, menu icon: MossIcon, role: ButtonRole? = nil, action: @escaping () -> Void) {
        let drawn = icon.template(side: CodeMark.menuSide)
        let image = role == .destructive ? Image(uiImage: drawn.withTintColor(.systemRed, renderingMode: .alwaysOriginal)).renderingMode(.original)
            : Image(uiImage: drawn).renderingMode(.template)
        self.init(role: role, action: action) { SwiftUI.Label { Text(title) } icon: { image } }
    }
}

/// A square drawing at the surrounding text scale. The control owns its label and target.
struct MossGlyph: View {
    private let icon: MossIcon
    private let weight: CGFloat
    @ScaledMetric private var side: CGFloat

    init(_ icon: MossIcon, size: CGFloat = 20, relativeTo style: Font.TextStyle = .body, weight: CGFloat = 1) {
        self.icon = icon
        self.weight = weight
        self._side = ScaledMetric(wrappedValue: size, relativeTo: style)
    }

    var body: some View {
        let ratio = side / MossIcon.gridSize
        let drawing = icon.outline.applying(CGAffineTransform(scaleX: ratio, y: ratio))
        let pen = StrokeStyle(lineWidth: MossIcon.stroke * ratio * weight, lineCap: .round, lineJoin: .round)
        Group {
            if icon == .more && weight > 1 {
                // Each dot is one touch of a pen as wide as the dot: on glass a filled shape comes out dim, a line in the full colour.
                Path { dots in
                    for x in [4.35, 12, 19.65] {
                        dots.move(to: CGPoint(x: (x - 0.01) * ratio, y: 12 * ratio))
                        dots.addLine(to: CGPoint(x: (x + 0.01) * ratio, y: 12 * ratio))
                    }
                }
                .stroke(style: StrokeStyle(lineWidth: 1.5 * ratio + pen.lineWidth, lineCap: .round))
            } else {
                drawing.stroke(style: pen).background { if icon == .stop { drawing.fill() } }
            }
        }
        .frame(width: side, height: side)
        .flipsForRightToLeftLayoutDirection(icon.mirrored)
    }
}
