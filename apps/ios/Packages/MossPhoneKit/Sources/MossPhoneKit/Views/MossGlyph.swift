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
    @MainActor func template(side: CGFloat, scale: CGFloat? = nil) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        if let scale { format.scale = scale }
        let key = "\(rawValue) / \(side) / \(format.scale)" as NSString
        if let ready = GlyphCache.templates.object(forKey: key) { return ready }
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { renderer in
            let context = renderer.cgContext
            context.scaleBy(x: side / Self.gridSize, y: side / Self.gridSize)
            context.setLineWidth(Self.stroke)
            context.setLineCap(.round)
            context.setLineJoin(.round)
            context.addPath(outline.cgPath)
            context.strokePath()
        }
        let tinted = image.withRenderingMode(.alwaysTemplate)
        let result = mirrored ? tinted.imageFlippedForRightToLeftLayoutDirection() : tinted
        GlyphCache.templates.setObject(result, forKey: key)
        return result
    }
}

// Keep real Label and Button values in menus. UIKit extracts the template from the label's image.
extension Label where Title == Text, Icon == Image {
    @MainActor init(_ title: String, moss icon: MossIcon, size: CGFloat = 20) {
        let image = Image(uiImage: icon.template(side: size)).renderingMode(.template)
        self.init { Text(title) } icon: { image }
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    @MainActor init(_ title: String, moss icon: MossIcon, role: ButtonRole? = nil, action: @escaping () -> Void) {
        self.init(role: role, action: action) { SwiftUI.Label(title, moss: icon) }
    }
}

extension Menu where Label == SwiftUI.Label<Text, Image> {
    @MainActor init(_ title: String, moss icon: MossIcon, @ViewBuilder content: () -> Content) {
        self.init(content: content) { SwiftUI.Label(title, moss: icon) }
    }
}

/// A square drawing at the surrounding text scale. The control owns its label and target.
struct MossGlyph: View {
    private let icon: MossIcon
    @ScaledMetric private var side: CGFloat

    init(_ icon: MossIcon, size: CGFloat = 20, relativeTo style: Font.TextStyle = .body) {
        self.icon = icon
        self._side = ScaledMetric(wrappedValue: size, relativeTo: style)
    }

    var body: some View {
        let ratio = side / MossIcon.gridSize
        let drawing = icon.outline.applying(CGAffineTransform(scaleX: ratio, y: ratio))
        drawing.stroke(style: StrokeStyle(lineWidth: MossIcon.stroke * ratio, lineCap: .round, lineJoin: .round))
            .background { if icon == .stop { drawing.fill() } }
            .frame(width: side, height: side)
            .flipsForRightToLeftLayoutDirection(icon.mirrored)
    }
}
