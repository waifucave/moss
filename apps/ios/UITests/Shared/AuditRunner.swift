import CryptoKit
import XCTest
import UIKit

/// Runs Apple's accessibility audit on every screen of an app, at the default text size and at the largest accessibility
/// size, and prints each element's spoken label (what VoiceOver reads). Headless on a simulator.
@MainActor
enum AuditRunner {
    /// iOS's own name for its largest text size. A name it doesn't know is passed over without a word, and the app stays at the usual size.
    static let largest = "UICTContentSizeCategoryAccessibilityXXXL"
    static let screensByApp: [String: [(String, [String])]] = [
        "com.waifucave.moss.ios": [
            ("home", ["-screen", "home"]), ("rail", ["-screen", "home", "-rail", "-scenario", "threeHosts"]), ("composer", ["-screen", "conversation", "-draft", "A short note"]), ("conversation", ["-screen", "conversation", "-scenario", "midTurn"]),
            ("cards", ["-screen", "cards"]), ("pairScan", ["-screen", "pairScan"]), ("pairWords", ["-screen", "pairWords"]),
            ("settings", ["-screen", "settings"]), ("settingsPhone", ["-screen", "settings", "-settingsTab", "phone"]), ("settingsDevices", ["-screen", "settings", "-settingsTab", "devices"]), ("unreachable", ["-screen", "home", "-scenario", "unreachable"]),
            ("empty", ["-screen", "home", "-scenario", "empty"]), ("cardStates", ["-screen", "cards", "-scenario", "cardStates"]), ("providerConsent", ["-screen", "cards", "-scenario", "providerConsent"]), ("manyPaths", ["-screen", "cards", "-scenario", "manyPaths"]),
            ("sendFails", ["-screen", "conversation", "-scenario", "sendFails"]),
            // With a draft, as the composer's own audit: over an empty composer at rest the system's audit doesn't finish ("Audit failed to
            // complete in time"), whatever the conversation holds (visualReply below is one).
            ("startAgent", ["-screen", "conversation", "-scenario", "startAgent", "-draft", "A short note"]), ("inventedCard", ["-screen", "conversation", "-scenario", "inventedCard", "-draft", "A short note"]),
            ("appAccess", ["-screen", "conversation", "-scenario", "appAccess", "-moreOptions", "-draft", "A short note"]),
            ("warnings", ["-screen", "conversation", "-scenario", "warnings", "-draft", "A short note"]), ("warningsDark", ["-screen", "conversation", "-scenario", "warnings", "-draft", "A short note", "-dark"]), ("settingsApps", ["-screen", "settings", "-settingsTab", "opensky"]), ("settingsAppsDark", ["-screen", "settings", "-settingsTab", "opensky", "-dark"]), ("routines", ["-screen", "conversation", "-open", "alpha", "-settingsTab", "routines"]),
            ("routineEdit", ["-screen", "conversation", "-open", "alpha", "-settingsTab", "routine-edit"]),
            ("visualReply", ["-screen", "conversation", "-scenario", "visualReply"]),
            ("choices", ["-screen", "conversation", "-scenario", "quiet", "-open", "alpha", "-settingsTab", "basic-choices-long"]),
        ],
        "com.waifucave.moss.code.ios": [
            ("sessions", ["-screen", "sessions"]), ("composer", ["-screen", "session", "-draft", "A short note"]), ("session", ["-screen", "session"]), ("cards", ["-screen", "cards"]),
            ("pairScan", ["-screen", "pairScan"]), ("pairWords", ["-screen", "pairWords"]), ("settings", ["-screen", "settings"]), ("settingsPhone", ["-screen", "settings", "-settingsTab", "phone"]), ("settingsDevices", ["-screen", "settings", "-settingsTab", "devices"]),
            ("newSession", ["-screen", "newSession"]), ("longQuestion", ["-screen", "session", "-open", "c5"]), ("unreachable", ["-screen", "sessions", "-scenario", "unreachable"]),
            ("empty", ["-screen", "sessions", "-scenario", "empty"]),
            ("visualReply", ["-screen", "session", "-scenario", "visualReply"]),
        ],
    ]

    /// Only the exact elements and text checks verified in the pictures below, with their measured room in points.
    static func knownTextReason(app: String, screen: String, size: String?, check: XCUIAccessibilityAuditType,
                                element: XCUIElementSnapshot?) -> String? {
        // Run 52278833549, code-new-session-largest-{light,dark}.png. The segmented control
        // has no visible title at ordinary sizes. At AX5 the system list row shows Effort
        // and Medium in full on two body lines, measured together at 184 x 125.67 points.
        if app == "com.waifucave.moss.code.ios", screen == "newSession", size == largest,
           let e = element, e.elementType == .staticText, e.identifier.isEmpty, e.label == "Effort",
           e.frame.width >= 184, e.frame.height >= 125 {
            if check == .textClipped { return "The list row has a whole line each for Effort and Medium." }
            if check == .dynamicType { return "The segmented choices become a two-line list row in the largest body font." }
        }
        // Over a watched page the audit counts clipped texts it can name no element for: neither while it runs nor after. What can be read is whole: the
        // sheet's texts in run 52817517098 (audit-pageSize-*), the page's in 52798053881 (audit-pageAsAPhones-*) and, further down, where the audit of
        // 52817517098 scrolled them into view.
        if app == "com.waifucave.moss.code.ios", ["pageSize", "pageSize-dark", "pageAsAPhones"].contains(screen), check == .textClipped, element == nil {
            return "No element: a text that is not in what a person can reach on the screen."
        }
        // iOS 27 reports the sheet's labels as clipped while it changes detents. Both sizes in
        // run 52203768845 (audit-text-com.waifucave.moss.ios-unreachable-*) show all four complete.
        guard app == "com.waifucave.moss.ios", screen == "unreachable", check == .textClipped,
              size == nil || size == largest, let e = element, e.identifier.isEmpty else { return nil }
        let large = size == largest
        switch (e.elementType, e.label) {
        case (.staticText, "Can’t reach Studio") where e.frame.height >= (large ? 125 : 23):
            return "The complete heading wraps to two lines at the largest size."
        case (.staticText, "Open MOSS on Studio and check that it’s online.") where e.frame.height >= (large ? 167 : 17):
            return "The complete instruction wraps to three lines at the largest size."
        case (.button, "Try again") where e.frame.height >= (large ? 60 : 46):
            return "Both words fit on one line inside the growing button."
        case (.staticText, "Switch environment") where e.frame.height >= (large ? 120 : 19):
            return "The menu grows to two lines with a whole word on each."
        default: return nil
        }
    }

