import Foundation
import CoreGraphics
import Observation

/// Why a card on the screen can no longer be answered.
public enum CardNote: Equatable, Sendable {
    case expired
    case answeredElsewhere
    case failed
    /// The computer turned the answer away, and said why (its words, cleaned).
    case refused(String)
    public var text: String {
        switch self {
        case .expired: return "This card expired before it was answered."
        case .answeredElsewhere: return "Already answered on another device."
        case .failed: return "That didn't work. The card is still waiting."
        case .refused(let why): return phoneText("Your environment didn't take that answer: {0}", why)
        }
    }
}

/// The cards waiting for the person. Which of them this app shows is the client's answer (`shows(_:in:)`).
@MainActor @Observable
public final class CardsModel {
    let privateEntries: PrivateEntries
    /// The icons of the apps its cards ask about.
    public let icons: AppIcons
    /// The cards that ask to unlock an environment's screen.
    let unlocks: UnlockCards
    public private(set) var cards: [Card] = []
    public private(set) var answering: Set<String> = []
    public private(set) var notes: [String: CardNote] = [:]
    public private(set) var loadFailed = false
    public private(set) var loaded = false
    /// The environment asking, named when this phone has more than one.
    private var asking: String?
    /// What a card that is no bot's and no session's stands under: its environment, where there is more than one.
    public func place(of card: Card) -> String? { asking.map { card.computer ?? $0 } }
    @ObservationIgnored private let client: EngineClient
    @ObservationIgnored private let app: PhoneApp
    @ObservationIgnored private let now: @Sendable () -> Int64
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private var answeredHere: Set<String> = []
    /// Cards whose buttons wait: just arrived, changed, or moved because one above them left. A press can't land on a
    /// card that slid under the finger; the model refuses an answer inside the wait, whatever the view shows.
    public private(set) var settling: Set<String> = []
    @ObservationIgnored private var settleTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let settleWait: Duration
    /// The cut fields the person has opened, per card: a card is answered only once every cut field was on screen.
    public private(set) var opened: [String: Set<String>] = [:]

    /// The cards the view reported on screen whole, by id and hash: its heading has been on screen. A card is one column
    /// with its buttons last, so a person at the buttons who has seen the heading has had every field in between on screen
    /// (a tall card opened at its bottom has not). An approve is refused until this report, by default: never before it.
    public private(set) var sighted: Set<String> = []
    nonisolated private static func key(_ c: Card) -> String { c.id + "#" + c.hash }

    // MARK: Cards whose answers stand beside their words
    //
    // Their words scroll over the answers, so nobody passes them on the way to the buttons. One question decides for them: is the last line of the words in
    // sight? Words that don't scroll have it in sight from the start. What stands where is kept here as it is now, and the question is asked again whenever
    // something of it changes. Beside that a slow look (`net`) reads the place itself while a card stands unread in front, so no report can be missed.
    // Nothing here is watched by a view but the answer: asking draws nothing.

    /// How a card stands in one place: which card (id and hash), whether its words scroll and their last line is in sight, and whether the place is in front.
    public struct Standing: Equatable, Sendable {
        public var card: String
        /// The height of its words, and what of it their place shows.
        public var height: CGFloat
        public var room: CGFloat
        public var scrolls: Bool
        public var endInSight: Bool
        public var inFront: Bool
        /// What the person opened in it (Details, a part cut short): its words are longer for that, and stay read.
        public var unfolded: String
        public init(_ card: Card, height: CGFloat, room: CGFloat, scrolls: Bool, endInSight: Bool, inFront: Bool, unfolded: String = "") {
            self.unfolded = unfolded
            self.card = CardsModel.key(card); self.height = height; self.room = room; self.scrolls = scrolls; self.endInSight = endInSight; self.inFront = inFront
        }
    }
    @ObservationIgnored private var standing: [String: Standing] = [:]
    @ObservationIgnored private var eyes: [String: CardEye] = [:]
    private var beside: Set<String> = []
    /// The ones among them whose words scroll, for what they say they wait for.
    private var scrolling: Set<String> = []
    /// The cards whose last line was in sight, by id and hash, and how they stood then. It holds for that much room: a card that stood whole and is cut
    /// short by a smaller place or larger letters, there or where its view was made anew, has to be read to its end again.
    private var ended: [String: Seen] = [:]
    private struct Seen: Equatable {
        let height: CGFloat, room: CGFloat, whole: Bool, unfolded: String
        func holds(for now: Standing) -> Bool { now.unfolded != unfolded || (now.height <= height + 1 && now.room >= room - 1) }
    }
    @ObservationIgnored private var looking: Task<Void, Never>?
    /// Waits for the next presented frame. Rows without a screen give their own.
    @ObservationIgnored var nextFrame: @MainActor () async -> Void = { await FrameClock.presented() }
    @ObservationIgnored private var net: Task<Void, Never>?
    /// How often the slow look reads the place, at most.
    @ObservationIgnored var netEvery = Duration.milliseconds(250)

