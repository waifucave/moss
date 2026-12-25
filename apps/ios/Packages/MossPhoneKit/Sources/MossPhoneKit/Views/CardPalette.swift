import SwiftUI
import UIKit

/// The colours a card may wear, by name: the desktop's card palette (plugins/moss/plugins/conversation/client/openui/palette.ts and
/// the card palette block of client/styles.css), value for value. The ten are the bots' face colours; each has one value for the
/// light theme and one for the dark. A name is the only way a card asks for a colour (an agent never gives a raw value), and an
/// unknown name is no name: the card keeps its default. The values live here and nowhere in `OpenUI/`: the views only ask.
/// `CardColoursTests` reads the desktop's stylesheet and holds all twenty values to it.
enum CardPalette {
    /// The bots' ten face colours, in the faces kit's own order (a fixed order is what the further series follow).
    static let names = ["gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris"]
    /// The bots' neutral colour, black in light mode and white in dark. A face brings it; an agent can't name it.
    static let neutral = "ink"

    private static let values: [String: (light: UInt32, dark: UInt32)] = [
        "gold": (0xA97715, 0xE5A72E),
        "coral": (0xEC421E, 0xF0694C),
        "sky": (0x1981E7, 0x4A9CEC),
        "mint": (0x2E906A, 0x3DBE8B),
        "violet": (0x8B68EE, 0x9A7BF0),
        "lagoon": (0x198E97, 0x1FB2BE),
        "lime": (0x708A27, 0xA2C73B),
        "orchid": (0xBE54CE, 0xC86FD6),
        "ember": (0xD15F0C, 0xF4893A),
        "iris": (0x5F70E2, 0x6878E4),
        neutral: (0x141414, 0xFAFAFA),
    ]