    /// The audit names an element by the first line of its spoken label.
    static func firstLine(_ label: String?) -> String {
        guard let label else { return "-" }
        let line = String(label.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
        return line.replacingOccurrences(of: "\u{202F}", with: " ").replacingOccurrences(of: "\u{00A0}", with: " ")
    }

    /// Waits until the screen has stopped moving: every element's frame (so a scroll view's content and visible rect too)
    /// the same in consecutive snapshots across half a second, as the cards' settled rule asks, within a 15 s deadline.
    /// Past the deadline it says so and the audit goes ahead.
    static func settle(_ app: XCUIApplication, name: String, size: String?) {
        func frames() -> [CGRect] {
            guard let root = try? app.snapshot() else { return [] }
            var out: [CGRect] = []
            var stack: [XCUIElementSnapshot] = [root]
            while let s = stack.popLast() { out.append(s.frame); stack.append(contentsOf: s.children) }
            return out
        }
        let deadline = Date().addingTimeInterval(15)
        var last = frames()
        var steady = 0
        while Date() < deadline {
            Thread.sleep(forTimeInterval: 0.25)
            let now = frames()
            steady = (!now.isEmpty && now == last) ? steady + 1 : 0
            last = now
            if steady >= 2 { return }
        }
        print("AUDIT UNSETTLED \(name) \(size ?? "default"): still moving after 15 s, audited as it is")
    }

    /// A failed contrast's evidence, kept in the result bundle: the whole screen (the bars and whatever is behind the
    /// element) and the element's own crop, with what the audit says it is, so the cause can be read, not guessed.
    static func keepPicture(of issue: XCUIAccessibilityAuditIssue, element: XCUIElementSnapshot?, image: UIImage,
                            screen: String, size: String?, in test: XCTestCase) {
        let tag = "\(screen) \(size ?? "default") \(firstLine(element?.label))"
        guard let e = element, !e.frame.isEmpty else { return }
        print("IW AUDIT ELEMENT \(tag): type \(e.elementType.rawValue) id '\(e.identifier)' frame \(e.frame) :: \(issue.detailedDescription)")
        let rect = e.frame.applying(CGAffineTransform(scaleX: image.scale, y: image.scale)).integral
        if let cg = image.cgImage?.cropping(to: rect) {
            let crop = XCTAttachment(image: UIImage(cgImage: cg))
            crop.name = "contrast \(tag) (element)"; crop.lifetime = .keepAlways
            test.add(crop)
        }
    }

    /// The screen as it stands when a contrast fails twice, small, in the picture flow's log format, so the cause can be seen
    /// from the log alone.
    static func printScreen(_ name: String, header: CGRect?) {
        let image = XCUIScreen.main.screenshot().image
        guard image.size.width > 0 else { return }
        let size = CGSize(width: 603, height: (image.size.height * 603 / image.size.width).rounded())
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.7) { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        print("IW audit screen \(name): \(image.size.width) points wide, header \(header.map { "\($0)" } ?? "none")")
        printPicture(name, data)
    }
    /// A part of the screen in the log, as sharp as it was drawn.
    static func printPart(_ name: String, _ part: CGRect, of image: UIImage) {
        let s = image.scale
        guard let cut = image.cgImage?.cropping(to: CGRect(x: part.minX * s, y: part.minY * s, width: part.width * s, height: part.height * s)),
              let data = UIImage(cgImage: cut).jpegData(compressionQuality: 0.8) else { return }
        printPicture(name, data)
    }
    /// A small picture in the log, in the picture flow's format: a green run keeps nothing else.
    static func printPicture(_ name: String, _ data: Data) {
        print("IW @@BEGIN test audit-\(name).jpg \(data.count) \(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())")
        let text = Array(data.base64EncodedString())
        for i in stride(from: 0, to: text.count, by: 300) { print("IW @@D \(String(text[i..<min(i + 300, text.count)]))") }
        print("IW @@END audit-\(name).jpg")
    }

    static func descendants(_ root: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        var stack = root.children
        var nodes: [XCUIElementSnapshot] = []
        while let node = stack.popLast() {
            nodes.append(node)
            stack.append(contentsOf: node.children)
        }
        return nodes
    }

    /// Conversation text scrolled under a bar is half-covered by design. On a conversation screen (it has the composer's
    /// bar, `chrome-composer`), a failed contrast is report-only when the element is the conversation's CONTENT and its
    /// frame overlaps the header's (the system navigation bar, which SwiftUI can't name) or the composer bar's frame by a
    /// non-zero area. A bar's own elements are never exempt, nor is an element that only touches a bar's edge. Returns
    /// the bar it is under, or nil.
    static func underChrome(_ element: XCUIElementSnapshot?, in nodes: [XCUIElementSnapshot]) -> String? {
        guard let e = element else { return nil }
        guard let composer = nodes.first(where: { $0.identifier == "chrome-composer" }) else { return nil }
        // A card over the page stands over its message field too.
        if let card = nodes.first(where: { $0.identifier == "start-card" }), descendants(card).contains(where: { same($0, e) && $0.frame == e.frame }) { return nil }
        let header = nodes.first { headerSoftEdge[$0.identifier] != nil } ?? nodes.first { $0.elementType == .navigationBar }
        let frame = e.frame, label = e.label, type = e.elementType
        func isOwn(_ bar: XCUIElementSnapshot) -> Bool {
            descendants(bar).contains { own in
                if own.elementType == type && own.frame == frame && own.label == label { return true }
                // A header that is read as one element (a session's title with its computer and folder) keeps the texts inside
                // it from the tree, but the audit names them: one is the header's own when it lies in that element and the
                // element says its words.
                let said = words(own.label + " " + ((own.value as? String) ?? "")), these = words(label)
                return !these.isEmpty && own.frame.contains(frame) && these.isSubset(of: said)
            }
        }
        func overlaps(_ r: CGRect) -> Bool {
            let o = frame.intersection(r)
            return !o.isNull && o.width > 0 && o.height > 0
        }
        for (name, candidate) in [("header", header), ("composer", Optional(composer))] {
            guard let bar = candidate else { continue }
            // The composer's chrome is its bar's frame plus the system's fade above it (across the screen's width);
            // the header gets no band.
            var fade = name == "composer" ? composerFadeBand(above: bar.frame) : CGRect.null
            // iOS 27's top bar has a hard edge at its bottom, and the status bar's zone above it is part of the same
            // chrome: content scrolled up there is under it too. The region is everything from the screen's top to the
            // bar's bottom edge; the numbers are printed so the measurement can be read from the log.
            if name == "header" {
                // The soft edge below the bar is part of it, as the composer's fade is.
                let softEdge = headerSoftEdge[bar.identifier] ?? 0
                fade = CGRect(x: -10_000, y: -10_000, width: 20_000, height: 10_000 + bar.frame.maxY + softEdge)
                if overlaps(fade) && !overlaps(bar.frame) { print("AUDIT HEADER REGION bar frame \(bar.frame); element frame \(frame): above the bar, in the zone from the screen's top to the bar's bottom edge") }
            }
            guard overlaps(bar.frame) || overlaps(fade) else { continue }
            if isOwn(bar) { return nil }
            return overlaps(bar.frame) ? name : (name == "header" ? "header" : "composer fade")
        }
        return nil
    }

    static func words(_ text: String) -> Set<String> {
        Set(text.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init))
    }

