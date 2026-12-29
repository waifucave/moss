import Foundation
import Observation
import UIKit

/// What a bot or a coding session does on a screen, for its page and for the card in its conversation (`ComputerCard`): the newest picture it took itself, about one a second at most, and where it can be taken over. Nothing is streamed
/// for it.
@MainActor @Observable
final class BotScreenModel {
    /// What it does now; nil: it uses no app and no screen.
    private(set) var now: BotScreenNow? { didSet { if uses != (now != nil) { uses = now != nil } } }
    /// The newest picture, kept while no newer one came.
    private(set) var image: UIImage? { didSet { let new = image.map { $0.size.width / max(1, $0.size.height) }; if new != shape { shape = new } } }
    /// Whether it uses anything, and its picture's width by its height: what a conversation goes by, which isn't drawn anew for each picture.
    private(set) var uses = false
    private(set) var shape: CGFloat?
    /// The environment can't be reached now.
    private(set) var away = false
    /// It was asked at least once.
    private(set) var read = false
    /// The environment whose screen it is, by its name, where that isn't the one the phone is connected to.
    private(set) var on: String?
    /// The name of the one the phone is connected to.
    private var here: String?
    /// The environment it works on, by its name.
    var place: String? { on ?? here }

    /// There is a screen to take over there. One that is refused counts as well: the page it opens says why.
    private(set) var canTakeOver = false
    @ObservationIgnored private var learned = false

    /// Whose it is: the bot, or a coding session in its place, under its agent's name.
    @ObservationIgnored let bot: Bot
    @ObservationIgnored let session: Bool
    @ObservationIgnored private let client: any EngineClient
    @ObservationIgnored private var number: UInt64?
    // Taking over and giving back can change the holder without changing the picture's number.
    // Order replies by the look that asked for them, across polls, explicit looks and events.
    @ObservationIgnored private var requested = 0
    @ObservationIgnored private var displayed = 0
    @ObservationIgnored private var looking = 0

    init(bot: Bot, session: Bool = false, client: any EngineClient) { self.bot = bot; self.session = session; self.client = client }
    convenience init(source: ConversationModel.Source, client: any EngineClient) {
        switch source {
        case .bot(let b): self.init(bot: b, client: client)
        case .session(let s): self.init(bot: Bot(id: s.id, name: AgentLook.of(s.backend).name, mainSession: s.id, computer: s.computer), session: true, client: client)
        }
    }

    /// Follows it for as long as the page is looked at: at once when the environment says that something changed, and by asking, as another environment's word
    /// doesn't come here.
    func follow() async {
        let events = await client.events()
        let hears = Task { [weak self] in
            for await e in events {
                guard let self, !Task.isCancelled else { return }
                if case .botScreenChanged(let bot) = e, bot == self.bot.id { await self.heard() }
            }
        }
        defer { hears.cancel() }
        while !Task.isCancelled {
            await look()
            try? await Task.sleep(for: now == nil ? .seconds(4) : .seconds(1))
        }
    }

