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

    /// There is a screen to take over there. One that is refused counts as well: the page it opens says why.
    private(set) var canTakeOver = false
    @ObservationIgnored private var learned = false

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
        now = nil; image = nil; number = nil; on = nil; canTakeOver = false; learned = false
        away = !reached; read = true
    }

    private func show(_ found: BotScreenNow, on place: String?) {
        if place != on { image = nil; number = nil; canTakeOver = false; learned = false }
        on = place
        if let data = found.picture, let new = UIImage(data: data) { image = new; number = found.number }
        now = found
        away = false; read = true
        if !learned { learned = true; Task { await learn(place) } }
    }

    /// Asked once for as long as the bot is at work there; again when it couldn't be asked.
    private func learn(_ place: String?) async {
        var can: Bool?
        do { can = !(try await client.computerDisplays(on: place)).displays.isEmpty } catch is ScreenNotOffered { can = false } catch is ScreenRefused { can = true } catch {}
        guard now != nil, on == place else { return }
        if let can { canTakeOver = can } else { learned = false }
    }

    /// The screen it works on, as the person takes it over.
    func takeOver() -> ScreenDisplaysModel { ScreenDisplaysModel(client: client, on: on, bot: bot.id) }

    /// What it does, in one line; where the bot said none, what it uses.
    var title: String { now?.doing ?? now?.app.map { phoneText("Using {0}", $0) } ?? phoneText("Using this computer") }
}