    /// The conversation's own headers, by their names, and how far below its frame each one blurs and fades what passes under it.
    /// `session-top` is measured on iOS 27: of two equal words in one list, the one under the edge differs from the clear one
    /// down to 36 points below this frame and not a pixel further, in light and dark (12 are the header's own room under its
    /// buttons, which the frame leaves out, and 24 the system's edge).
    static let headerSoftEdge: [String: CGFloat] = ["bot-top": 28, "session-top": 36]

    /// The height of the soft fade the system draws above the composer's bar: the conversation's
    /// `.scrollEdgeEffectStyle(.soft, for: .bottom)`. Measured once, not read (the system exposes no value): in the
    /// audit's own screenshots on the iOS 26.5 simulator (the CI image's then; iOS 27 re-measured by the audits), at the default and the largest text size alike, the
    /// content under it first changes 38.33 points above the bar's top edge (a card's border column; the plain
    /// background visibly dims from 19 points). Re-measure it if the effect changes; AUDIT NEAR FADE says when a
    /// failing element sits just above this band.
    static let composerFadeHeight: CGFloat = 38

    static func composerFadeBand(above bar: CGRect) -> CGRect {
        CGRect(x: -10_000, y: bar.minY - composerFadeHeight, width: 20_000, height: composerFadeHeight)
    }

    /// A failing element on a conversation screen whose frame lies within twice the fade's height above the composer's
    /// bar but outside the band: printed, so a changed effect is noticed rather than failing or passing silently.
    static func nearFade(_ element: XCUIElementSnapshot?, in nodes: [XCUIElementSnapshot]) -> Bool {
        guard let e = element, let composer = nodes.first(where: { $0.identifier == "chrome-composer" }) else { return false }
        let top = composer.frame.minY
        let near = CGRect(x: -10_000, y: top - 2 * composerFadeHeight, width: 20_000, height: composerFadeHeight)
        let o = e.frame.intersection(near)
        return !o.isNull && o.width > 0 && o.height > 0
    }

    /// A box that scrolls and cuts a text off, as it stands on the screen, with the boxes that scroll inside it.
    struct ScrollingBox { let frame: CGRect; let inner: [CGRect] }
    private static let scrolls: Set<XCUIElement.ElementType> = [.scrollView, .table, .collectionView]

    /// One element is another a scroll later: what it says and is, and its size.
    static func same(_ a: XCUIElementSnapshot, _ b: XCUIElementSnapshot) -> Bool {
        a.elementType == b.elementType && a.label == b.label && a.identifier == b.identifier
            && abs(a.frame.width - b.frame.width) < 1 && abs(a.frame.height - b.frame.height) < 1
    }

    /// The element in this picture of the screen, with everything it stands in; of several alike, the one nearest to where it was.
    static func find(_ element: XCUIElementSnapshot, near place: CGRect? = nil, in root: XCUIElementSnapshot) -> (element: XCUIElementSnapshot, within: [XCUIElementSnapshot])? {
        let was = place ?? element.frame
        var best: (XCUIElementSnapshot, [XCUIElementSnapshot])?, near = CGFloat.infinity
        var stack: [(XCUIElementSnapshot, [XCUIElementSnapshot])] = [(root, [])]
        while let (node, within) = stack.popLast() {
            if same(node, element) {
                let away = abs(node.frame.midX - was.midX) + abs(node.frame.midY - was.midY)
                if away < near { near = away; best = (node, within) }
            }
            for child in node.children { stack.append((child, within + [node])) }
        }
        return best.map { (element: $0.0, within: $0.1) }
    }

    /// The innermost scrolling box an element stands in and isn't wholly in view in; nil when it is wholly in view, or in none.
    static func boxCutting(_ element: XCUIElementSnapshot, within: [XCUIElementSnapshot]) -> ScrollingBox? {
        guard let box = within.last(where: { scrolls.contains($0.elementType) && !$0.frame.insetBy(dx: -1, dy: -1).contains(element.frame) }) else { return nil }
        return ScrollingBox(frame: box.frame, inner: descendants(box).filter { scrolls.contains($0.elementType) }.map(\.frame))
    }

    /// How far below the system's top bar its soft edge reaches over a list, measured on iOS 27 at the default size: of a word that began 1 point below
    /// the bar, the letters' darkest line goes from 60 at 18 points to full black at 30. It can be read there, but the audit takes its pale tops for its colour.
    static let topBarSoftEdge: CGFloat = 30

    /// What the system's search field at a page's foot lies over: its glass is wider than the field that is read, 12 points up, with the soft edge of every
    /// bar at the foot above that, and everything below it to the screen's end shows through too.
    static func footOf(_ field: XCUIElementSnapshot) -> CGRect {
        CGRect(x: -10_000, y: field.frame.minY - 12 - composerFadeHeight, width: 20_000, height: 10_000)
    }

