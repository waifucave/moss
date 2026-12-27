import Foundation

// The phone's own browser (Path A): the computer's bot drives a tab that lives ON the phone (a WKWebView), and the person
// watches that tab and taps it directly. The wire between the computer and this backend is lane B3e's (the engine opens a
// `browser.phone` link stream to the phone); everything here is the phone's side of it, against these types.

/// One of the phone's tabs.
public struct PhoneTab: Identifiable, Hashable, Sendable {
    public var id: String
    public var url: String
    public var title: String
    public var loading: Bool
    public var canGoBack: Bool
    public var canGoForward: Bool
    public init(id: String, url: String = "", title: String = "", loading: Bool = false, canGoBack: Bool = false, canGoForward: Bool = false) {
        self.id = id; self.url = url; self.title = title; self.loading = loading; self.canGoBack = canGoBack; self.canGoForward = canGoForward
    }
}

/// What the computer asks of a tab (`tab.command`).
public enum PhoneTabCommand: Sendable, Equatable {
    case navigate(url: String)
    case back
    case forward
    case reload
    /// A picture of the page as it is drawn.
    case screenshot(png: Bool = false, quality: Int? = nil)
    /// One of the nine DevTools methods the Browser tool uses (`Runtime.evaluate`, `Input.dispatchMouseEvent`, ...), its
    /// parameters as a JSON object. The phone carries them out with its own web view (`PhoneDevTools.swift`).
    case devtools(method: String, paramsJSON: String)
    /// The page's text and its interactive elements, each with a ref (`e12`) the other commands take.
    case read(maxText: Int?, maxElements: Int?)
    /// A click on an element (by ref) or at a point of the page (CSS pixels from the top left of the view).
    case click(ref: String?, x: Double?, y: Double?)
    /// Types into an element (by ref) or the focused one, optionally pressing return after.
    case type(ref: String?, text: String, submit: Bool)
    case key(String)
    /// Scrolls the page by (dx, dy) CSS pixels, or an element (by ref) into view.
    case scroll(ref: String?, dx: Double, dy: Double)
    /// Waits for a pause, a text on the page or a selector to match, at most `timeoutMs` (15 s at most).
    case wait(ms: Int?, text: String?, selector: String?, timeoutMs: Int?)

    /// What it is, with nothing of what it carries.
    var name: String {
        switch self {
        case .navigate: "navigate"
        case .back: "back"
        case .forward: "forward"
        case .reload: "reload"
        case .screenshot: "screenshot"
        case .devtools(let method, _): WebKitBrowserBackend.methods.contains(method) ? method : "a method it doesn't do"
        case .read: "read"
        case .click: "click"
        case .type: "type"
        case .key: "key"
        case .scroll: "scroll"
        case .wait: "wait"
        }
    }
}

/// What a command answered.
public enum PhoneTabResult: Sendable, Equatable {
    case ok
    case screenshot(data: Data, mime: String, width: Int, height: Int)
    /// A JSON value as text (a read's page, a click's label).
    case json(String)
}

/// What happens to a tab that the computer hears of (the tab events the phone sends).
public enum PhoneTabEvent: Sendable, Equatable {
    case changed(PhoneTab)
    case closed(id: String)
    /// The person began using the tab (true), or gave it back (false): the bot's commands wait while it is true.
    case held(id: String, Bool)
}

/// Why a command or an open failed, in words the bot is told.
public struct PhoneBrowserError: Error, Equatable, Sendable, CustomStringConvertible {
    public var code: String
    public var message: String
    public init(_ code: String, _ message: String) { self.code = code; self.message = message }
    public var description: String { message }
    public static let held = PhoneBrowserError("held", "The person is using this tab; try again when they give it back.")
    public static func noTab(_ id: String) -> PhoneBrowserError { .init("no_tab", "There is no tab \(id) on the phone.") }
    /// What a command that waited is told when its tab goes.
    static let closed = PhoneBrowserError("tab_closed", "The tab was closed before this was done.")
    /// The page was given up on.
    static let stuck = PhoneBrowserError("stuck", "The page in this tab stopped answering: a script of its own may be running without end. Close the tab, or open another one.")
}

/// The phone's tabs, as the computer drives them. `WebKitBrowserBackend` is the real one.
public protocol PhoneBrowserBackend: AnyObject, Sendable {
    /// `id` is the one the computer chose for the tab (the phone makes one when it names none).
    func openTab(id: String?, url: String?) async throws -> PhoneTab
    func listTabs() async -> [PhoneTab]
    func closeTab(id: String) async throws
    /// Runs a command; throws `PhoneBrowserError.held` while the person holds the tab.
    func run(_ command: PhoneTabCommand, in id: String) async throws -> PhoneTabResult
    /// The person starts using a tab (a touch on it) or gives it back; reported as `.held`.
    func setHeld(_ held: Bool, tab id: String) async
    func isHeld(tab id: String) async -> Bool
    /// The computer let go of these tabs (its stream ended): each is closed, except one the person is holding, which stays
    /// open as their own (its sheet goes on) until they close it (`closeIfAdopted`).
    func abandon(tabs ids: [String]) async
    /// The person left the sheet of a tab: closed when it is one the computer let go of and the person has now given back.
    func closeIfAdopted(tab id: String) async
    /// Tab changes and the hold, for the computer.
    func events() async -> AsyncStream<PhoneTabEvent>
}

/// The rules every backend applies, whatever the computer asks.
public enum PhoneBrowserRules {
    /// Only web pages: a bot is not handed the phone's files or a script URL.
    public static func allowed(url: String) -> Bool {
        guard let u = URL(string: url), let s = u.scheme?.lowercased(), s == "http" || s == "https", u.host?.isEmpty == false else { return false }
        return true
    }
    /// The autocomplete tokens of a secure field (a password, a one-time code, a card): the same list as the desktop's floor.
    public static let secureAutocomplete: Set<String> = ["current-password", "new-password", "one-time-code", "cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year"]
    /// A field a bot never types into: a password, or one whose autocomplete says it holds a secret.
    public static func isSecure(type: String?, autocomplete: String?) -> Bool {
        if type?.lowercased() == "password" { return true }
        return (autocomplete ?? "").lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).contains { secureAutocomplete.contains(String($0)) }
    }
}
