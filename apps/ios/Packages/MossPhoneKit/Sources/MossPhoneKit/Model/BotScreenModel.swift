import Foundation
import Observation
import UIKit

/// What a bot does on a screen, for its page: the newest picture it took itself, about one a second at most, and where it can be taken over. Nothing is streamed
/// for it.
@MainActor @Observable
final class BotScreenModel {
    /// What it does now; nil: it uses no app and no screen.
    private(set) var now: BotScreenNow?
    /// The newest picture, kept while no newer one came.
    private(set) var image: UIImage?
    /// The environment can't be reached now.
    private(set) var away = false
    /// It was asked at least once.
    private(set) var read = false
    /// The environment whose screen it is, by its name, where that isn't the one the phone is connected to.
    private(set) var on: String?

    @ObservationIgnored let bot: Bot
    @ObservationIgnored private let client: any EngineClient
    @ObservationIgnored private var number: UInt64?
    @ObservationIgnored private var asking = false

    init(bot: Bot, client: any EngineClient) { self.bot = bot; self.client = client }

    /// Follows it for as long as the page is looked at: at once when the environment says that something changed, and by asking, as another environment's word
    /// doesn't come here.
    func follow() async {
        let events = await client.events()
        let hears = Task { [weak self] in
            for await e in events {
                guard let self, !Task.isCancelled else { return }
                if case .botScreenChanged(let bot) = e, bot == self.bot.id { await self.look() }
            }
        }
        defer { hears.cancel() }
        while !Task.isCancelled {
            await look()
            try? await Task.sleep(for: now == nil ? .seconds(4) : .seconds(1))
        }
    }

    func look() async {
        guard !asking else { return }
        asking = true
        defer { asking = false }
        let hosts = await client.hosts()
        let here = hosts.first(where: \.isActive)?.name
        /// By its name, or nil for the one the phone is connected to.
        func place(_ name: String) -> String? { name.isEmpty || here == nil || name.lowercased() == here!.lowercased() ? nil : name }
        // Where it works now first, then where it runs, then the person's other environments: a bot may be attached to any of them.
        var places: [String?] = now == nil ? [] : [on]
        for p in [bot.computer.flatMap(place), nil] + hosts.filter({ $0.reachable != false }).map({ place($0.name) }) where !places.contains(p) { places.append(p) }
        var reached = false
        for p in places {
            if Task.isCancelled { return }
            do {
                let found = try await client.botScreen(bot: bot.id, after: p == on ? number : nil, on: p)
                reached = true
                guard let found else { continue }
                show(found, on: p)
                return
            } catch is ScreenNotOffered { reached = true } catch is ScreenRefused { reached = true } catch { continue }
        }
        guard !Task.isCancelled else { return }
        now = nil; image = nil; number = nil; on = nil
        away = !reached; read = true
    }

    private func show(_ found: BotScreenNow, on place: String?) {
        if place != on { image = nil; number = nil }
        on = place
        if let data = found.picture, let new = UIImage(data: data) { image = new; number = found.number }
        now = found
        away = false; read = true
    }

    /// The screen it works on, as the person takes it over.
    func takeOver() -> ScreenDisplaysModel { ScreenDisplaysModel(client: client, on: on, bot: bot.id) }

    /// The app and, where it isn't the connected one, the environment.
    var place: String { [now.map { $0.app ?? phoneText("Whole screen") }, on].compactMap(\.self).joined(separator: " · ") }
    /// What it does; the app where it doesn't say.
    var title: String { now?.doing ?? now?.app ?? phoneText("Whole screen") }
}
