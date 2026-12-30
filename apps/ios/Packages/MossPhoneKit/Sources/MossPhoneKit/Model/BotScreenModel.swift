import Foundation
import Observation
import UIKit

/// What a bot or a coding session does on a screen, for its page: the newest picture it took itself, about one a second at most, and where it can be taken over. Nothing is streamed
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

    /// There is a screen to take over there, and no other device of the person has it. One that is refused counts as well: the page it opens says why.
    var canTakeOver: Bool { offered && now?.work?.taken?.mine != false }
    private var offered = false
    @ObservationIgnored private var learned = false

    /// Whose it is: the bot, or a coding session in its place, under its agent's name.
    @ObservationIgnored let bot: Bot
    @ObservationIgnored let session: Bool
    /// The environment the card that opened the page is about: it alone is asked, so that the page never shows another one than the card did.
    @ObservationIgnored private let at: String?
    @ObservationIgnored private let client: any EngineClient
    @ObservationIgnored private var number: UInt64?
    // Taking over and giving back can change the holder without changing the picture's number.
    // Order replies by the look that asked for them, across polls, explicit looks and events.
    @ObservationIgnored private var requested = 0
    @ObservationIgnored private var displayed = 0
    @ObservationIgnored private var looking = 0

    init(bot: Bot, session: Bool = false, at: String? = nil, client: any EngineClient) { self.bot = bot; self.session = session; self.at = at; self.client = client }
    convenience init(source: ConversationModel.Source, at: String? = nil, client: any EngineClient) {
        switch source {
        case .bot(let b): self.init(bot: b, at: at, client: client)
        case .session(let s): self.init(bot: Bot(id: s.id, name: AgentLook.of(s.backend).name, computer: s.computer, mainSession: s.id), session: true, at: at, client: client)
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
        if let at {
            let here = await client.hosts().first(where: \.isActive)?.name
            guard !Task.isCancelled, request >= displayed else { return }
            let place = here?.lowercased() == at.lowercased() ? nil : at
            switch await ask(place, request) {
            case .here(let found): show(found, on: place, request: request)
            case .nothing: rest(away: false, request: request)
            case .away: rest(away: true, request: request)
            }
            return
        }
        if now != nil {
            // Where it works now, alone.
            let place = on
            if case .here(let found) = await ask(place, request) { show(found, on: place, request: request); return }
            guard !Task.isCancelled, request >= displayed else { return }
        }
        let hosts = await client.hosts()
        guard !Task.isCancelled, request >= displayed else { return }
        let here = hosts.first(where: \.isActive)?.name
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
        guard at == nil, now == nil || on == nil else { return }
        requested += 1
        let request = requested
        if case .here(let found) = await ask(nil, request) { show(found, on: nil, request: request) }
    }

    private enum Told { case here(BotScreenNow), nothing, away }
    private struct Answer { let place: String?, told: Told }
    private func ask(_ place: String?, _ request: Int) async -> Told {
        do {
            let after = place == on ? number : nil
            let found = session || at != nil ? try await atWork(after: after, on: place) : try await client.botScreen(bot: bot.id, after: after, on: place)
            return found.map(Told.here) ?? .nothing
        } catch is ScreenNotOffered { return .nothing } catch is ScreenRefused where at == nil { return .nothing } catch {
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
        now = nil; image = nil; number = nil; on = nil; offered = false; learned = false
        away = gone; read = true
    }

    private func show(_ found: BotScreenNow, on place: String?, request: Int) {
        guard !Task.isCancelled, request >= displayed else { return }
        displayed = request
        if place != on { image = nil; number = nil; offered = false; learned = false }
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
        if let can { offered = can } else { learned = false }
    }

    /// The screen it works on, as the person takes it over.
    func takeOver() -> ScreenDisplaysModel { ScreenDisplaysModel(client: client, on: on, from: worker) }

    /// Whose work it is, as the environments name it.
    private var worker: ScreenWorker { session ? .session(bot.id) : .bot(bot.id) }
    /// What a coding session, or the bot of a card, does there. In MOSS's own browser it is shown as that tab, and not here.
    private func atWork(after: UInt64?, on place: String?) async throws -> BotScreenNow? {
        guard let (work, picture) = try await client.screenWork(worker, after: after, on: place), work.on != .browser else { return nil }
        return BotScreenNow(whole: work.on == .screen, app: work.app, doing: work.doing, number: picture?.number ?? work.picture, picture: picture?.jpeg, pointer: work.pointer, taken: work.taken != nil, work: work)
    }

    /// What it does, in one line; where the bot said none, what it uses; and while a device of the person has it, that.
    var title: String {
        if let work = now?.work, let taken = work.taken { return taken.mine ? phoneText("{0} waits until you give it back", bot.name) : ComputerInUse.words(bot.name, work) }
        return now?.doing ?? now?.app.map { phoneText("Using {0}", $0) } ?? phoneText("Using this environment")
    }
}