    /// A value as a colour name, or nil when it is none of the ten nor the neutral one.
    static func name(_ value: String?) -> String? {
        guard let n = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), names.contains(n) || n == neutral else { return nil }
        return n
    }

    /// The name's value as the stylesheet writes it, `#RRGGBB`.
    static func hex(_ name: String, dark: Bool) -> String {
        guard let v = values[name] else { return "" }
        return String(format: "#%06X", dark ? v.dark : v.light)
    }

    private static func rgb(_ value: UInt32) -> (r: CGFloat, g: CGFloat, b: CGFloat) {
        (CGFloat((value >> 16) & 0xFF) / 255, CGFloat((value >> 8) & 0xFF) / 255, CGFloat(value & 0xFF) / 255)
    }

    /// The name's colour in either theme. `step` 1 and 2 keep 76% and 54% of it, the rest the text's colour: a chart's bars and
    /// legend swatches step apart so that none depends on its hue alone (the desktop's `data-step`).
    static func uiColor(_ name: String, step: Int = 0) -> UIColor {
        let key = customPin(name) ?? name
        let custom = key.hasPrefix("#") ? UInt32(key.dropFirst(), radix: 16) : nil
        guard let v = values[key] ?? custom.map({ (light: $0, dark: $0) }) else { return .label }
        let keep: CGFloat = step == 1 ? 0.76 : step == 2 ? 0.54 : 1
        return UIColor { trait in
            let base = rgb(trait.userInterfaceStyle == .dark ? v.dark : v.light)
            guard keep < 1 else { return UIColor(red: base.r, green: base.g, blue: base.b, alpha: 1) }
            var tr: CGFloat = 0, tg: CGFloat = 0, tb: CGFloat = 0, ta: CGFloat = 0
            UIColor.label.resolvedColor(with: trait).getRed(&tr, green: &tg, blue: &tb, alpha: &ta)
            return UIColor(red: base.r * keep + tr * (1 - keep), green: base.g * keep + tg * (1 - keep), blue: base.b * keep + tb * (1 - keep), alpha: 1)
        }
    }

    static func color(_ name: String, step: Int = 0) -> Color { Color(uiColor: uiColor(name, step: step)) }

    /// Only a host face can supply a raw colour. VAColor stays a closed enum. One next to white or black is the neutral
    /// colour, by the faces kit's own rule (`neutralHex`).
    static func customPin(_ value: String?) -> String? {
        guard let pin = value?.trimmingCharacters(in: .whitespacesAndNewlines), pin.count == 7,
              pin.first == "#", pin.dropFirst().allSatisfy({ $0.isHexDigit }) else { return nil }
        let rgb = [1, 3, 5].compactMap { Int(pin.dropFirst($0).prefix(2), radix: 16) }
        return rgb.allSatisfy({ $0 >= 0xE0 }) || rgb.allSatisfy({ $0 <= 0x33 }) ? neutral : pin.uppercased()
    }

    /// The native controls resolve the same contrast in light and dark. Keep
    /// the pin intact on fills, adjust standalone text towards the label.
    enum Role { case fill, ink, text, figure }
    /// A switch's track. The system's knob is always white, so where the colour itself is white the track is a grey it shows on.
    static func track(_ name: String?) -> Color {
        guard name == nil || name == neutral else { return reply(name) }
        let light = name == nil ? UIColor.label : uiColor(neutral)
        return Color(uiColor: UIColor { ($0.userInterfaceStyle == .dark ? .systemGray : light).resolvedColor(with: $0) })
    }
    /// An answer that says yes on a permission card: the bot's own bright colour in both looks (the owner, 2026-12-24), a black bot's the look's own.
    static func answer(_ name: String?, _ role: Role = .fill) -> Color { reply(name.map { $0 != neutral && values[$0] != nil ? hex($0, dark: true) : $0 }, role) }
    static func reply(_ name: String?, _ role: Role = .fill, step: Int = 0) -> Color {
        guard let name else { return role == .ink ? Color(uiColor: .systemBackground) : .primary }
        let source = uiColor(name, step: step)
        return Color(uiColor: UIColor { traits in
            if traits.accessibilityContrast == .high {
                return role == .ink ? UIColor.systemBackground.resolvedColor(with: traits) : UIColor.label.resolvedColor(with: traits)
            }
            let fill = source.resolvedColor(with: traits)
            if role == .fill { return fill }
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, alpha: CGFloat = 0
            fill.getRed(&r, green: &g, blue: &b, alpha: &alpha)
            func linear(_ x: CGFloat) -> CGFloat { x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4) }
            let dark = traits.userInterfaceStyle == .dark
            let end: CGFloat = dark ? 1 : 0
            for i in 0...20 {
                let t = CGFloat(i) / 20
                let a = r + (end - r) * t, c = g + (end - g) * t, d = b + (end - b) * t
                let y = 0.2126 * linear(a) + 0.7152 * linear(c) + 0.0722 * linear(d)
                if role == .ink { return (y + 0.05) / 0.05 >= 1.05 / (y + 0.05) ? .black : .white }
                let ratio = dark ? (y + 0.05) / 0.05 : 1.05 / (y + 0.05)
                if ratio >= (role == .figure ? 3 : 4.5) { return UIColor(red: a, green: c, blue: d, alpha: 1) }
            }
            return UIColor.label.resolvedColor(with: traits)
        })
    }

    /// What a filled control's words wear on a named colour: black, as the desktop's stylesheet has it for all ten.
    static let ink = Color.black
    /// The same, with the neutral colour's: white on its black, black on its white.
    static func ink(on name: String) -> Color { name == neutral ? Color(uiColor: .systemBackground) : ink }

    /// The person's own bubble and Send in a bot's conversation: white on the bot's colour. Both themes take the light one's value, on which white
    /// reads the same for all ten (3.9 to 1 at least); the dark theme's are too pale for it. The neutral colour still flips.
    static func bubble(_ name: String) -> Color {
        guard name != neutral, let v = values[name] else { return color(name) }
        let c = rgb(v.light)
        return Color(red: c.r, green: c.g, blue: c.b)
    }
    static func bubbleInk(_ name: String) -> Color { name == neutral ? Color(uiColor: .systemBackground) : .white }

    /// The colour each series of a chart wears (the desktop's `seriesColours`).
    /// - With no accent (an agent's reply, which has no bot face), a series wears only the colour it picked; the others stay neutral.
    /// - With an accent, the first series (without a pick) wears it, and the rest take the next names in the fixed order,
    ///   skipping the accent and every name a series of this chart picked. When the names run out they begin again (still
    ///   skipping the accent): every series also has its own dash and shade, so none depends on its hue.
    /// `picks[i]` is what series `i` asked for.
    static func seriesColours(accent: String?, picks: [String?]) -> [String?] {
        guard let accent else { return picks }
        let taken = Set(picks.compactMap { $0 })
        let free = names.filter { $0 != accent && !taken.contains($0) }
        let cycle = names.filter { $0 != accent }
        var next = 0
        return picks.enumerated().map { i, pick in
            if let pick { return pick }
            if i == 0 { return accent }
            let name = free.isEmpty ? cycle[next % cycle.count] : free[next % free.count]
            next += 1
            return name
        }
    }

    /// Named palette only, for the bubble and rail. A visual reply can also carry a custom pin.
    @MainActor
    static func botAccent(name: String, face: BotFaceSpec?) -> String? {
        CardPalette.name(FaceEngine.shared.colorName(name: name, face: face))
    }
}
