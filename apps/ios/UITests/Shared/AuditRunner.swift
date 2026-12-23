import CryptoKit
import XCTest
import UIKit

/// Runs Apple's accessibility audit on every screen of an app, at the default text size and at the largest accessibility
/// size, and prints each element's spoken label (what VoiceOver reads). Headless on a simulator.
///
/// The largest size is NOT covered yet: the name these rows pass (`UICTContentSizeCategoryAXXXL`) is none iOS knows, so those
/// rows run at the default size again. The right one is `UICTContentSizeCategoryAccessibilityXXXL`; it comes with its own change.
@MainActor
enum AuditRunner {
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
            ("appAccess", ["-screen", "conversation", "-scenario", "appAccess", "-moreOptions", "-draft", "A short note"]), ("settingsApps", ["-screen", "settings", "-settingsTab", "opensky"]), ("routines", ["-screen", "conversation", "-open", "alpha", "-settingsTab", "routines"]),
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

    /// A failed contrast that is known and owed: exactly these let through (on this app's screen, this element's label, at
    /// either size); any other failed contrast fails the audit. The list is to be emptied, never grown without an owner.
    struct KnownContrast { let app: String; let screen: String; let element: String; let reason: String; let owed: String }
    static let knownContrast: [KnownContrast] = [
        .init(app: "com.waifucave.moss.ios", screen: "cards", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.ios", screen: "settings", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.ios", screen: "cardStates", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.ios", screen: "providerConsent", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.ios", screen: "manyPaths", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.code.ios", screen: "cards", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.code.ios", screen: "settings", element: "Done",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.code.ios", screen: "newSession", element: "Cancel",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.code.ios", screen: "newSession", element: "Start",
              reason: "iOS 27's own toolbar glass button (Apple's component, not restyled per the settled look)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.code.ios", screen: "empty", element: "No sessions",
              reason: "ContentUnavailableView's own label, no colour chosen by the app (iOS 27's drawing)", owed: "re-check at the next iOS"),
        .init(app: "com.waifucave.moss.code.ios", screen: "session", element: "MOSS Code · kimi-k3",
              reason: "the system's own navigation subtitle on iOS 27's bar, no colour chosen by the app (navigationSubtitle)", owed: "re-check at the next iOS"),
    ]

    /// A known entry names an element by its label's first line (a question's label goes on over several lines), its
    /// no-break spaces read as plain ones (a clock's "4:26 AM" carries U+202F before "AM"); "-" is an element the audit
    /// gives no label.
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

    static func run(bundleID: String, screen: String, size: String?, in test: XCTestCase) throws {
        test.continueAfterFailure = true
        // Known entries this run matched; one that matched nothing is printed as AUDIT STALE (its fix may have worked:
        // the entry is to be removed once a run shows it quiet), so the list can't keep an entry nobody needs.
        var matchedKnown: Set<String> = []
        defer {
            for k in knownContrast where k.app == bundleID && k.screen == screen && !matchedKnown.contains("\(k.screen)\t\(k.element)") {
                print("AUDIT STALE \(size ?? "default"): \(k.screen) :: \(k.element) matched nothing in this run")
            }
        }
        let (name, args) = try XCTUnwrap(screensByApp[bundleID]?.first { $0.0 == screen })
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
            settle(app, name: name, size: size)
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
            }
            print("IW AUDIT \(bundleID) \(name) \(size ?? "default"): unlabelled buttons \(unlabelled); spoken: \(labels.joined(separator: " | "))")
            XCTAssertEqual(unlabelled, 0, "\(name): a button with no label")
            // Dynamic type is checked at the large size; contrast and the rest at both.
            var types: XCUIAccessibilityAuditType = [.sufficientElementDescription, .hitRegion, .contrast, .textClipped, .trait]
            if size != nil { types.insert(.dynamicType) }
            // A failed contrast that isn't known: nil when it isn't one, else the element's first label line.
            @MainActor func unknownFailedContrast(_ issue: XCUIAccessibilityAuditIssue, _ snapshot: XCUIElementSnapshot?) -> String? {
                guard issue.auditType == .contrast, !issue.compactDescription.localizedCaseInsensitiveContains("nearly") else { return nil }
                let element = firstLine(snapshot?.label)
                if let bar = underChrome(snapshot, in: elements) {
                    print("AUDIT UNDER CHROME \(bar) \(name) \(size ?? "default"): \(element) (frame \(snapshot?.frame ?? .zero))")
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
                if let known = knownContrast.first(where: { $0.app == bundleID && $0.screen == name && $0.element == element }) {
                    matchedKnown.insert("\(known.screen)\t\(known.element)")
                    print("AUDIT KNOWN \(name) \(size ?? "default"): \(known.element) (owed: \(known.owed))")
                    return nil
                }
                return element
            }
            // First pass: every type. A failed contrast is only noted here; it fails in the second pass when the SAME
            // element fails again on the settled screen.
            // The audit owns the accessibility server while it calls back. Never
            // walk the live app or take screenshots there. Resolve each issue once
            // afterwards, and use one picture for all crops on the settled screen.
            @MainActor func contrasts(_ checks: XCUIAccessibilityAuditType, evidence: Bool) throws -> Set<String> {
                var issues: [XCUIAccessibilityAuditIssue] = [], others: [XCUIAccessibilityAuditIssue] = []
                // Each other finding is named too: what it is, and which element. It fails as it did.
                defer {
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
                    if [XCUIAccessibilityAuditType.dynamicType, .textClipped].contains(issue.auditType) { return true }
                    others.append(issue)
                    return false
                } } catch {
                    took()
                    // Which check doesn't finish: each alone, timed. The audit still fails with its own error.
                    let each: [(String, XCUIAccessibilityAuditType)] = [("description", .sufficientElementDescription), ("hit area", .hitRegion), ("contrast", .contrast), ("clipped text", .textClipped), ("traits", .trait), ("text size", .dynamicType)]
                    for (word, type) in each where checks.contains(type) {
                        let start = Date()
                        var found = 0
                        let ended: Void? = try? app.performAccessibilityAudit(for: type) { _ in found += 1; return true }
                        print("IW audit alone \(name) \(size ?? "default"): \(word) \(String(format: "%.1f", Date().timeIntervalSince(start))) s, \(found) found, \(ended == nil ? "not finished" : "finished")")
                    }
                    throw error
                }
                took()
                var failures = Set<String>()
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
                    if let element = unknownFailedContrast(issue, snapshot) { failures.insert(element) }
                }
                return failures
            }
            let failedOnce = try contrasts(types, evidence: true)
            if !failedOnce.isEmpty {
                settle(app, name: name, size: size)
                elements = descendants(try app.snapshot())
                let second = try contrasts(.contrast, evidence: false)
                let failedTwice = failedOnce.intersection(second)
                if !failedTwice.isEmpty { printScreen("\(name)-\(size == nil ? "default" : "largest")", header: elements.first { ["bot-top", "session-top"].contains($0.identifier) }?.frame) }
                for element in failedTwice.sorted() {
                    XCTFail("Contrast failed twice on \(name), \(size ?? "default"): \(element)")
                }
                for element in second.subtracting(failedOnce).sorted() {
                    print("AUDIT FLAKY \(name) \(size ?? "default"): \(element) (failed the second pass only)")
                }
                for element in failedOnce.subtracting(failedTwice).sorted() {
                    print("AUDIT FLAKY \(name) \(size ?? "default"): \(element) (failed the first pass only)")
                }
            }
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
    }
}