    /// The box to scroll for an element that isn't in plain view: the one that cuts it off, or the page's own when it lies behind the tabs, the top bar or
    /// a search field at the foot.
    static func hiding(_ element: XCUIElementSnapshot, within: [XCUIElementSnapshot], under bars: [XCUIElementSnapshot]) -> ScrollingBox? {
        if let box = boxCutting(element, within: within) { return box }
        // (The clock's zone over a page's bar is under the same bar, as in `underChrome`.)
        guard bars.contains(where: { bar in
            let over = bar.elementType == .searchField ? footOf(bar) : bar.elementType == .keyboard ? wholeKeys(bar) : bar.elementType == .navigationBar ? CGRect(x: bar.frame.minX, y: min(0, bar.frame.minY), width: bar.frame.width, height: bar.frame.maxY - min(0, bar.frame.minY) + topBarSoftEdge) : bar.frame
            return (bar.identifier == "phone-tabs" || bar.elementType == .navigationBar || bar.elementType == .keyboard || bar.elementType == .searchField) && over.intersects(element.frame) && !within.contains { $0.identifier == bar.identifier && $0.frame == bar.frame }
        }),
              let box = within.first(where: { scrolls.contains($0.elementType) }) else { return nil }
        return ScrollingBox(frame: box.frame, inner: descendants(box).filter { scrolls.contains($0.elementType) }.map(\.frame))
    }

    /// The part of a box that no bar lies over: what is brought there can be read. (A bar the box itself stands in lies over nothing of it.)
    static func openPart(of box: CGRect, under bars: [XCUIElementSnapshot]) -> CGRect {
        var low = box.minY, high = box.maxY
        for bar in bars where bar.frame.intersects(box) && !bar.frame.insetBy(dx: -1, dy: -1).contains(box) {
            if bar.elementType == .searchField { high = min(high, footOf(bar).minY) } else if bar.elementType == .keyboard { high = min(high, wholeKeys(bar).minY) } else if bar.frame.midY > box.midY { high = min(high, bar.frame.minY - (bar.identifier == "chrome-composer" ? composerFadeHeight : 0)) } else { low = max(low, bar.frame.maxY + (bar.elementType == .navigationBar ? topBarSoftEdge : 0)) }
        }
        return high > low ? CGRect(x: box.minX, y: low, width: box.width, height: high - low) : box
    }
    /// The keyboard with its upper edge or its strip of suggestions, which the frame it gives leaves out.
    static func wholeKeys(_ keys: XCUIElementSnapshot) -> CGRect { CGRect(x: keys.frame.minX, y: keys.frame.minY - 44, width: keys.frame.width, height: keys.frame.height + 44) }
    static func bars(_ root: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
        descendants(root).filter { $0.elementType == .navigationBar || $0.elementType == .keyboard || ["chrome-composer", "phone-tabs"].contains($0.identifier) } + searchAtFoot(root, half: root.frame.midY)
    }
    /// The search fields in the lower half of the screen; one that scrolls with a list lies over nothing.
    static func searchAtFoot(_ node: XCUIElementSnapshot, half: CGFloat) -> [XCUIElementSnapshot] {
        if scrolls.contains(node.elementType) { return [] }
        return (node.elementType == .searchField && node.frame.midY > half ? [node] : []) + node.children.flatMap { searchAtFoot($0, half: half) }
    }

    /// The system's contrast check takes a text's picture with 8 pixels of room on every side, as much of it as is in sight, and goes down it in tenths of its
    /// height, rounded: below 5 pixels that is a step of nothing, and it never comes to an end (iOS 27.2, read from its loop in runs 51703804433 and
    /// 51715310746: a text that ended 1.33 points above the screen, its room 4 pixels inside). After 15 s the audit fails without a verdict, and the check
    /// goes on in the simulator. This is such a text, just out of sight at the edge of the screen or of a box that scrolls, with its box.
    static let pictureRoom: CGFloat = 8 / 3
    static func sliver(in root: XCUIElementSnapshot) -> (element: XCUIElementSnapshot, box: ScrollingBox, atStart: Bool)? {
        var stack: [(XCUIElementSnapshot, [XCUIElementSnapshot])] = [(root, [])]
        while let (node, within) = stack.popLast() {
            for child in node.children { stack.append((child, within + [node])) }
            guard !node.label.isEmpty, node.frame.height >= 2, let own = within.last(where: { scrolls.contains($0.elementType) }) else { continue }
            for edge in within where scrolls.contains(edge.elementType) || edge === root {
                let seen = node.frame.insetBy(dx: -pictureRoom, dy: -pictureRoom).intersection(edge.frame)
                if !seen.isNull, seen.width > 0, seen.height > 0, seen.height < 2 {
                    return (node, ScrollingBox(frame: own.frame, inner: descendants(own).filter { scrolls.contains($0.elementType) }.map(\.frame)), node.frame.minY < edge.frame.minY)
                }
            }
        }
        return nil
    }

    /// After an audit without an end: every element with a label whose start or end is within 12 points of an edge it can be cut off at.
    static func edges(_ root: XCUIElementSnapshot, name: String, size: String?) {
        var stack: [(XCUIElementSnapshot, [XCUIElementSnapshot])] = [(root, [])]
        while let (node, within) = stack.popLast() {
            for child in node.children { stack.append((child, within + [node])) }
            for edge in within where !node.label.isEmpty && (scrolls.contains(edge.elementType) || edge === root) {
                if [node.frame.minY, node.frame.maxY].contains(where: { y in abs(y - edge.frame.minY) < 12 || abs(y - edge.frame.maxY) < 12 }) {
                    print("IW AUDIT EDGE \(name) \(size ?? "default"): type \(node.elementType.rawValue) \(firstLine(node.label).prefix(40)) (frame \(node.frame)) at \(edge.frame)")
                }
            }
        }
    }

    /// The point nearest to the middle of a box that isn't in a box inside it.
    static func middle(of box: ScrollingBox) -> CGPoint? {
        let points = stride(from: box.frame.minY + 12, through: box.frame.maxY - 12, by: 8).flatMap { y in stride(from: box.frame.minX + 12, through: box.frame.maxX - 12, by: 24).map { CGPoint(x: $0, y: y) } }
        return points.filter { p in !box.inner.contains { $0.contains(p) } }.min { hypot($0.x - box.frame.midX, $0.y - box.frame.midY) < hypot($1.x - box.frame.midX, $1.y - box.frame.midY) }
    }

