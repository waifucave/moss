import Foundation
import Observation
import SwiftUI

/// What the screens say while the link comes back: one quiet line in the status line's style.
public let reconnectingText = "Reconnecting…"

/// The short time the system grants an app that was put away (`BackgroundGrace`), behind a protocol so tests hold a fake.
@MainActor
public protocol GraceHolder: AnyObject {
    func begin()
    func end()
}

extension BackgroundGrace: GraceHolder {}

/// What a list shows about the link above its rows.
public enum LinkNotice: Equatable, Sendable {
    /// The link is up: nothing.
    case none
    /// The link is coming back: the rows as they were, with a quiet "Reconnecting…" line.
    case reconnecting
    /// The link stayed down past the window: the "Can't reach" notice.
    case unreachable

    public static func of(connection: ConnectionState, loadFailed: Bool, reconnecting: Bool) -> LinkNotice {
        guard loadFailed || connection != .connected else { return .none }
        return reconnecting ? .reconnecting : .unreachable
    }
}

/// The link as the person should see it when the app comes back from the background. Put away, the app asks for the time the
/// system grants (`GraceHolder`), so the link keeps working a while. Back in front, it dials the computer at once (the core
/// probes a live link and redials a dead one, without waiting out its backoff). Until the link is up again the screens keep
/// what they last showed, with a quiet "Reconnecting…" line instead of the "Can't reach" notice: for `window` after the app came
/// back or the link dropped. Past that, with the link still down, the screens show the notice as before.
///
/// Both apps hold one, at their root; the root tells it when the scene leaves and comes back.
@MainActor @Observable
public final class LinkKeeper {
    /// How long the quiet line stands in for the notice.
    public static let window: Duration = .seconds(15)

    /// The link is down and coming back: the screens show the last state with the quiet line.
    public private(set) var reconnecting = false

    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private let grace: GraceHolder?
    @ObservationIgnored private let dial: () async -> Void
    @ObservationIgnored private let window: Duration
    @ObservationIgnored private let clock = ContinuousClock()
    @ObservationIgnored private var up = true
    @ObservationIgnored private var markedAt: ContinuousClock.Instant?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var listener: Task<Void, Never>?
    /// The link is down past the window, and the client still says it is too soon to tell: the quiet line stays.
    @ObservationIgnored private var tooSoon = false

    /// `dial`: how the app dials on its return (the client's own redial by default; MOSS Code's bar also follows its sessions again).
    public init(client: EngineClient, grace: GraceHolder? = nil, window: Duration = LinkKeeper.window, dial: (() async -> Void)? = nil) {
        self.client = client
        self.grace = grace
        self.window = window
        self.dial = dial ?? { await client.networkChanged() }
    }

    /// Follows the link: its state now, then each change.
    public func start() {
        guard listener == nil else { return }
        listener = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            guard let self else { return }
            let stream = await client.events()
            // The app starts with the link still being dialled: the same quiet line.
            if await client.connectionState() != .connected { self.up = false; self.mark() }
            for await e in stream { if case .connection(let c) = e { self.heard(c) } }
        }
    }
    public func stop() { listener?.cancel(); listener = nil; timer?.cancel(); timer = nil }

    /// What the link said: dropping starts the window; coming up ends it.
    public func heard(_ state: ConnectionState) {
        let nowUp = state == .connected
        if up && !nowUp { mark() }
        up = nowUp
        update()
    }

    /// The app was put away: hold the time the system grants, so the link keeps working a moment.
    public func wentToBackground() {
        grace?.begin()
        let client = client
        Task { await client.inFront(false) }
    }

    /// The app is back in front: the time is given back, the window starts again and the computer is dialled now.
    public func returnedToFront() async {
        grace?.end()
        mark()
        await client.inFront(true)
        await dial()
    }

    private func mark() {
        markedAt = clock.now
        tooSoon = false
        update()
        timer?.cancel()
        let w = window
        timer = Task { [weak self] in
            await OwnQueue.link.pause(for: w)
            // "Can't reach" is said when it is true, not when a time is up.
            while !Task.isCancelled, let self, !self.up {
                self.tooSoon = await self.client.linkReach() == .trying
                guard !Task.isCancelled else { return }
                self.update()
                guard self.tooSoon else { return }
                await OwnQueue.link.pause(for: .milliseconds(500))
            }
            guard !Task.isCancelled else { return }
            self?.update()
        }
    }

    private func update() {
        guard let at = markedAt else { reconnecting = false; return }
        reconnecting = !up && (clock.now - at < window || tooSoon)
    }
}

/// Whether the link is coming back now (the root's `LinkKeeper`): the lists keep what they showed with a quiet line in place
/// of the "Can't reach" notice.
struct LinkReconnectingKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    public var linkReconnecting: Bool { get { self[LinkReconnectingKey.self] } set { self[LinkReconnectingKey.self] = newValue } }
}

/// "Reconnecting…" while the link comes back, in a fixed place under a conversation's top: seen however far up the person has
/// scrolled. The status line's own look, lying on the system's soft scroll edge as the header does: no band of its own, and
/// no space at all while the link is up (it is drawn only while the link comes back).
struct ReconnectingBar: View {
    var body: some View {
        ReconnectingLine()
            .padding(.horizontal, 20).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("reconnecting")
    }
}

/// The words themselves: the status line's size in the timestamps' colour (`Theme.subtle`, which holds its contrast on the page
/// and on the system's soft edge alike), still, and read out when they appear.
struct ReconnectingLine: View {
    var body: some View {
        Text(reconnectingText)
            .font(.subheadline)
            .foregroundStyle(Theme.subtle)
            .accessibilityAddTraits(.updatesFrequently)
    }
}
