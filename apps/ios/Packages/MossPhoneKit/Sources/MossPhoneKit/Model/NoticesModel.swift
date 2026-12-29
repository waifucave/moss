import Foundation
import Observation

/// The engine's notices ("From MOSS"): read when the list opens and after every reconnect, kept current by `notice_changed`.
/// Seen and dismiss are the engine's one list, shared with the desktop; the phone marks its own screen at once and tells the engine.
@MainActor @Observable
public final class NoticesModel {
    public private(set) var notices: [EngineNotice] = []
    public private(set) var loaded = false
    public var unseen: Int { notices.filter { !$0.seen }.count }
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private var listener: Task<Void, Never>?

    public init(client: EngineClient) { self.client = client }

    public func load() async {
        if let list = try? await client.notices() { notices = Array(list.prefix(noticesMax)) }
        loaded = true
    }

    public func start() {
        guard listener == nil else { return }
        listener = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            guard let self else { return }
            let stream = await client.events()
            await self.load()
            for await event in stream {
                self.apply(event)
                // Notices aren't replayed after a disconnect or a gap on a busy link.
                switch event {
                case .connection(.connected), .eventsMissed: await self.load()
                default: break
                }
            }
        }
    }
    public func stopListening() { listener?.cancel(); listener = nil }

    public func apply(_ event: EngineEvent) {
        if case .noticesChanged(let changed, let gone) = event { notices = notices.applying(changed, gone: gone) }
    }

    /// The person opened the list: every notice is seen (as the desktop does).
    public func openedList() async {
        guard unseen > 0 else { return }
        notices = notices.map { var n = $0; n.seen = true; return n }
        // An unstructured task: the engine gets it even when the sheet closes meanwhile.
        let c = client
        await Task { try? await c.noticesSeen(id: nil) }.value
    }

    public func dismiss(_ id: String) async {
        notices.removeAll { $0.id == id }
        do { try await client.noticesDismiss(id: id) } catch { await load() }
    }

    public func dismissAll() async {
        notices = []
        do { try await client.noticesDismiss(id: nil) } catch { await load() }
    }
}
