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
public struct GuideFacts: Equatable, Sendable {
    public enum Control: String, Sendable { case off, some, on }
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
    /// An app of MOSS's that did a part of this before and is no longer used: its lines in the lists are the person's, so the window says once that they can go.
    public var before: String?
    public init() {}

    public var step: GuideStep {
        if !facts.screen { return .screen }
        if !watchOnly && (facts.control == .off || (facts.control == .some && !someIsFine)) { return .control }
        return pictureTaken ? .done : .picture
    }
}

/// The two permissions, by the names macOS uses in its log and in `tccutil`.
public enum GuidePermission: String, CaseIterable, Sendable {
    case screen, control
    public var service: String { self == .screen ? "kTCCServiceScreenCapture" : "kTCCServiceAccessibility" }
    public var resetName: String { self == .screen ? "ScreenCapture" : "Accessibility" }
}

/// What the guide does, one after the other.
public enum GuideAct: Equatable, Sendable {
    /// Takes out macOS's own entry for this app, made for an older copy: it gives nothing, and the person would have to find it and press −.
    case clear(GuidePermission)
    /// Asks macOS. It raises its question when it has no entry for the app.
    case ask(GuidePermission)
    /// Opens the list: macOS raises no question when it has asked before, nor for control from 27.3 on.
    case openList
    case picture
    case close
}

/// The guide's whole way, without a window: each reading of what macOS gives goes in, and what to do next comes out.
public struct GuideFlow {
    public var guide = Guide()
    private var entered: GuideStep?
    private var cleared: Set<GuidePermission> = []
    /// macOS was asked for these in an earlier guide.
    private var askedBefore: Set<GuidePermission>
    private let version: MacVersion

    public init(on v: MacVersion, askedBefore: Set<GuidePermission> = []) { version = v; self.askedBefore = askedBefore }

    /// `older`: the permissions whose entry macOS says it made for a copy signed differently.
    public mutating func read(_ facts: GuideFacts, older: Set<GuidePermission> = []) -> [GuideAct] {
        guide.facts = GuideFacts(screen: facts.screen, control: facts.control)
        let step = guide.step
        let first = entered != step
        entered = step
        switch step {
        case .screen: return acts(.screen, first: first, older: older.contains(.screen))
        case .control: return guide.facts.control == .some ? (first ? [.openList] : []) : acts(.control, first: first, older: older.contains(.control))
        case .picture: return first ? [.picture] : []
        case .done: return first ? [.close] : []
        }
    }

    private mutating func acts(_ p: GuidePermission, first: Bool, older: Bool) -> [GuideAct] {
        let asks: [GuideAct] = version.overridePage && p == .control ? [.ask(p), .openList] : [.ask(p)]
        if older && !cleared.contains(p) {
            cleared.insert(p)
            askedBefore.remove(p)
            return [.clear(p)] + asks
        }
        // The entry is still there after it was to be taken out: the person does it, and the window says how.
        if older { guide.facts.older = true }
        guard first else { return [] }
        return askedBefore.contains(p) && asks.count == 1 ? asks + [.openList] : asks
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
            return GuideWords(title: "Done", lines: [g.watchOnly ? "This Mac can be watched." : "This Mac can be watched and controlled."],
                              hint: g.before.map { "MOSS doesn't use \($0) any more. You can remove it from both lists." })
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