    /// Waits until the screen stands, and moves a box a little in which a text stands so (`sliver`).
    static func stand(_ app: XCUIApplication, name: String, size: String?) throws {
        settle(app, name: name, size: size)
        var last: CGRect?, turned = false
        for _ in 0..<5 {
            let root = try app.snapshot()
            guard let (element, box, atStart) = sliver(in: root) else { return }
            print("IW AUDIT SLIVER \(name) \(size ?? "default"): \(firstLine(element.label)) (frame \(element.frame)) in \(box.frame)")
            // It didn't move: the box is at its end that way.
            if let last, abs(last.minY - element.frame.minY) < 0.5 { turned.toggle() }
            last = element.frame
            // From the middle of the page: at its top there may be a header, or the status bar.
            guard let from = middle(of: ScrollingBox(frame: openPart(of: box.frame, under: bars(root)), inner: box.inner)) else { return }
            let corner = app.coordinate(withNormalizedOffset: .zero)
            corner.withOffset(CGVector(dx: from.x, dy: from.y))
                .press(forDuration: 0.05, thenDragTo: corner.withOffset(CGVector(dx: from.x, dy: from.y + (atStart != turned ? 24 : -24))),
                       withVelocity: XCUIGestureVelocity(rawValue: 60), thenHoldForDuration: 0.3)
            settle(app, name: name, size: size)
            // A few points, no more: carried further the audit would look at another place than the one it is for. (The `.slow` preset once took the chat
            // 1,400 points along, run 51731657243.)
            let now = find(element, near: element.frame, in: try app.snapshot())?.element.frame.minY
            print("IW AUDIT SLIVER \(name) \(size ?? "default"): moved by \(now.map { "\($0 - element.frame.minY)" } ?? "more than the screen shows")")
            if now.map({ abs($0 - element.frame.minY) > 40 }) ?? true { XCTFail("\(name): the page was moved further than a few points before its audit"); return }
        }
    }

    /// The finger's way that brings the element wholly into the box; nil when it is larger than the box.
    static func pull(_ element: CGRect, into box: ScrollingBox) -> (from: CGPoint, by: CGVector)? {
        guard element.height <= box.frame.height + 1, element.width <= box.frame.width + 1 else { return nil }
        // A drag's first ten points only wake the box up.
        func way(_ low: CGFloat, _ high: CGFloat, _ start: CGFloat, _ end: CGFloat) -> CGFloat { high > end + 1 ? end - high - 12 : low < start - 1 ? start - low + 12 : 0 }
        let dy = way(element.minY, element.maxY, box.frame.minY, box.frame.maxY)
        let dx = dy == 0 ? way(element.minX, element.maxX, box.frame.minX, box.frame.maxX) : 0
        guard dx != 0 || dy != 0 else { return nil }
        let area = box.frame.insetBy(dx: 12, dy: 12)
        var from: CGPoint?
        for y in stride(from: area.minY, through: area.maxY, by: 8) {
            for x in stride(from: area.minX, through: area.maxX, by: 24) {
                let at = CGPoint(x: x, y: y)
                // The finger takes the box itself, not one inside it.
                guard !box.inner.contains(where: { $0.contains(at) }) else { continue }
                let room = dy != 0 ? (dy < 0 ? y : -y) : (dx < 0 ? x : -x)
                // With equal travel, start a vertical drag near the middle of the row. The
                // first point in a rounded card's bottom-left corner can miss its scroll view.
                if let old = from {
                    let oldRoom = dy != 0 ? (dy < 0 ? old.y : -old.y) : (dx < 0 ? old.x : -old.x)
                    if room < oldRoom { continue }
                    if room == oldRoom && (dy == 0 || abs(old.x - area.midX) <= abs(x - area.midX)) { continue }
                }
                from = at
            }
        }
        return from.map { (from: $0, by: CGVector(dx: dx, dy: dy)) }
    }

    /// Scrolls the boxes the element stands in until it is wholly in view, as a finger would. Nil when it can't be brought there.
    static func bringIntoView(_ element: XCUIElementSnapshot, _ app: XCUIApplication) throws -> XCUIElementSnapshot? {
        var last: CGRect?, still = 0
        for _ in 0..<8 {
            let root = try app.snapshot()
            guard let found = find(element, near: last, in: root) else {
                print("IW AUDIT DRAG \(firstLine(element.label)): no matching element after \(last ?? element.frame)")
                return nil
            }
            let now = found.element
            guard let cutting = hiding(now, within: found.within, under: bars(root)) else { return now }
            // Brought clear of the bars, by a finger that doesn't come down on one: under them it would be cut off no longer and still not be read.
            let open = openPart(of: cutting.frame, under: bars(root))
            let fits = now.frame.height <= open.height, box = fits ? ScrollingBox(frame: open, inner: cutting.inner) : cutting
            // Too tall to stand clear of them all: wholly in its box is as far as it goes.
            if !fits, boxCutting(now, within: found.within) == nil { return now }
            // Three drags that didn't move it: it doesn't scroll, or not that far. One alone says less: it once moved nothing in a box that scrolls
            // (run 51649771785), and the next try's drag did.
            if let last, abs(last.minX - now.frame.minX) < 1, abs(last.minY - now.frame.minY) < 1 {
                still += 1
                print("IW AUDIT DRAG \(firstLine(element.label)): not moved by \(still) of 3")
                if still == 3 { return nil }
            } else { still = 0 }
            guard let way = pull(now.frame, into: box) else {
                print("IW AUDIT DRAG \(firstLine(element.label)): no drag from \(now.frame) into \(box.frame)")
                return nil
            }
            print("IW AUDIT DRAG \(firstLine(element.label)): \(now.frame) into \(box.frame) from \(way.from) by \(way.by)")
            last = now.frame
            let screen = app.frame.insetBy(dx: 4, dy: 4)
            let to = CGPoint(x: min(max(way.from.x + way.by.dx, screen.minX), screen.maxX), y: min(max(way.from.y + way.by.dy, screen.minY), screen.maxY))
            let corner = app.coordinate(withNormalizedOffset: .zero)
            corner.withOffset(CGVector(dx: way.from.x, dy: way.from.y))
                .press(forDuration: 0.05, thenDragTo: corner.withOffset(CGVector(dx: to.x, dy: to.y)), withVelocity: .slow, thenHoldForDuration: 0.3)
            Thread.sleep(forTimeInterval: 0.5)
            settle(app, name: "drag", size: nil)
        }
        return nil
    }

    /// Audits one screen. `next` is told when the screen stands, before its audit (nil), and after each audit, with what that found where the screen
    /// stood: it goes to another place of the same screen and says true, and that is audited too. Returns the texts that were scrolled into view to be measured (`IW AUDIT SCROLLED` in the log).
    @discardableResult
    static func run(bundleID: String, screen: String, size: String?, dark: Bool = false, in test: XCTestCase) throws -> [String] {
        let (_, arguments) = try XCTUnwrap(screensByApp[bundleID]?.first { $0.0 == screen })
        let scene = dark ? (screen + "-dark", arguments + ["-dark"]) : (screen, arguments)
        return try run(bundleID: bundleID, scene: scene, size: size, in: test)
    }

