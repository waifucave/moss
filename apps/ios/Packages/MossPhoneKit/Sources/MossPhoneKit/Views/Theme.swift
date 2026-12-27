import SwiftUI

/// The plain theme of the desktop, on Apple's own components: neutral greys, no blue accent.
/// A form section's header in the readable grey (the system's own falls short of the contrast audit).
struct FormHeader: View {
    let title: String
    init(_ title: String) { self.title = title }
    var body: some View { Text(title).font(.footnote).foregroundStyle(Theme.subtle).accessibilityAddTraits(.isHeader).modifier(HeadingGround()) }
}

struct HeadingGround: ViewModifier {
    @Environment(\.headingStays) private var stays
    func body(content: Content) -> some View {
        content.background {
            if stays { GeometryReader { g in Color(uiColor: .systemBackground).frame(width: 2_000, height: g.size.height + 12).offset(x: -1_000, y: -6) }.accessibilityHidden(true) }
        }
    }
}

/// In a `PhoneList` a heading stays under the top bar while its rows go by: it brings the page's ground, or they would run through its letters.
private struct HeadingStaysKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues { var headingStays: Bool { get { self[HeadingStaysKey.self] } set { self[HeadingStaysKey.self] = newValue } } }

/// A button drawn in its own colours whether or not it is enabled (still disabled for touch and for VoiceOver, which
/// says dimmed): the plain style fades a disabled label to a grey that fails the contrast audit.
struct UndimmedButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// A sheet's button in its bar, on a ground of our own where the system's glass leaves its words too faint: quiet, or the
/// ink of Send for the main one once it can be pressed.
struct BarButtonStyle: ButtonStyle {
    var main = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body.weight(main ? .semibold : .medium)).lineLimit(1).fixedSize()
            .foregroundStyle(!enabled ? Theme.subtle : main ? Theme.userBubbleText : Color.primary)
            .padding(.horizontal, 16).frame(height: 44)
            .background(main && enabled ? Theme.inverse : Theme.quietButtonFill, in: Capsule()).contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

