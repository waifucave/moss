import Foundation
import Observation
import SwiftUI
import UIKit

/// Zero is Auto. Face one is the primary asset, which UIKit calls nil.
struct AppIconRotation {
    static let faces = 1...6
    static let interval: TimeInterval = 3 * 60 * 60
    private let defaults: UserDefaults
    private let choiceKey = "moss.icon.choice"
    private let rotationKey = "moss.icon.lastRotation"

    init(defaults: UserDefaults, installed: String?) {
        self.defaults = defaults
        // Before Auto, a non-primary icon could only have been picked manually.
        if defaults.object(forKey: choiceKey) == nil {
            defaults.set(Self.face(named: installed) ?? 0, forKey: choiceKey)
        }
    }

    static func name(for face: Int) -> String? { face == 1 ? nil : "AppIcon\(face)" }
    static func face(named name: String?) -> Int? {
        guard let name else { return nil }
        return faces.first { Self.name(for: $0) == name }
    }

    var choice: Int {
        let saved = defaults.integer(forKey: choiceKey)
        return Self.faces.contains(saved) ? saved : 0
    }

    func select(_ value: Int) {
        guard value == 0 || Self.faces.contains(value) else { return }
        defaults.set(value, forKey: choiceKey)
    }

    /// Reserve the interval before requesting the change. iOS can suspend the
    /// process before the completion handler runs.
    func reserveNext(installed: String?, now: Date) -> Int? {
        guard choice == 0 else { return nil }
        if let last = defaults.object(forKey: rotationKey) as? Date, now.timeIntervalSince(last) < Self.interval { return nil }
        let next = Self.faces.filter { Self.name(for: $0) != installed }.randomElement()
        defaults.set(now, forKey: rotationKey)
        return next
    }
}

@MainActor @Observable
final class MossAppIcon {
    static let shared = MossAppIcon()
    private let rotation: AppIconRotation
    private(set) var choice: Int
    private(set) var changing = false
    private(set) var failed = false
    private var wasActive = false

    private init() {
        let store = AppIconRotation(defaults: .standard, installed: UIApplication.shared.alternateIconName)
        rotation = store
        choice = store.choice
    }

    func becameActive() { wasActive = true }

    func enteredBackground() {
        guard wasActive else { return }
        wasActive = false
        let app = UIApplication.shared
        guard !changing, app.supportsAlternateIcons,
              let next = rotation.reserveNext(installed: app.alternateIconName, now: Date()) else { return }
        request(next, automatic: true)
    }

    func select(_ value: Int) {
        guard !changing else { return }
        failed = false
        if value == 0 || AppIconRotation.name(for: value) == UIApplication.shared.alternateIconName {
            rotation.select(value)
            choice = value
        } else {
            request(value, automatic: false)
        }
    }

    private func request(_ face: Int, automatic: Bool) {
        let app = UIApplication.shared
        guard app.supportsAlternateIcons else { failed = true; return }
        changing = true
        let name = AppIconRotation.name(for: face)
        #if DEBUG && targetEnvironment(simulator)
        record("request face=\(face) state=\(app.applicationState.rawValue)")
        #endif
        app.setAlternateIconName(name) { [self] error in
            Task { @MainActor in
                self.changing = false
                #if DEBUG && targetEnvironment(simulator)
                self.record("completion error=\(error.map { ($0 as NSError).domain + String(($0 as NSError).code) } ?? "none") installed=\(app.alternateIconName ?? "primary")")
                #endif
                guard error == nil else { self.failed = !automatic; return }
                if !automatic {
                    self.rotation.select(face)
                    self.choice = face
                }
            }
        }
    }

    #if DEBUG && targetEnvironment(simulator)
    private var probed = false
    private var foregrounded = false

    func probeLaunch() {
        guard !probed else { return }
        probed = true
        record("before first frame")
        request(UIApplication.shared.alternateIconName == "AppIcon4" ? 5 : 4, automatic: true)
    }

    func probePhase(_ phase: ScenePhase) {
        let app = UIApplication.shared
        record("phase=\(phase) installed=\(app.alternateIconName ?? "primary") supported=\(app.supportsAlternateIcons)")
        if phase == .active { foregrounded = true }
        if Self.probe == "inactive", phase == .inactive, foregrounded, !probed {
            probed = true
            request(app.alternateIconName == "AppIcon2" ? 3 : 2, automatic: true)
        }
    }

    static var probe: String? { ProcessInfo.processInfo.environment["MOSS_ICON_PROBE"] }
    func record(_ event: String) {
        guard let mode = Self.probe else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("moss-icon-events.txt")
        let prior = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        try? (prior + "IW icon " + mode + " " + event + "\n").write(to: file, atomically: true, encoding: .utf8)
    }
    #endif
}
