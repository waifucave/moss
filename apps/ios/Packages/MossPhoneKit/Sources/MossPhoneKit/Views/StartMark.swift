import SwiftUI

/// The app's own logo, from the masters in assets/brand (moss/app-icon.svg, moss-code/app-icon/app-icon.svg), in the
/// masters' 100 by 100 space. The cuts and the eyes are open: whatever is behind shows through them.
enum StartMark {
    static let size: CGFloat = 36
    static let gold = (red: 246.0 / 255, green: 162.0 / 255, blue: 23.0 / 255)

    private static let ball: CGPath = {
        let eyes = CGMutablePath()
        let place = CGAffineTransform(translationX: 42.9, y: 31).rotated(by: -6 * .pi / 180).scaledBy(x: 1.19, y: 1.19)
        eyes.addRoundedRect(in: CGRect(x: -15.5, y: -10, width: 10, height: 20), cornerWidth: 5, cornerHeight: 5, transform: place)
        eyes.addRoundedRect(in: CGRect(x: 6, y: -9, width: 9, height: 18), cornerWidth: 4.5, cornerHeight: 4.5, transform: place)
        return CGPath(ellipseIn: CGRect(x: 0, y: 0, width: 100, height: 100), transform: nil)
            .subtracting(line([(-3, 85), (103, 26)], width: 8)).subtracting(eyes)
    }()
    private static let gem: CGPath = polygon([(50, 0), (85, 14), (100, 50), (85, 86), (50, 100), (15, 86), (0, 50), (15, 14)])
        .subtracting(line([(-2, 51), (63, 47), (86, 10)], width: 7)).subtracting(line([(63, 47), (49, 103)], width: 7))

    static func path(_ app: PhoneApp) -> CGPath { app == .moss ? ball : gem }

    /// The logo in the icon's own gold, one point of the masters' space per unit of the context.
    static func drawGold(_ app: PhoneApp, in context: CGContext) {
        context.addPath(path(app))
        context.clip()
        func shine(_ stops: [(CGFloat, UInt32)], centre: CGPoint, radius: CGFloat) {
            let colours = stops.map { colour($0.1) } as CFArray
            guard let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colours, locations: stops.map(\.0)) else { return }
            context.drawRadialGradient(gradient, startCenter: centre, startRadius: 0, endCenter: centre, endRadius: radius, options: .drawsAfterEndLocation)
        }
        func face(_ path: CGPath, _ hex: UInt32, _ alpha: CGFloat) {
            context.addPath(path)
            context.setFillColor(colour(hex, alpha))
            context.fillPath()
        }
        if app == .moss {
            shine([(0, 0xDF8210), (0.58, 0xF6A217), (1, 0xFFCF55)], centre: CGPoint(x: 57, y: 38), radius: 61)
            let shade = CGMutablePath()
            shade.addLines(between: [CGPoint(x: 9, y: 78), CGPoint(x: 96, y: 30), CGPoint(x: 110, y: 110), CGPoint(x: 0, y: 110)])
            shade.closeSubpath()
            face(shade, 0xBD5600, 0.26)
        } else {
            shine([(0, 0xFFF1A0), (0.6, 0xFFC334), (1, 0xE5740E)], centre: CGPoint(x: 40, y: 3), radius: 96)
            face(polygon([(15, 14), (50, 0), (85, 14), (64, 47)]), 0xFFF7CC, 0.72)
            face(polygon([(64, 47), (85, 14), (100, 50), (85, 86)]), 0xFFF5C3, 0.36)
            face(polygon([(0, 50), (64, 47), (50, 100), (15, 86)]), 0xCE5700, 0.36)
        }
    }

    private static func colour(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
        CGColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: alpha)
    }
    private static func points(_ list: [(CGFloat, CGFloat)]) -> [CGPoint] { list.map { CGPoint(x: $0.0, y: $0.1) } }
    private static func polygon(_ list: [(CGFloat, CGFloat)]) -> CGPath {
        let path = CGMutablePath()
        path.addLines(between: points(list))
        path.closeSubpath()
        return path
    }
    private static func line(_ list: [(CGFloat, CGFloat)], width: CGFloat) -> CGPath {
        let path = CGMutablePath()
        path.addLines(between: points(list))
        return path.copy(strokingWithWidth: width, lineCap: .butt, lineJoin: .miter, miterLimit: 10)
    }
}

/// How strongly the grey shows: a slow rise and fall while the app is trying, dim and still when it can't connect.
enum StartLight {
    static let low = 0.11, high = 0.17, still = 0.15, leg = 1.4

    static func level(at time: TimeInterval) -> Double {
        let turn = (time / leg).truncatingRemainder(dividingBy: 2)
        return low + (high - low) * UnitCurve.easeInOut.value(at: turn < 1 ? turn : 2 - turn)
    }

    static func ink(dark: Bool) -> Color { Color(white: dark ? 0xED / 255.0 : 0x1F / 255.0) }
}

private struct StartShape: Shape {
    let app: PhoneApp
    func path(in rect: CGRect) -> Path {
        Path(StartMark.path(app)).applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: rect.width / 100, y: rect.height / 100))
    }
}

/// The grey logo alone. Its frames stop with reduced motion, in the background and while it rests.
struct StartMarkView: View {
    let app: PhoneApp
    var resting = false
    var since = Date.now
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        let still = reduced || Motion.stillForTests
        TimelineView(.animation(minimumInterval: 1 / 30, paused: still || resting || scenePhase != .active)) { tick in
            StartShape(app: app).fill(StartLight.ink(dark: scheme == .dark))
                .opacity(resting ? StartLight.low : still ? StartLight.still : StartLight.level(at: tick.date.timeIntervalSince(since)))
        }
        .frame(width: StartMark.size, height: StartMark.size)
        .animation(.easeOut(duration: 0.4), value: resting)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