    @discardableResult
    static func run(bundleID: String, scene: (String, [String]), size: String?, in test: XCTestCase, next: ((XCUIApplication, Found?) throws -> Bool)? = nil, opens: ((XCUIApplication) throws -> Void)? = nil) throws -> [String] {
        var found = Found()
        var scrolled: [String] = []
        test.continueAfterFailure = true
        let (name, args) = scene
        do {
            print("IW audit start \(bundleID) \(name) \(size ?? "default")")
            fflush(stdout)
            let app = XCUIApplication(bundleIdentifier: bundleID)
            // Still motion (as Reduce Motion asks, Debug builds only): the shimmering status line and a bot's face hold
            // still, so the screen settles and the audit reads one picture of it.
            app.launchArguments = args + ["-stillMotion"] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
            app.launch()
            // A loaded runner can be slow to bring the app up: wait for it to run in the foreground before the first query;
            // if it still is not, launch once more and wait again, then say so plainly. What was read is printed.
            let launchStart = Date()
            var up = app.wait(for: .runningForeground, timeout: 30)
            print("IW audit launch \(bundleID) \(name) \(size ?? "default"): foreground \(up) after \(String(format: "%.1f", Date().timeIntervalSince(launchStart))) s, state \(app.state.rawValue)")
            if !up {
                app.launch()
                up = app.wait(for: .runningForeground, timeout: 30)
                print("IW audit launch \(bundleID) \(name) \(size ?? "default"): launched once more, foreground \(up) after \(String(format: "%.1f", Date().timeIntervalSince(launchStart))) s, state \(app.state.rawValue)")
                XCTAssertTrue(up, "\(name): the app did not come to the foreground after two launches")
            }
            // What no launch argument leads to is opened as a person does.
            try opens?(app)
            try stand(app, name: name, size: size)
            var elements = descendants(try app.snapshot())
            let labels = elements.filter { [.button, .staticText, .textField, .switch, .searchField].contains($0.elementType) && !$0.label.isEmpty }.map(\.label)
            // A SwiftUI menu is two buttons of one frame: the named one VoiceOver reads, and inside it the system's own without a name
            // (iOS 27, whatever its style). Only that inner twin is left out: a nameless button that stands alone still counts.
            func twin(_ a: XCUIElementSnapshot, _ b: XCUIElementSnapshot) -> Bool {
                abs(a.frame.minX - b.frame.minX) < 1 && abs(a.frame.minY - b.frame.minY) < 1 && abs(a.frame.width - b.frame.width) < 1 && abs(a.frame.height - b.frame.height) < 1
            }
            let menuInsides = elements.filter { $0.elementType == .button && !$0.label.isEmpty }.flatMap { outer in
                outer.children.filter { $0.elementType == .button && $0.label.isEmpty && twin($0, outer) }
            }
            let unlabelledButtons = elements.filter { b in b.elementType == .button && b.label.isEmpty && !menuInsides.contains { $0.frame == b.frame } }
            let unlabelled = unlabelledButtons.count
            for m in menuInsides { print("AUDIT MENU INSIDE \(name) \(size ?? "default"): frame \(m.frame)") }
            // Where each one is, so a red names the control to label.
            for b in unlabelledButtons {
                print("AUDIT UNLABELLED \(name) \(size ?? "default"): frame \(b.frame) id '\(b.identifier)' value '\(String(describing: b.value ?? ""))'")
                for o in elements where o.frame.contains(CGPoint(x: b.frame.midX, y: b.frame.midY)) && o.frame.height < 100 {
                    print("AUDIT UNLABELLED THERE type \(o.elementType.rawValue) '\(firstLine(o.label))' id '\(o.identifier)' frame \(o.frame)")
                }
            }
            print("IW AUDIT \(bundleID) \(name) \(size ?? "default"): unlabelled buttons \(unlabelled); spoken: \(labels.joined(separator: " | "))")
            XCTAssertEqual(unlabelled, 0, "\(name): a button with no label")
            // Dynamic type is checked at the large size; contrast and the rest at both. The checks of the text's size and of clipped text run the page
            // through every size, and it then stands where the shortest one left it: asked for together with contrast, contrast was measured at another
            // place than the one the screen was brought to, at times with a text back at the edge (`sliver`, run 51736922703). They are asked for last.
            let types: XCUIAccessibilityAuditType = [.sufficientElementDescription, .hitRegion, .contrast, .trait]
            var sizes: XCUIAccessibilityAuditType = [.textClipped]
            if size != nil { sizes.insert(.dynamicType) }
            // A failed contrast on visible content: nil when it isn't one, else the element's first label line.
            @MainActor func unknownFailedContrast(_ issue: XCUIAccessibilityAuditIssue, _ snapshot: XCUIElementSnapshot?) -> String? {
                guard issue.auditType == .contrast, !issue.compactDescription.localizedCaseInsensitiveContains("nearly") else { return nil }
                let element = firstLine(snapshot?.label)
                if let bar = underChrome(snapshot, in: elements) {
                    print("AUDIT UNDER CHROME \(bar) \(name) \(size ?? "default"): \(element) (frame \(snapshot?.frame ?? .zero))")
                    found.underBars.insert(element)
                    return nil
                }
                // Behind an open side panel the page is out of use: veiled, untouchable and not read out, so it isn't in the
                // accessible tree. Contrast is asked of what can be used; the page itself is measured on its own screens.
                if let s = snapshot, let panel = elements.first(where: { $0.identifier == "sidebar" }), s.frame.minX >= panel.frame.maxX,
                   !elements.contains(where: { $0.label == s.label && $0.frame == s.frame }) {
                    print("AUDIT BEHIND PANEL \(name) \(size ?? "default"): \(element) (frame \(s.frame))")
                    return nil
                }
                if nearFade(snapshot, in: elements) {
                    print("AUDIT NEAR FADE \(name) \(size ?? "default"): \(element) (frame \(snapshot?.frame ?? .zero)) within twice the fade's \(composerFadeHeight) points above the composer: re-measure the fade if this repeats")
                }
                return element
            }
            // The words of a button in the system's bar are measured the same way: its glass has a shadow and an edge of its own, and the check failed black
            // letters on white there (run 52746996329, Cancel, Save and Done of every new panel).
            @MainActor func barReads(_ button: XCUIElementSnapshot?, picture: UIImage?) -> Bool {
                guard let button else { return false }
                // What stands in a field is measured too: its own letters, wherever in the field they begin.
                let field = button.elementType == .textField, text = field ? button.value as? String ?? "" : button.label
                guard field || inBar(button), !text.isEmpty else { return false }
                let image = picture ?? XCUIScreen.main.screenshot().image, tag = "\(name) \(size ?? "default") \(field ? "field" : text)"
                let reading = field ? NameContrast.read(text, in: button.frame, somewhere: true, size: size, of: image) : NameContrast.readInBar(text, in: button.frame, size: size, of: image)
                print("IW AUDIT BAR MEASURED \(tag): \(reading?.words ?? "the letters weren't found")")
                NameContrast.keep(reading, tag, of: image, in: test)
                return (reading?.worst ?? 0) >= NameContrast.needed
            }
            func inBar(_ e: XCUIElementSnapshot) -> Bool {
                e.elementType == .button && elements.contains { bar in bar.elementType == .navigationBar && descendants(bar).contains { same($0, e) && $0.frame == e.frame } }
            }
            // A part of the page a person points in: its words, their size and colours are that page's own. The app's button over it has no look.
            func ofThePage(_ e: XCUIElementSnapshot?) -> Bool {
                guard let e, e.elementType == .button, let page = elements.first(where: { $0.identifier == "page-pointer" }) else { return false }
                return page.frame.insetBy(dx: -1, dy: -1).contains(e.frame)
            }
            // The bot's name in the bar over the conversation, and nothing else. Several pale tones lie behind its glass, and the system's check loses its way
            // among them: it failed black letters whose worst ground has 14.6 to 1 (run 52109232223). When it fails that name the letters are measured, against
            // every spot around them, in the picture kept with the run. Below 4.5 to 1, or where they can't be found, it stays failed.
            @MainActor func nameReads(_ text: XCUIElementSnapshot?, picture: UIImage?) -> Bool {
                guard let text, text.elementType == .staticText, let bar = elements.first(where: { $0.identifier == "bot-top-name" }), bar.label == text.label,
                      bar.frame.insetBy(dx: -1, dy: -1).contains(text.frame) else { return false }
                let image = picture ?? XCUIScreen.main.screenshot().image, tag = "\(name) \(size ?? "default")"
                let reading = NameContrast.read(text.label, in: text.frame, size: size, of: image)
                print("IW AUDIT NAME MEASURED \(tag): \(text.label): \(reading?.words ?? "the letters weren't found")")
                NameContrast.keep(reading, tag, of: image, in: test)
                return (reading?.worst ?? 0) >= NameContrast.needed
            }
            // First pass: every type. A failed contrast is only noted here; it fails in the second pass when the SAME
            // element fails again on the settled screen.
            // The audit owns the accessibility server while it calls back. Never
            // walk the live app or take screenshots there. Resolve each issue once
            // afterwards, and use one picture for all crops on the settled screen.
            @MainActor func contrasts(_ checks: XCUIAccessibilityAuditType, evidence: Bool) throws -> [Failed] {
                var issues: [XCUIAccessibilityAuditIssue] = [], others: [XCUIAccessibilityAuditIssue] = []
                var textIssues: [XCUIAccessibilityAuditIssue] = []
                // Each other finding is named too: what it is, and which element. It fails as it did.
                defer {
                    if checks.contains(.textClipped) || !textIssues.isEmpty {
                        let page = "\(bundleID) \(name) \(size == nil ? "default" : "largest")"
                        print("IW AUDIT TEXT COUNT \(page) \(textIssues.count)")
                        for issue in textIssues {
                            let e = try? issue.element?.snapshot()
                            let kind = issue.auditType == .textClipped ? "textClipped" : "dynamicType"
                            print("IW AUDIT TEXT \(page) \(kind) type \(e?.elementType.rawValue ?? 0) id '\(e?.identifier ?? "")' frame \(e?.frame ?? .zero) :: \(firstLine(e?.label))")
                            print("IW AUDIT TEXT DETAIL \(issue.detailedDescription)")
                            if let reason = knownTextReason(app: bundleID, screen: name, size: size, check: issue.auditType, element: e) {
                                print("IW AUDIT TEXT KNOWN \(page) \(kind) \(firstLine(e?.label)): \(reason)")
                            } else if ofThePage(e) {
                                print("IW AUDIT OF THE PAGE \(page) \(kind): \(firstLine(e?.label))")
                            } else if issue.auditType == .dynamicType, let e, inBar(e) {
                                // The system's bar holds its buttons to a size of its own, and shows their words large while one is held.
                                print("IW AUDIT TEXT KNOWN \(page) \(kind) \(firstLine(e.label)): a button of the system's bar")
                            } else {
                                XCTFail("\(page) \(kind): \(firstLine(e?.label)) \(e?.identifier ?? "") — \(issue.detailedDescription)")
                            }
                        }
                    }
                    for issue in others {
                        let e = try? issue.element?.snapshot()
                        print("IW AUDIT FAILED \(name) \(size ?? "default"): \(issue.compactDescription) :: \(firstLine(e?.label)) type \(e?.elementType.rawValue ?? 0) id '\(e?.identifier ?? "")' frame \(e?.frame ?? .zero)")
                    }
                }
                let began = Date()
                func took() { print("IW audit time \(name) \(size ?? "default"): \(String(format: "%.1f", Date().timeIntervalSince(began))) s, \(elements.count) elements") }
                do { try app.performAccessibilityAudit(for: checks) { issue in
                    if issue.auditType == .contrast {
                        if !issue.compactDescription.localizedCaseInsensitiveContains("nearly") { issues.append(issue) }
                        return true
                    }
                    if issue.auditType == .sufficientElementDescription, issue.element?.label.contains("/") == true { return true }
                    // The file that is open is called by its name.
                    if issue.auditType == .sufficientElementDescription, issue.element?.label.range(of: #"^[\w-]+(\.[\w-]+)+$"#, options: .regularExpression) != nil { return true }
                    if issue.auditType == .dynamicType || issue.auditType == .textClipped {
                        // Resolve and fail each finding in defer, after the audit releases the accessibility server. One that is made anew at another
                        // text size is gone by then: its words are read here.
                        print("IW AUDIT TEXT SAID \(name) \(size ?? "default"): \(firstLine(issue.element?.label))")
                        textIssues.append(issue)
                        return true
                    }
                    others.append(issue)
                    return false
                } } catch {
                    took()
                    // Not asked again: the contrast check that was given up on goes on in the simulator, a core for each. What stands at an edge is named instead.
                    if let root = try? app.snapshot() { edges(root, name: name, size: size) }
                    throw error
                }
                took()
                var failures: [Failed] = []
                let shot = evidence && !issues.isEmpty ? XCUIScreen.main.screenshot() : nil
                if let shot {
                    let whole = XCTAttachment(screenshot: shot)
                    whole.name = "contrast \(name) \(size ?? "default") (screen)"
                    whole.lifetime = .keepAlways
                    test.add(whole)
                }
                for issue in issues {
                    let snapshot = try issue.element?.snapshot()
                    if let shot { keepPicture(of: issue, element: snapshot, image: shot.image, screen: name, size: size, in: test) }
                    guard let element = unknownFailedContrast(issue, snapshot) else { continue }
                    if ofThePage(snapshot) { print("IW AUDIT OF THE PAGE \(name) \(size ?? "default") contrast: \(element)"); continue }
                    if nameReads(snapshot, picture: shot?.image) || barReads(snapshot, picture: shot?.image) { continue }
                    failures.append(Failed(name: element, snapshot: snapshot))
                }
                return failures
            }
            _ = try next?(app, nil)
            while true {
                let failedOnce = try contrasts(types, evidence: true)
                if !failedOnce.isEmpty {
                    settle(app, name: name, size: size)
                    elements = descendants(try app.snapshot())
                    let second = try contrasts(.contrast, evidence: false)
                    let once = Set(failedOnce.map(\.name)), twice = second.filter { once.contains($0.name) }
                    // Only a text that FAILED where it was cut off is scrolled, so they stay few. A pale one whose place below the edge is plain ground
                    // gives the audit nothing to fail and is not found: green doesn't say that every text further down was measured.
                    // A text its scrolling box cuts off was measured where it would go on, over whatever stands there; one behind the tabs, through them. It is brought wholly
                    // into view, where a person reads it, and measured there: it must pass. Every other one fails here.
                    let root = try app.snapshot()
                    let cut = twice.filter { f in f.snapshot.flatMap { find($0, in: root) }.map { hiding($0.element, within: $0.within, under: bars(root)) != nil } ?? false }
                    let red = Set(twice.filter { f in !cut.contains { $0.isSame(as: f) } }.map(\.name))
                    let header = elements.first { ["bot-top", "session-top"].contains($0.identifier) }?.frame, wide = size == nil ? "default" : "largest"
                    if !red.isEmpty { printScreen("\(name)-\(wide)", header: header) }
                    for element in red.sorted() {
                        XCTFail("Contrast failed twice on \(name), \(size ?? "default"): \(element)")
                    }
                    // What the scrolling below puts under a bar was not there where the screen stood.
                    let stood = found
                    defer { found.underBars = stood.underBars }
                    for (n, f) in cut.enumerated() {
                        guard let snapshot = f.snapshot else { continue }
                        scrolled.append(f.name)
                        guard let there = try bringIntoView(snapshot, app) else {
                            print("IW AUDIT SCROLLED \(name) \(size ?? "default"): \(f.name) (frame \(snapshot.frame)) can't be brought wholly into view")
                            printScreen("\(name)-\(wide)-scrolled\(n)", header: header)
                            XCTFail("Contrast failed twice on \(name), \(size ?? "default"), and the text can't be brought wholly into view: \(f.name)")
                            continue
                        }
                        try stand(app, name: name, size: size)
                        let now = try app.snapshot()
                        elements = descendants(now)
                        // Whatever is wholly in view now and fails is a text a person can't read, the scrolled one or one beside it.
                        // The descriptions are asked for too. That does not keep the system's contrast check from not coming back at times (iOS 27): it
                        // happened with them and without them, and the audit then fails by its own error.
                        let bad = Set(try contrasts([.contrast, .sufficientElementDescription], evidence: false).filter { g in
                            guard let s = g.snapshot, let found = find(s, in: now) else { return true }
                            return same(s, there) || hiding(found.element, within: found.within, under: bars(now)) == nil
                        }.map(\.name)).subtracting(red)
                        print("IW AUDIT SCROLLED \(name) \(size ?? "default"): \(f.name) from \(snapshot.frame) to \(there.frame): \(bad.isEmpty ? "readable there" : "failed there")")
                        if bad.isEmpty { found.readable.insert(f.name) }
                        if !bad.isEmpty { printScreen("\(name)-\(wide)-scrolled\(n)", header: header) }
                        for element in bad.sorted() { XCTFail("Contrast failed on \(name), \(size ?? "default"), scrolled into view: \(element)") }
                    }
                    for element in Set(second.map(\.name)).subtracting(once).sorted() {
                        print("AUDIT FLAKY \(name) \(size ?? "default"): \(element) (failed the second pass only)")
                    }
                    for element in once.subtracting(twice.map(\.name)).sorted() {
                        print("AUDIT FLAKY \(name) \(size ?? "default"): \(element) (failed the first pass only)")
                    }
                }
                guard let next, try next(app, found) else { break }
                found = Found()
                try stand(app, name: name, size: size)
                elements = descendants(try app.snapshot())
            }
            _ = try contrasts(sizes, evidence: false)
            // Ending the app can be slow on a loaded runner (the simulator then reports "Failed to terminate"): that one call,
            // and nothing else, sits in a non-strict expected failure. Then wait, bounded, for the process to be gone.
            let terminateOptions = XCTExpectedFailure.Options()
            terminateOptions.isStrict = false
            XCTExpectFailure("the simulator can be slow to end the app on a loaded runner; the next launch waits for it", options: terminateOptions) {
                app.terminate()
            }
            let endStart = Date()
            let gone = app.wait(for: .notRunning, timeout: 30)
            let previousEnd = "gone \(gone) after \(String(format: "%.1f", Date().timeIntervalSince(endStart))) s, state \(app.state.rawValue)"
            print("IW audit end \(bundleID) \(name) \(size ?? "default"): \(previousEnd)")
            fflush(stdout)
        }
        return scrolled
    }

    /// What an audit found where the screen stood, by first lines: the texts whose contrast failed under a bar (the audit only says so), and those it
    /// scrolled into view and found readable there.
    struct Found { var underBars: Set<String> = [], readable: Set<String> = [] }

    /// A contrast that failed: the element's first line, and the element.
    struct Failed {
        let name: String, snapshot: XCUIElementSnapshot?
        @MainActor func isSame(as other: Failed) -> Bool {
            guard let a = snapshot, let b = other.snapshot else { return snapshot == nil && other.snapshot == nil && name == other.name }
            return same(a, b) && a.frame == b.frame
        }
    }
}
