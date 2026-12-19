import SwiftUI

/// The body-only fill in docs/bot-materials.md. The caller has already applied the pose.
struct FaceGlow: Sendable {
    let colors: [Int]
    let locations: [CGFloat] = [0, 0.58, 1]
    let center = CGPoint(x: 0.57, y: 0.38)
    let radius: CGFloat = 0.61

    init?(material: String?, fill: String) {
        guard material == "glow" else { return nil }
        let rgb: [Int]
        if fill.hasPrefix("#"), let v = Int(fill.dropFirst(), radix: 16) {
            rgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255]
        } else {
            rgb = fill.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
        }
        guard rgb.count == 3, let high = rgb.max(), let low = rgb.min() else { return nil }
        func packed(_ channels: [Int]) -> Int { channels.reduce(0) { ($0 << 8) | $1 } }
        let body = packed(rgb)
        if body == 0xF6A217 {
            colors = [0xDF8210, body, 0xFFCF55]
        } else {
            let warmth = Double(high - low) * 0.04
            let core = rgb.enumerated().map { i, v in Int((Double(v) * 0.88 + (i == 0 ? warmth : 0)).rounded()) }
            let rim = rgb.map { v in Int((Double(v) + Double(255 - v) * 0.35).rounded()) }
            colors = [packed(core), body, packed(rim)]
        }
    }

    func fill(_ body: Path, in context: GraphicsContext) {
        let box = body.boundingRect
        var c = context
        c.clip(to: body)
        c.translateBy(x: 500 - box.width / 2, y: box.minY)
        c.scaleBy(x: box.width, y: box.height)
        let stops = zip(colors, locations).map { v, at in
            let color = Color(.sRGB, red: Double(v >> 16) / 255, green: Double((v >> 8) & 255) / 255, blue: Double(v & 255) / 255)
            return Gradient.Stop(color: color, location: at)
        }
        c.fill(Path(CGRect(x: 0, y: 0, width: 1, height: 1)),
               with: .radialGradient(Gradient(stops: stops), center: center, startRadius: 0, endRadius: radius))
    }
}
