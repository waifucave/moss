import Foundation

/// Which macOS it is, for the lists the person is sent to. From 27.3 control has a page of its own with a longer way.
public struct MacVersion: Comparable {
    public var major: Int
    public var minor: Int
    public init(_ major: Int, _ minor: Int) { self.major = major; self.minor = minor }
    public static func < (a: MacVersion, b: MacVersion) -> Bool { (a.major, a.minor) < (b.major, b.minor) }
    public static var here: MacVersion {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return MacVersion(v.majorVersion, v.minorVersion)
    }

    /// Control is given on the page "System & App Protection Override", with +, and macOS raises no question for it.
    public var overridePage: Bool { self >= MacVersion(27, 3) }
    public var screenList: String { "Screen & System Audio Recording" }
    public var controlList: String { overridePage ? "System & App Protection Override" : major >= 27 ? "Device Control and Data Access" : "Accessibility" }
}

/// What macOS gives the app now.
public struct GuideFacts: Equatable {
    public enum Control: String { case off, some, on }
    public var screen: Bool
    /// `some`: macOS says yes, and also that input can't be posted everywhere: it may be allowed for chosen apps only (27.3).
    public var control: Control
    /// macOS keeps an entry of a copy signed differently for the permission that is missing.
    public var older: Bool
    public init(screen: Bool = false, control: Control = .off, older: Bool = false) { self.screen = screen; self.control = control; self.older = older }
}

public enum GuideStep: Equatable { case screen, control, picture, done }

/// The order: the screen, then control, then one picture, which brings macOS's last question now and not at the first watch from elsewhere.
public struct Guide {
    public var facts = GuideFacts()
    /// The person wants to watch only: control is not asked for.
    public var watchOnly = false
    /// They keep control for chosen apps.
    public var someIsFine = false
    public var pictureTaken = false
    public init() {}

    public var step: GuideStep {
        if !facts.screen { return .screen }
        if !watchOnly && (facts.control == .off || (facts.control == .some && !someIsFine)) { return .control }
        return pictureTaken ? .done : .picture
    }
}

/// What the window says at a step. Short: the person reads it beside System Settings.
public struct GuideWords: Equatable {
    public var title: String
    public var lines: [String]
    /// For a list that doesn't have the app.
    public var hint: String?
    /// The app's icon can be dragged into the list.
    public var drag = false
    /// The app's place can be copied, for a file window.
    public var copy = false
    /// The button that goes on without the rest, if there is one.
    public var skip: String?

    public init(title: String, lines: [String], hint: String? = nil, drag: Bool = false, copy: Bool = false, skip: String? = nil) {
        self.title = title; self.lines = lines; self.hint = hint; self.drag = drag; self.copy = copy; self.skip = skip
    }

    public static func at(_ g: Guide, app: String, on v: MacVersion) -> GuideWords {
        let byHand = v.overridePage ? "Not in the list? Press + and choose \(app)." : "Not in the list? Drag this icon into it."
        let older = ["macOS remembers an older \(app). Select it in the list and press −.", v.overridePage ? "Then press + and choose \(app)." : "Then drag this icon into the list."]
        switch g.step {
        case .screen:
            if g.facts.older { return GuideWords(title: "1 of 2: watching", lines: older, drag: !v.overridePage, copy: v.overridePage) }
            return GuideWords(title: "1 of 2: watching", lines: ["Switch on \(app) in the list “\(v.screenList)”."], hint: byHand, drag: !v.overridePage, copy: v.overridePage)
        case .control:
            let title = "2 of 2: mouse and keyboard", skip = "Only watch"
            if g.facts.control == .some {
                return GuideWords(title: title, lines: ["\(app) may control only some apps.", "For the whole Mac, choose Override System Protections."], skip: "Keep it so")
            }
            if g.facts.older { return GuideWords(title: title, lines: older, drag: !v.overridePage, copy: v.overridePage, skip: skip) }
            if v.overridePage {
                return GuideWords(title: title, lines: ["Press + and choose \(app).", "Choose Override System Protections, not Choose Apps.", "macOS warns that it can then control everything. Press OK each time, then Allow."], copy: true, skip: skip)
            }
            return GuideWords(title: title, lines: ["Switch on \(app) in the list “\(v.controlList)”."], hint: byHand, drag: true, skip: skip)
        case .picture:
            return GuideWords(title: "One last question", lines: ["If macOS asks about recording the screen, choose Allow."])
        case .done:
            return GuideWords(title: "Done", lines: [g.watchOnly ? "This Mac can be watched." : "This Mac can be watched and controlled."])
        }
    }
}

/// The addresses of the two pages. An address macOS doesn't know opens System Settings, and the window names the list as well.
public enum GuidePages {
    public static func address(_ step: GuideStep) -> URL? {
        switch step {
        case .screen: return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        case .control: return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        default: return nil
        }
    }
}