public enum Theme {
    /// A quiet button's opaque fill (a bordered button's own fill is see-through, and over a bar's material the audit
    /// can't read the label's contrast against it).
    public static let quietButtonFill = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.24, alpha: 1) : UIColor(white: 0.86, alpha: 1) })
    /// The person's bubble: black with white text (white with black text in dark mode), as the desktop draws it.
    public static let userBubble = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.93, alpha: 1) : UIColor(white: 0.07, alpha: 1) })
    public static let userBubbleText = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.07, alpha: 1) : .white })
    public static let botBubble = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 33.0 / 255, alpha: 1) : UIColor(red: 0xF0 / 255, green: 0xF0 / 255, blue: 0xF0 / 255, alpha: 1) })
    /// What stands on its own among the bubbles with a rim round it (a file, a link, a session, a place): the page's white on light, on
    /// dark a grey a step under the bubble's, as on the Mac.
    static let cardGround = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 26.0 / 255, alpha: 1) : .systemBackground })
    /// A file's sign and the square it stands on: the desktop's `--file-text` and `--file-bg`.
    static let fileInk = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1, green: 139 / 255, blue: 125 / 255, alpha: 1) : UIColor(red: 201 / 255, green: 56 / 255, blue: 42 / 255, alpha: 1) })
    static let fileGround = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1, green: 139 / 255, blue: 125 / 255, alpha: 0.14) : UIColor(red: 201 / 255, green: 56 / 255, blue: 42 / 255, alpha: 0.09) })
    /// "failed" in a coding session's line of finished tasks: the desktop's (its red, a fifth of it the quiet grey).
    static let failedWord = red(dark: UIColor(red: 204 / 255, green: 121 / 255, blue: 116 / 255, alpha: 1), light: UIColor(red: 182 / 255, green: 69 / 255, blue: 69 / 255, alpha: 1))
    /// A failed turn in a bot's chat.
    static let errorInk = red(dark: UIColor(red: 1, green: 166 / 255, blue: 158 / 255, alpha: 1), light: UIColor(red: 176 / 255, green: 32 / 255, blue: 24 / 255, alpha: 1))
    static let errorRim = red(dark: UIColor(red: 1, green: 69 / 255, blue: 58 / 255, alpha: 0.6), light: UIColor(red: 215 / 255, green: 38 / 255, blue: 28 / 255, alpha: 0.5))
    /// The same card in orange (`--warning-text`, `-rim`, `-bg`).
    static let warningInk = red(dark: UIColor(red: 1, green: 200 / 255, blue: 138 / 255, alpha: 1), light: UIColor(red: 143 / 255, green: 74 / 255, blue: 0, alpha: 1))
    static let warningRim = red(dark: UIColor(red: 1, green: 159 / 255, blue: 10 / 255, alpha: 0.55), light: UIColor(red: 217 / 255, green: 122 / 255, blue: 0, alpha: 0.55))
    static let warningGround = red(dark: UIColor(red: 1, green: 159 / 255, blue: 10 / 255, alpha: 0.12), light: UIColor(red: 230 / 255, green: 130 / 255, blue: 0, alpha: 0.09))
    static let errorGround = red(dark: UIColor(red: 1, green: 69 / 255, blue: 58 / 255, alpha: 0.13), light: UIColor(red: 215 / 255, green: 38 / 255, blue: 28 / 255, alpha: 0.07))
    private static func red(dark: UIColor, light: UIColor) -> Color { Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light }) }
    static let drawerRim = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.16) : UIColor(white: 0, alpha: 0.08) })
    static let panel = Color(uiColor: .systemBackground)
    /// MOSS's side panel: a touch greyer than the page, so the page lies on it like a card.
    static let drawer = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.075, alpha: 1) : UIColor(white: 0.965, alpha: 1) })
    public static let accent = Color.primary
    /// Neutral switch track when on: dark charcoal on light, mid-grey on dark so the white thumb keeps clear contrast without blue or green.
    public static let switchTint = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.45, alpha: 1) : UIColor(white: 0.15, alpha: 1) })
    /// The unread dot: ink (MOSS is plain neutral; only a bot's own face has colour).
    public static let unreadDot = Color.primary
    /// A link: the text colour, set apart by an underline (as on the desktop; MOSS has no blue).
    public static let link = Color.primary
    /// The inverse of the canvas: the Send, Stop and voice circles (black on light, near white on dark).
    public static let inverse = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.93, alpha: 1) : UIColor(white: 0.07, alpha: 1) })
    /// "Needs you": the dot.
    public static let waiting = Color(uiColor: .systemOrange)
    /// "Needs you" as text: an orange dark enough to read on white (5:1), the system's own on dark.
    public static let waitingText = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .systemOrange : UIColor(red: 0.70, green: 0.31, blue: 0, alpha: 1) })
    /// Behind white text (the bell's count): the same readable orange in both appearances.
    public static let waitingFill = Color(uiColor: UIColor(red: 0.70, green: 0.31, blue: 0, alpha: 1))
    /// Quiet text that still reads (labels, headers, times, small notes): a neutral grey past 4.5:1 on the canvas, the
    /// grouped background and the card, where the system's secondary falls short on the smaller sizes.
    public static let subtle = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.68, alpha: 1) : UIColor(white: 0.36, alpha: 1) })
    /// What stands under an answer in MOSS Code (copy, share, when it came): nearer the words than the quiet grey.
    static let answerMarks = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.8, alpha: 1) : UIColor(white: 0.36, alpha: 1) })
    /// A step's words while a light runs through them (`StepLight`): on dark they are white under a cover in the bubble's colour that
    /// makes them the quiet grey.
    static let stepUnderLight = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .white : UIColor(white: 0.36, alpha: 1) })
    static let stepCover: CGFloat = (1 - 0.68) / (1 - 33.0 / 255)
    /// The pill under the selected item of the tab bar: a neutral grey that reads on the canvas in light and dark.
    public static let barPill = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.22, alpha: 1) : UIColor(white: 0.925, alpha: 1) })
    /// A soft round button's fill.
    public static let softButton = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.17, alpha: 1) : UIColor(white: 0.955, alpha: 1) })
    public static let ink = Color(red: 0x1B / 255, green: 0x1D / 255, blue: 0x2B / 255)
    public static let paper = Color(red: 0xF6 / 255, green: 0xF4 / 255, blue: 0xEE / 255)

    public static func color(hex: String) -> Color {
        var s = hex; if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return .gray }
        return Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

