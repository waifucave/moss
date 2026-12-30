import SwiftUI

/// The desktop material recipes in body coordinates. Cache the stops between colour changes.
struct FaceGlow: Sendable {
    enum Finish: String, Sendable { case glow, clay, glass, fold }
    let finish: Finish
    let colors: [Int]
    let locations: [CGFloat]
    let center: CGPoint
    let radius: CGFloat
    private let gradient: Gradient
    private let rim: Color?
    private let foldColors: [Color]
    /// The same as numbers, for a view that draws it by itself.
    private let opacity: [Double]
    private let rimTone: (color: Int, alpha: Double)?

    init?(material: String?, fill: String) {
        guard let finish = Finish(rawValue: material ?? "") else { return nil }
        self.finish = finish
        let rgb: [Int]
        if fill.hasPrefix("#"), let v = Int(fill.dropFirst(), radix: 16) {
            rgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255]
        } else {
            rgb = fill.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
        }
        guard rgb.count == 3, let high = rgb.max(), let low = rgb.min() else { return nil }
        func packed(_ channels: [Int]) -> Int { channels.reduce(0) { ($0 << 8) | $1 } }
        func tint(_ amount: Double) -> Int {
            packed(rgb.map { channel in
                let v = Double(channel)
                return Int((amount < 0 ? v * (1 + amount) : v + (255 - v) * amount).rounded())
            })
        }
        func color(_ v: Int, _ alpha: Double = 1) -> Color {
            Color(.sRGB, red: Double(v >> 16) / 255, green: Double((v >> 8) & 255) / 255,
                  blue: Double(v & 255) / 255, opacity: (alpha * 255).rounded() / 255)
        }
        let body = packed(rgb)
        center = finish == .clay ? CGPoint(x: 0.34, y: 0.23) : CGPoint(x: 0.57, y: 0.38)
        radius = finish == .clay ? 0.84 : 0.61
        var opacity: [Double] = []
        switch finish {
        case .glow:
            locations = [0, 0.58, 1]
            rimTone = nil
            if body == 0xF6A217 {
                colors = [0xDF8210, body, 0xFFCF55]
            } else {
                let warmth = Double(high - low) * 0.04
                let core = rgb.enumerated().map { i, v in Int((Double(v) * 0.88 + (i == 0 ? warmth : 0)).rounded()) }
                colors = [packed(core), body, tint(0.35)]
            }
        case .clay:
            locations = [0, 0.48, 0.78, 1]
            colors = [tint(0.39), body, tint(-0.17), tint(-0.43)]
            rimTone = (tint(-0.45), 0.26)
        case .glass:
            locations = [0, 0.08, 0.18, 0.29, 0.52, 0.69, 0.79, 0.87, 1]
            colors = [-0.24, 0.06, 0.68, 0.10, 0.27, -0.04, 0.49, -0.14, -0.36].map(tint)
            opacity = [1, 1, 0.95, 0.89, 0.74, 0.86, 0.91, 0.96, 1]
            rimTone = (tint(0.82), 0.94)
        case .fold:
            locations = []
            colors = [tint(0.12), tint(-0.27)]
            rimTone = nil
        }
        self.opacity = opacity
        rim = rimTone.map { color($0.color, $0.alpha) }
        let palette = colors.enumerated().map { i, v in color(v, opacity.isEmpty ? 1 : opacity[i]) }
        foldColors = finish == .fold ? palette : []
        gradient = Gradient(stops: zip(palette, locations).map { Gradient.Stop(color: $0.0, location: $0.1) })
    }

    private func tone(_ v: Int, _ alpha: Double = 1) -> CGColor {
        CGColor(srgbRed: Double(v >> 16) / 255, green: Double((v >> 8) & 255) / 255, blue: Double(v & 255) / 255, alpha: (alpha * 255).rounded() / 255)
    }
    /// Made once for a colour, and kept by who draws with it.
    var cgGradient: CGGradient? {
        guard !locations.isEmpty else { return nil }
        let tones = colors.enumerated().map { i, v in tone(v, opacity.isEmpty ? 1 : opacity[i]) }
        return CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: tones as CFArray, locations: locations)
    }
    /// The glass's bands drawn once, upright, a little past both ends. The system draws a turned gradient in steps, which show in bands as narrow as these;
    /// a turned picture of them is smooth.
    static let past = 0.02
    var cgBands: CGImage? {
        guard finish == .glass, let gradient = cgGradient else { return nil }
        let rows = 1040, inside = Double(rows) / (1 + 2 * Self.past)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let sheet = CGContext(data: nil, width: 8, height: rows, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let start = Self.past * inside
        sheet.drawLinearGradient(gradient, start: CGPoint(x: 0, y: start), end: CGPoint(x: 0, y: start + inside), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        return sheet.makeImage()
    }
    /// As `fill(_:in:)` below. The caller clips the body once.
    func fill(_ body: CGPath, gradient: CGGradient?, bands: CGImage?, in context: CGContext) {
        let box = body.boundingBoxOfPath
        context.saveGState()
        context.translateBy(x: box.minX, y: box.minY)
        context.scaleBy(x: box.width, y: box.height)
        let on: CGGradientDrawingOptions = [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        switch finish {
        case .glow, .clay:
            if let gradient { context.drawRadialGradient(gradient, startCenter: center, startRadius: 0, endCenter: center, endRadius: radius, options: on) }
        case .glass:
            if let bands {
                context.interpolationQuality = .high
                context.draw(bands, in: CGRect(x: -Self.past, y: -Self.past, width: 1 + 2 * Self.past, height: 1 + 2 * Self.past))
            }
        case .fold:
            context.setFillColor(tone(colors[0]))
            context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
            context.setFillColor(tone(colors[1]))
            context.addPath(Self.crease.cgPath)
            context.fillPath()
        }
        context.restoreGState()
        guard let rimTone else { return }
        context.addPath(body)
        context.setStrokeColor(tone(rimTone.color, rimTone.alpha))
        context.setLineWidth(box.width * 0.05)
        context.strokePath()
    }

    private static let crease: Path = {
        var path = Path()
        path.move(to: CGPoint(x: 0.2, y: 1))
        path.addLine(to: CGPoint(x: 1, y: 0.2))
        path.addLine(to: CGPoint(x: 1, y: 1))
        path.closeSubpath()
        return path
    }()

    /// The caller clips the body once, including the rim and the eyes.
    func fill(_ body: Path, in context: GraphicsContext) {
        let box = body.boundingRect
        var c = context
        c.translateBy(x: box.minX, y: box.minY)
        c.scaleBy(x: box.width, y: box.height)
        let unit = Path(CGRect(x: 0, y: 0, width: 1, height: 1))
        switch finish {
        case .glow, .clay:
            c.fill(unit, with: .radialGradient(gradient, center: center, startRadius: 0, endRadius: radius))
        case .glass:
            c.fill(unit, with: .linearGradient(gradient, startPoint: .zero, endPoint: CGPoint(x: 0, y: 1)))
        case .fold:
            c.fill(unit, with: .color(foldColors[0]))
            c.fill(Self.crease, with: .color(foldColors[1]))
        }
        if let rim { context.stroke(body, with: .color(rim), lineWidth: box.width * 0.05) }
    }
}