    /// The view's word: the card stands so in `place` now.
    func stands(_ place: String, _ now: Standing, eye: CardEye? = nil) {
        if !beside.contains(now.card) { beside.insert(now.card) }
        if scrolling.contains(now.card) != now.scrolls { if now.scrolls { scrolling.insert(now.card) } else { scrolling.remove(now.card) } }
        eyes[place] = eye
        put(now, in: place)
        ask()
    }
    /// What stands in a place now; what was read there holds or is over.
    private func put(_ now: Standing, in place: String) {
        standing[place] = now
        if now.inFront, !now.endInSight, let seen = ended[now.card], !seen.holds(for: now) {
            ended[now.card] = nil
            // What was open in it counted with the whole card.
            if seen.whole, let card = cards.first(where: { Self.key($0) == now.card }) { readToEnd.subtract(openedParts(card)) }
        }
    }
    /// How the cards stand and what was seen of them, for a row that fails.
    var standings: String { "stands \(standing.values.map { $0 }) seen \(ended) eyes \(eyes.values.map(\.seesIt))" }
    func leaves(_ place: String) { standing[place] = nil; eyes[place] = nil }

    private func inSight(_ s: Standing) -> Card? {
        guard appActive, s.inFront, s.endInSight else { return nil }
        return cards.first { Self.key($0) == s.card }
    }
    /// The parts opened of a card whose words don't scroll: with its last line in sight all of them are.
    private func openedParts(_ card: Card) -> [String] {
        card.cutFields.filter { opened[card.id]?.contains($0) == true }.flatMap { $0 == Card.childrenField ? (card.children ?? []).map { Self.boxField($0.id) } : [$0] }.map { Self.key(card, $0) }
    }
    private var unanswered: Bool {
        standing.values.contains { s in
            guard let card = inSight(s) else { return false }
            return ended[s.card]?.holds(for: s) != true || !s.scrolls && !openedParts(card).allSatisfy(readToEnd.contains)
        }
    }
    /// Asks at each presented frame while a card stands with its last line in sight and isn't counted yet. It counts once it stood the same through a frame.
    private func ask() {
        watch()
        guard looking == nil, unanswered else { return }
        looking = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            var before: ([String: Standing], [String: Set<String>])?
            while let self, self.unanswered, !Task.isCancelled {
                let frame = self.nextFrame
                await frame()
                // A yes needs the screen's own word too: where the last line isn't in what is shown, the place is put right.
                for (place, s) in self.standing where s.inFront && s.endInSight && self.eyes[place]?.seesIt == false {
                    var right = s
                    right.endInSight = false
                    self.put(right, in: place)
                }
                let now = (self.standing, self.opened)
                if let before, before == now { self.count() }
                before = now
            }
            self?.looking = nil
        }
    }
    private func count() {
        for s in standing.values {
            guard let card = inSight(s) else { continue }
            if ended[s.card]?.holds(for: s) != true { ended[s.card] = Seen(height: s.height, room: s.room, whole: !s.scrolls, unfolded: s.unfolded) }
            let parts = s.scrolls ? [] : openedParts(card)
            if !parts.allSatisfy(readToEnd.contains) { readToEnd.formUnion(parts) }
        }
    }
    /// The places in front with a card that isn't counted yet.
    private var unread: [String] {
        guard appActive else { return [] }
        return standing.filter { _, s in s.inFront && ended[s.card] == nil && cards.contains { Self.key($0) == s.card } }.map(\.key)
    }
    /// The slow look: where the last line stood in sight at two of them though nobody said so, the place is put right and asked about.
    private func watch() {
        guard net == nil, !unread.isEmpty else { return }
        net = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            var seen: Set<String> = []
            while let wait = self?.netEvery {
                await OwnQueue.link.pause(for: wait)
                guard let self else { return }
                let open = self.unread
                if open.isEmpty { break }
                let now = Set(open.filter { self.eyes[$0]?.seesIt == true })
                for place in now.intersection(seen) where self.standing[place]?.endInSight == false {
                    self.standing[place]?.endInSight = true
                    self.ask()
                }
                seen = now
            }
            self?.net = nil
        }
    }

    public init(client: EngineClient, app: PhoneApp, now: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
                settleWait: Duration = .milliseconds(1200)) {
        privateEntries = PrivateEntries(client: client)
        icons = AppIcons(client: client)
        unlocks = UnlockCards(client: client)
        self.client = client; self.app = app; self.now = now; self.settleWait = settleWait
    }
    // MARK: What counts as on screen
    //
    // A report counts only if it was made on a surface (one screen holding cards) the person is looking at in its
    // settled place, and the surface stayed so until a frame was presented after it:
    //  (a) a surface is settled only once its content size AND its visible rect have held unchanged through a presented
    //      frame (so the conversation placed at its bottom, rows measured, nothing moving it);
    //  (b) nothing counts while the app is not active, or while the surface is covered or not in front;
    //  (c) a change of the content's size, or a move of the offset the person didn't make (an anchor, a scroll-to, a
    //      re-placing), unsettles the surface and drops what was reported in that pass. While the person scrolls (a drag
    //      or its deceleration) the offset moves under their eyes: those moves don't unsettle it.

    /// What the scroll view showed: its content's size and the visible rect (in content coordinates, less the bars).
    public struct SurfaceLayout: Equatable, Sendable {
        public var contentSize: CGSize
        public var visible: CGRect
        public init(contentSize: CGSize, visible: CGRect) { self.contentSize = contentSize; self.visible = visible }
    }
    private struct Surface {
        var layout: SurfaceLayout?
        /// The layout the surface must still show at the next presented frame to settle.
        var candidate: SurfaceLayout?
        var settled = false
        var inFront = false
        var generation = 0
        var pending: [(Int, Report)] = []
    }
    private enum Report { case sighted(Card), readEnd(String, Card) }
    @ObservationIgnored private var surfaces: [String: Surface] = [:]
    @ObservationIgnored private var ticketGeneration: [Int: Int] = [:]
    @ObservationIgnored private var nextTicket = 0
    public private(set) var appActive = true
    /// The surfaces presented now: settled, in front, the app active. Only their viewport is handed to the cards.
    public private(set) var presentedSurfaces: Set<String> = []
    /// How often a surface came to stand presented. It can leave and come back between two draws of the view, which then sees no change of the viewport;
    /// this count still changes, so what was reported before, and dropped with the surface's old place, is reported again.
    public private(set) var presentations: [String: Int] = [:]
    /// Per surface, the frame it waits for: the view presents a frame and answers `framePresented(_:ticket:)`.
    public private(set) var frameRequest: [String: Int] = [:]

    public func isPresented(_ surface: String) -> Bool { presentedSurfaces.contains(surface) }

    /// The view's word: the surface is in front (its screen showing, nothing over it) or not.
    public func surface(_ id: String, inFront: Bool) {
        var s = surfaces[id] ?? Surface()
        s.inFront = inFront
        surfaces[id] = s
        unsettle(id)
    }
    /// The scroll view's latest layout. A size change, or a move the person didn't make, unsettles the surface.
    public func layout(_ id: String, _ layout: SurfaceLayout, userScrolling: Bool) {
        var s = surfaces[id] ?? Surface()
        let old = s.layout
        s.layout = layout
        surfaces[id] = s
        if old == nil || old?.contentSize != layout.contentSize || (old?.visible != layout.visible && !userScrolling) {
            unsettle(id)
        } else if userScrolling, !s.settled {
            // Scrolled by the person before it settled: settle on where they are.
            surfaces[id]?.candidate = layout
        }
    }
    /// The surface left the screen (or its conversation is reloaded): nothing from it counts.
    public func surfaceGone(_ id: String) {
        surfaces[id] = nil; presentedSurfaces.remove(id); presentations[id] = nil; frameRequest[id] = nil
    }
    /// The app's scene phase, said by the app's root alone (`CardsHearTheApp`): only an active app's surfaces count.
    public func setAppActive(_ active: Bool) {
        guard active != appActive else { return }
        appActive = active
        if active, app == .moss { privateEntries.reload() }
        for id in surfaces.keys { unsettle(id) }
        ask()
    }
    private func unsettle(_ id: String) {
        guard var s = surfaces[id] else { return }
        s.generation += 1
        s.settled = false
        s.pending = []
        s.candidate = s.layout
        surfaces[id] = s
        presentedSurfaces.remove(id)
        if s.inFront && appActive { requestFrame(id) } else { frameRequest[id] = nil }
    }
    private func requestFrame(_ id: String) {
        nextTicket += 1
        ticketGeneration[nextTicket] = surfaces[id]?.generation
        frameRequest[id] = nextTicket
    }

    /// The view's report: this card, as it is now (id and hash), has been on screen from its heading, on `surface`. It
    /// counts at the next presented frame, if the surface is still settled and unchanged then.
    public func sighted(_ card: Card, on surface: String) { hold(.sighted(card), on: surface) }
    /// The view's report: the end of an opened field of this card (as it is now) has been on screen, on `surface`.
    public func readEnd(_ field: String, of card: Card, on surface: String) { hold(.readEnd(field, card), on: surface) }
    private func hold(_ report: Report, on id: String) {
        guard appActive, presentedSurfaces.contains(id), var s = surfaces[id] else { return }
        s.pending.append((s.generation, report))
        surfaces[id] = s
        requestFrame(id)
    }
    /// `present` for a surface's request, in a task that goes on after each frame also while the system holds Swift's shared threads: without it a card
    /// would take no yes then.
    func frames(for id: String, from first: Int, frame: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        Task(executorPreference: OwnQueue.link) { @MainActor in await self.present(id, from: first, frame: frame) }
    }
    /// Answers a surface's request for a frame, and any that was made while that frame was on its way. A view is told once of what changes twice in one
    /// frame, so the later request may reach nobody: it is found here, or the surface would never settle and the card take no yes.
    func present(_ id: String, from first: Int, frame: @MainActor () async -> Void) async {
        var ticket = first
        while true {
            await frame()
            guard !Task.isCancelled else { return }
            framePresented(id, ticket: ticket)
            guard let next = frameRequest[id], next != ticket else { return }
            ticket = next
        }
    }
    /// The view's word that a frame was presented after the request `ticket`. A request made before the surface last
    /// changed is stale and ignored. An unsettled surface whose layout held settles; a settled one counts its reports.
    public func framePresented(_ id: String, ticket: Int) {
        let gen = ticketGeneration.removeValue(forKey: ticket)
        guard var s = surfaces[id], gen == s.generation else { return }
        if frameRequest[id] == ticket { frameRequest[id] = nil }
        guard appActive, s.inFront else { return }
        if !s.settled {
            guard let l = s.layout, l == s.candidate, l.contentSize.height > 0 else { return }
            s.settled = true
            surfaces[id] = s
            presentedSurfaces.insert(id)
            presentations[id, default: 0] += 1
            return
        }
        let held = s.pending; s.pending = []
        surfaces[id] = s
        for (g, report) in held where g == s.generation {
            switch report {
            case .sighted(let card): if cards.contains(card) { sighted.insert(Self.key(card)) }
            case .readEnd(let field, let card):
                // A box of a cut checkbox list counts once that list is opened; any other field once it is.
                let owner = field.hasPrefix(Card.childrenField + "/") ? Card.childrenField : field
                if cards.contains(card), opened[card.id]?.contains(owner) == true { readToEnd.insert(Self.key(card, field)) }
            }
        }
    }

    /// Why its approve buttons don't answer now, in one line for the card, or nil when they do. (Deny waits only out the
    /// moment after a card shows or changes: refusing is always possible.)
    public func waitReason(_ card: Card) -> String? {
        if card.broken != nil || note(for: card) != nil { return nil }
        if settling.contains(card.id) { return "Wait a moment: this card just arrived or changed." }
        let byItsEnd = beside.contains(Self.key(card))
        if !byItsEnd, !sighted.contains(Self.key(card)) { return "Scroll up to the top of this card first: answer only what you have seen." }
        let n = card.cutFields.subtracting(opened[card.id] ?? []).count
        if n > 0 { return n == 1 ? "Open the part cut short above first." : phoneText("Open the {0} parts cut short above first.", n) }
        if !seenWhole(card) { return "Scroll through what you opened, to its end, first." }
        if byItsEnd, ended[Self.key(card)] == nil {
            return scrolling.contains(Self.key(card)) ? "Scroll to the end of the card first." : "Wait a moment: this card just arrived or changed."
        }
        return nil
    }

    /// The cut fields whose LAST line has been on screen after they were opened, by card id, hash and field (the view's
    /// report). Opening is not enough: what grows out of sight was not read.
    public private(set) var readToEnd: Set<String> = []
    private static func key(_ c: Card, _ field: String) -> String { c.id + "#" + c.hash + "#" + field }

    /// Every cut field of the card was opened and read to its end (or it has none).
    /// A cut field counts once its end has been on screen; a cut list of checkboxes only once EVERY box has been, each in
    /// a settled frame (a fast scroll to its end could skip the middle boxes, ticked by default on a group card).
    public func seenWhole(_ card: Card) -> Bool {
        card.cutFields.allSatisfy { field in
            guard field == Card.childrenField else { return readToEnd.contains(Self.key(card, field)) }
            return (card.children ?? []).allSatisfy { readToEnd.contains(Self.key(card, Self.boxField($0.id))) }
        }
    }
    /// The read mark of one checkbox of a cut list.
    private static func boxField(_ child: String) -> String { Card.childrenField + "/" + child }
    /// The person opened a cut field: it counts only once its end has been on screen, so an approve waits again. Opening
    /// the checkboxes forgets which boxes were seen: each is seen again in the opened list.
    public func open(_ field: String, of card: Card) {
        opened[card.id, default: []].insert(field)
        readToEnd.remove(Self.key(card, field))
        if field == Card.childrenField { for c in card.children ?? [] { readToEnd.remove(Self.key(card, Self.boxField(c.id))) } }
        ask()
    }
    /// The view's report: this checkbox of an opened cut list (of the card as it is now) has been on screen, on `surface`.
    public func boxSeen(_ child: String, of card: Card, on surface: String) {
        guard (card.children ?? []).contains(where: { $0.id == child }) else { return }
        hold(.readEnd(Self.boxField(child), card), on: surface)
    }
    /// Whether this option answers now. A broken card is only ever refused. Every option: not inside the moment after it showed or changed, not
    /// busy, nothing noted. An approve also: on screen from its heading (the view's report) and every cut part opened.
    public func mayAnswer(_ card: Card, with option: CardOption) -> Bool {
        guard card.broken == nil || option.kind == .deny, !settling.contains(card.id), !answering.contains(card.id), note(for: card) == nil else { return false }
        return option.kind == .deny || ((beside.contains(Self.key(card)) ? ended[Self.key(card)] != nil : sighted.contains(Self.key(card))) && seenWhole(card))
    }
    /// Whether its approve options answer now (the strictest of its buttons).
    public func mayAnswer(_ card: Card) -> Bool {
        mayAnswer(card, with: CardOption(id: "approve", kind: .approve, label: ""))
    }

    private func settle(_ ids: some Sequence<String>) {
        for id in ids {
            settleTasks[id]?.cancel()
            settling.insert(id)
            let wait = settleWait
            settleTasks[id] = Task { [weak self] in
                await OwnQueue.link.pause(for: wait)
                guard !Task.isCancelled else { return }
                self?.settling.remove(id); self?.settleTasks[id] = nil
            }
        }
    }
    /// The list became `new`: cards that arrived, changed, or now sit somewhere else wait a moment.
    /// Broken cards the person put away (by id and content): no answer can settle them, so they would come back with every read.
    private var putAway: Set<String> = []
    private func replace(with next: [Card]) {
        let new = next.filter { !putAway.contains(Self.key($0)) }
        let old = cards
        var moved: [String] = [], anew = false
        for (i, c) in new.enumerated() {
            if let j = old.firstIndex(where: { $0.id == c.id }) {
                if old[j] != c { moved.append(c.id); opened[c.id] = nil; anew = true; for k in [Self.key(old[j])] { sighted.remove(k); ended[k] = nil } }
                else if j != i { moved.append(c.id) }
            } else if loaded { moved.append(c.id) }
        }
        cards = new
        // A card read again has to be seen again. Where nothing of it moved no view would say so by itself: each place settles anew and its cards report again.
        if anew { for id in surfaces.keys { unsettle(id) } }
        for gone in old where !new.contains(where: { $0.id == gone.id }) { sighted.remove(Self.key(gone)); ended[Self.key(gone)] = nil; beside.remove(Self.key(gone)); scrolling.remove(Self.key(gone)) }
        for id in Set(old.map(\.id)).subtracting(new.map(\.id)) { opened[id] = nil; settleTasks[id]?.cancel(); settleTasks[id] = nil; settling.remove(id) }
        settle(moved)
        ask()
        unlocks.keepOnly(Set(new.map(\.id)))
    }

    /// Cards still waiting for an answer (not expired, not answered elsewhere).
    public var waitingCount: Int { cards.filter { note(for: $0) == nil }.count }

    /// The cards that wait and are no bot's and no session's (a plugin to allow, a setting, a device): no conversation shows them.
    public var loose: [Card] { cards.filter { $0.bot == nil && $0.session == nil && note(for: $0) == nil } }

    /// The state a card is in: a note when it can't be answered.
    public func note(for card: Card) -> CardNote? {
        if let n = notes[card.id] { return n }
        if card.expiresAt <= now() { return .expired }
        return nil
    }

    public func load() async {
        do {
            let all = try await client.cards()
            var mine: [Card] = []
            for c in all where await client.shows(c, in: app) { mine.append(c) }
            replace(with: mine)
            let hosts = await client.hosts()
            asking = hosts.count > 1 ? hosts.first(where: \.isActive)?.name : nil
            // A card we hold but the engine no longer lists was settled elsewhere.
            loadFailed = false
        } catch { loadFailed = true }
        loaded = true
    }

    public func start() {
        guard listener == nil else { return }
        listener = Task(executorPreference: OwnQueue.link) { @MainActor [weak self] in
            guard let self else { return }
            let stream = await client.events()
            if app == .moss { privateEntries.reload() }
            await self.load()
            for await event in stream {
                await self.apply(event)
                if case .connection(.connected) = event { await self.load() }
            }
        }
    }
    public func stopListening() { listener?.cancel(); listener = nil; privateEntries.clear() }

    public func apply(_ event: EngineEvent) async {
        switch event {
        case .secretPromptsChanged, .eventsMissed, .connection(.connected):
            if app == .moss { privateEntries.reload() }
        case .connection:
            privateEntries.lost()
        case .hostChanged:
            privateEntries.clear()
        case .cardRequested(let c):
            guard await client.shows(c, in: app) else { break }
            // The same card again with new content replaces the one on screen, in its place (never stale text whose press fails).
            var next = cards
            if let i = next.firstIndex(where: { $0.id == c.id }) { if next[i] != c { next[i] = c; notes[c.id] = nil } }
            else { next.append(c) }
            replace(with: next)
        case .cardResolved(let id):
            if answeredHere.contains(id) { replace(with: cards.filter { $0.id != id }) }
            else if cards.contains(where: { $0.id == id }) { notes[id] = .answeredElsewhere }
        default: break
        }
    }

    /// A plugin OK's checkboxes as the person has them now, per card as it is now (id and hash): new content starts again
    /// from the engine's own defaults.
    public private(set) var ticked: [String: Set<String>] = [:]
    /// Whether this checkbox of the card is ticked now.
    public func isTicked(_ child: String, of card: Card) -> Bool { (ticked[Self.key(card)] ?? card.checkedByDefault).contains(child) }
    /// Ticks or unticks one of the card's checkboxes (only one it has).
    public func toggle(_ child: String, of card: Card) {
        guard cards.contains(card), (card.children ?? []).contains(where: { $0.id == child }), !answering.contains(card.id) else { return }
        var set = ticked[Self.key(card)] ?? card.checkedByDefault
        if set.contains(child) { set.remove(child) } else { set.insert(child) }
        ticked[Self.key(card)] = set
    }
    /// What an answer carries: a no, nothing; any other answer, the ticked checkboxes.
    func children(for card: Card, with option: CardOption) -> [String] {
        guard option.kind != .deny, let kids = card.children, !kids.isEmpty else { return [] }
        return kids.map(\.id).filter { isTicked($0, of: card) }
    }

    public func answer(_ card: Card, with option: CardOption) async { await answer(card, with: option, password: nil) }
    /// With the password typed on a card that asks to unlock a screen: it goes first, sealed, and the answer only once it was right. Whether it is kept is the
    /// answer's to say.
    func answer(_ card: Card, with option: CardOption, password: String?) async {
        // Only the card as it is on screen now, whole, every cut field opened, and not inside its wait.
        guard cards.contains(card), mayAnswer(card, with: option) else { return }
        answering.insert(card.id)
        defer { answering.remove(card.id) }
        if let about = unlocks.about[card.id], about.field, option.kind == .approve, password != nil || about.asks(for: option) {
            guard let password, await unlocks.enter(password, for: card), cards.contains(card) else { return }
        }
        do {
            answeredHere.insert(card.id)
            try await client.answer(card: card, option: option, children: children(for: card, with: option))
            replace(with: cards.filter { $0.id != card.id })
            notes[card.id] = nil
            if option.kind != .deny { await findSetUp(card) }
        } catch let e as CardAnswerError {
            answeredHere.remove(card.id)
            switch e {
            case .expired: notes[card.id] = .expired
            case .answeredElsewhere: notes[card.id] = .answeredElsewhere
            case .refused(let why): notes[card.id] = .refused(why)
            // The new card is drawn in its place (its event comes with it); nothing is noted on it.
            case .changed, .notShownWhole: break
            }
        } catch {
            answeredHere.remove(card.id)
            notes[card.id] = .failed
        }
    }

    /// The connector a yes given on this phone wants to set up: its page opens, and this is empty again.
    public private(set) var setUpAsked: SetUpPlace?
    public func setUpOpened() { setUpAsked = nil }
    /// "Set up GitHub?" leads to that connector's page, on the environment the card is of. Where that one can't be asked now, the card said where the steps are.
    private func findSetUp(_ card: Card) async {
        guard let row = card.accessRow, row.hasPrefix("connector:") else { return }
        var there: String?
        if let on = card.computer, let list = try? await client.settingsList(computer: nil), let at = list.first(where: { $0.computer == on }), !at.isSelf { there = on }
        else if let on = card.computer, await client.hosts().contains(where: { !$0.isActive && $0.name == on }) { return }
        let plugins = (try? await client.host(.plugins(there: there))) ?? []
        setUpAsked = plugins.first { $0.setUp?.connector == String(row.dropFirst("connector:".count)) }.map { SetUpPlace(plugin: $0.id, there: there) }
    }

    /// Takes a settled card off the screen.
    public func dismiss(_ card: Card) {
        if card.broken != nil { putAway.insert(Self.key(card)) }
        replace(with: cards.filter { $0.id != card.id })
        notes[card.id] = nil
    }
    /// Lets a failed answer be tried again.
    public func clearFailure(_ card: Card) { if notes[card.id] == .failed { notes[card.id] = nil } }
}