    /// Every environment is asked at once and the first that has it is shown: a call to one that is off takes seconds to fail, and holds up nobody's answer.
    func look() async {
        requested += 1
        let request = requested
        looking += 1
        defer { looking -= 1 }
        if now != nil {
            // Where it works now, alone.
            let place = on
            if case .here(let found) = await ask(place, request) { show(found, on: place, request: request); return }
            guard !Task.isCancelled, request >= displayed else { return }
        }
        let hosts = await client.hosts()
        guard !Task.isCancelled, request >= displayed else { return }
        let here = hosts.first(where: \.isActive)?.name
        if self.here != here { self.here = here }
        /// By its name, or nil for the one the phone is connected to.
        func place(_ name: String) -> String? { name.isEmpty || here == nil || name.lowercased() == here!.lowercased() ? nil : name }
        // The one the phone is connected to, where the bot runs, and the person's other environments: a bot may be attached to any of them.
        var places: [String?] = [nil]
        for p in [bot.computer.flatMap(place)] + hosts.map({ place($0.name) }) where !places.contains(p) && !letBe(p) { places.append(p) }
        let (answers, say) = AsyncStream.makeStream(of: Answer?.self)
        let asks = places.map { p in Task { let told = await self.ask(p, request); say.yield(Answer(place: p, told: told)) } }
        var late: Task<Void, Never>?
        defer { asks.forEach { $0.cancel() }; late?.cancel() }
        var left = places.count, reached = false
        for await answer in answers {
            guard !Task.isCancelled, request >= displayed else { return }
            guard let answer else { rest(away: false, request: request); continue }
            switch answer.told {
            case .here(let found): show(found, on: answer.place, request: request); return
            case .nothing:
                reached = true
                if late == nil { late = Task { try? await Task.sleep(for: Self.patience); if !Task.isCancelled { say.yield(nil) } } }
            case .away: break
            }
            left -= 1
            if left == 0 { break }
        }
        rest(away: !reached, request: request)
    }

    /// The environment the phone is connected to said that something changed there. It is heard while the others are still asked.
    private func heard() async {
        guard looking > 0 else { return await look() }
        guard now == nil || on == nil else { return }
        requested += 1
        let request = requested
        if case .here(let found) = await ask(nil, request) { show(found, on: nil, request: request) }
    }

    private enum Told { case here(BotScreenNow), nothing, away }
    private struct Answer { let place: String?, told: Told }
    private func ask(_ place: String?, _ request: Int) async -> Told {
        do {
            let after = place == on ? number : nil
            let found = session ? try await client.sessionScreen(session: bot.id, after: after, on: place) : try await client.botScreen(bot: bot.id, after: after, on: place)
            return found.map(Told.here) ?? .nothing
        } catch is ScreenNotOffered { return .nothing } catch is ScreenRefused { return .nothing } catch {
            if let place, !Task.isCancelled, request >= displayed { missed[place] = .now }
            return .away
        }
    }

    /// How long the others are waited for once one said that the bot uses nothing there. What they say later still counts.
    private static let patience: Duration = .seconds(1)
    /// Another environment that couldn't be reached isn't asked again for this long: each try there takes seconds.
    private static let quiet: Duration = .seconds(30)
    @ObservationIgnored private var missed: [String: ContinuousClock.Instant] = [:]
    private func letBe(_ place: String?) -> Bool { place.flatMap { missed[$0] }.map { $0.duration(to: .now) < Self.quiet } ?? false }

    /// It uses nothing anywhere, as far as was heard; not when something was shown meanwhile.
    private func rest(away gone: Bool, request: Int) {
        guard !Task.isCancelled, request >= displayed else { return }
        displayed = request
        now = nil; image = nil; number = nil; on = nil; canTakeOver = false; learned = false
        away = gone; read = true
    }

    private func show(_ found: BotScreenNow, on place: String?, request: Int) {
        guard !Task.isCancelled, request >= displayed else { return }
        displayed = request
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

    /// The turn is over: nothing is shown any more, whatever was still asked.
    func ends() {
        requested += 1
        displayed = requested
        guard now != nil else { return }
        now = nil; image = nil; number = nil; on = nil; canTakeOver = false; learned = false
    }

    /// Who uses what, or who has it, for the card's bar.
    func line(_ name: String) -> String {
        guard let now else { return "" }
        let place = self.place ?? phoneText("your environment")
        if now.taken { return now.holder.map { phoneText("{0} has control of {1}", $0, place) } ?? phoneText("You have control of {0}", place) }
        return now.browser ? phoneText("{0} is using a browser", name) : phoneText("{0} is using {1}", name, place)
    }

    /// What it does, in one line; where the bot said none, what it uses.
    var title: String { now?.doing ?? now?.app.map { phoneText("Using {0}", $0) } ?? phoneText("Using this environment") }
}