// MARK: Time

private struct NowKey: EnvironmentKey { static let defaultValue: Int64? = nil }
public extension EnvironmentValues {
    /// Epoch milliseconds to count times from; `nil` means the real clock. The fake sets it so pictures stay still.
    var nowMs: Int64? {
        get { self[NowKey.self] }
        set { self[NowKey.self] = newValue }
    }
}

public enum TimeText {
    /// The list's stamp: the time today ("8:41 AM"), "Yesterday", the weekday, then the date.
    public static func stamp(at: Int64, now: Int64, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: Double(at) / 1000), today = Date(timeIntervalSince1970: Double(now) / 1000)
        if calendar.isDate(date, inSameDayAs: today) { return date.formatted(.dateTime.hour().minute().locale(PhoneWords.current.locale)) }
        if let y = calendar.date(byAdding: .day, value: -1, to: today), calendar.isDate(date, inSameDayAs: y) { return phoneText("Yesterday") }
        if now - at < 6 * 86_400_000 { return date.formatted(.dateTime.weekday(.wide).locale(PhoneWords.current.locale)) }
        return date.formatted(.dateTime.day().month(.abbreviated).locale(PhoneWords.current.locale))
    }
    static func chatDivider(at: Int64, now: Int64, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        let today = Date(timeIntervalSince1970: Double(now) / 1000)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: today), to: calendar.startOfDay(for: date))
        guard days.day == 0 || days.day == -1 else { return divider(at: at, now: now, calendar: calendar) }
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = PhoneWords.current.locale
        formatter.unitsStyle = .full
        formatter.dateTimeStyle = .named
        formatter.formattingContext = .beginningOfSentence
        return formatter.localizedString(from: days) + " " + date.formatted(.dateTime.hour().minute().locale(PhoneWords.current.locale))
    }

    /// The centred time above a run of messages: the time, with "Yesterday" or the date before it when not today.
    public static func divider(at: Int64, now: Int64, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: Double(at) / 1000), today = Date(timeIntervalSince1970: Double(now) / 1000)
        let t = date.formatted(.dateTime.hour().minute().locale(PhoneWords.current.locale))
        if calendar.isDate(date, inSameDayAs: today) { return t }
        return stamp(at: at, now: now, calendar: calendar) + " " + t
    }
    /// "now", "4 min", "3 h", "Yesterday", then the weekday, then the date.
    public static func short(at: Int64, now: Int64, calendar: Calendar = .current) -> String {
        let seconds = max(0, (now - at) / 1000)
        if seconds < 60 { return phoneText("Now") }
        if seconds < 3600 { return phoneText("{0} min", seconds / 60) }
        let date = Date(timeIntervalSince1970: Double(at) / 1000), today = Date(timeIntervalSince1970: Double(now) / 1000)
        if calendar.isDate(date, inSameDayAs: today) { return phoneText("{0} h", seconds / 3600) }
        if let y = calendar.date(byAdding: .day, value: -1, to: today), calendar.isDate(date, inSameDayAs: y) { return phoneText("Yesterday") }
        if seconds < 6 * 86400 { return date.formatted(.dateTime.weekday(.wide).locale(PhoneWords.current.locale)) }
        return date.formatted(.dateTime.day().month(.abbreviated).locale(PhoneWords.current.locale))
    }
}
