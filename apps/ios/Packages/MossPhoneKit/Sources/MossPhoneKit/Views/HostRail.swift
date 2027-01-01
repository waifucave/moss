import SwiftUI
import QuartzCore

/// The hosts paired with this phone, for the side panel: read when it opens, and the switch Settings > Hosts makes (hosts are
/// never merged; each keeps its own drafts and pins).
@MainActor @Observable
final class HostsRailModel {
    private let client: any EngineClient
    private(set) var hosts: [PairedHost] = []
    private(set) var switching = false
    private let app: PhoneApp
    init(client: any EngineClient, app: PhoneApp) { self.client = client; self.app = app }

    func load() async { hosts = await client.hosts() }

    func follow(whileOpen open: Bool) async {
        guard open else { return }
        let events = await client.events()
        await load()
        await withTaskExecutorPreference(OwnQueue.link) {
            for await event in events {
                if Task.isCancelled { break }
                switch event {
                case .connection, .hostsChanged: await load()
                default: break
                }
            }
        }
    }

    /// Switches to the host; the computer now active, or nil when it did not switch (or it already was the one).
    func switchTo(_ host: PairedHost) async -> PairedComputer? {
        guard !host.isActive, !switching else { return nil }
        switching = true
        defer { switching = false }
        let next: PairedComputer?
        do { next = try await client.selectHost(id: host.id) }
        catch {
            next = nil
            if !Task.isCancelled { PhoneDoors.shared.note = await HostSwitch.words(for: error, to: host.id, client, app: app) }
        }
        await load()
        return next
    }
}

/// A host's mark: its initial in a circle, filled with ink when it is the one in use; a small mark when it can't be reached.
struct HostMark: View {
    let host: PairedHost
    var size: CGFloat = 40
    var body: some View {
        Text(String(host.name.prefix(1)).uppercased())
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(host.isActive ? Color(uiColor: .systemBackground) : Color.primary)
            .frame(width: size, height: size)
            .background(host.isActive ? Color.primary : Color.primary.opacity(0.08), in: Circle())
            .overlay(alignment: .bottomTrailing) {
                if host.reachable == false {
                    MossGlyph(.bolt, size: size * 0.3)
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .frame(width: size * 0.36, height: size * 0.36)
                        .background(Theme.subtle, in: Circle())
                        .offset(x: 3, y: 3)
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

/// The person's own mark (Settings): a plain sign, like the plus and the search.
struct ProfileMark: View {
    var body: some View {
        MossGlyph(.account, size: 22).foregroundStyle(.primary)
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

extension View {
    func railButton(_ label: String, id: String, selected: Bool = false) -> some View {
        self.frame(width: 44, height: 44).contentShape(Rectangle())
            .contentShape(.hoverEffect, SignMark()).hoverEffect(.highlight)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
            .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// The highlight of a sign on the strips: a rounded square of 36 in its room of 44; a row with its name beside it wears it whole.
struct SignMark: Shape {
    static let radius: CGFloat = 10
    func path(in rect: CGRect) -> Path {
        let room = min(4, max(0, (rect.height - 36) / 2))
        return Path(roundedRect: rect.insetBy(dx: room, dy: room), cornerRadius: Self.radius, style: .continuous)
    }
}

/// Under a pointer a face grows a little, as on the desktop.
private struct GrowsUnderPointer: ViewModifier {
    @State private var over = false
    @Environment(\.accessibilityReduceMotion) private var still
    func body(content: Content) -> some View {
        content.scaleEffect(over && !still ? 1.1 : 1)
            .animation(.spring(duration: 0.22, bounce: 0.3), value: over)
            .onHover { over = $0 }
    }
}

struct HostRail: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.windowControls) private var windowControls
    /// In a window the plus and the bots stand this much higher than the system's bar, which must stay clear of the window's own buttons (it
    /// drops the plus otherwise). The plus is then just clear of those buttons once they have grown, at a press on them, to 54 points
    /// down: iPadOS says nothing to the app when they do, so nothing can move out of their way.
    private var raised: CGFloat { windowControls.height > 0 ? 12 : 0 }
    let model: BotsListModel
    let cards: CardsModel
    let current: String?
    let onPick: (Bot) -> Void
    let onBotLook: (Bot) -> Void
    let onBotSettings: (Bot) -> Void
    let onNew: () -> Void
    let onSettings: () -> Void
    static let width: CGFloat = 76
    static let space = "bot-rail"
    let onSearch: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.drawerFacesPaused) private var hidden
    @Namespace private var pick
    @Environment(\.scenePhase) private var scenePhase
    @State private var portraits: [Portrait: FaceAnimator.Frame] = [:]
    @State private var held: Held?
    /// When a hold last ended: the lift of that finger is no tap.
    @State private var letGo = 0.0
    /// The bot whose menu is open.
    @State private var menu: String?
    @State private var scroll = ScrollPosition()
    /// The height of what the panel shows between its bars, where the finger is measured, and of the whole list.
    @State private var viewHeight: CGFloat = 0
    @State private var listHeight: CGFloat = 0
    /// The list's top edge in the panel, which goes up as it scrolls.
    @State private var listTop: CGFloat = 0
    @State private var drifting: Task<Void, Never>?

    private enum Line: Identifiable {
        case bot(BotRow), line
        var id: String { if case .bot(let row) = self { row.id } else { " line" } }
    }

    /// A bot in the person's hand: the list as it stood, the finger, and where the bot would land.
    private struct Held: Equatable {
        let id: String
        let from: Int
        let places: RailPlaces
        let ids: [String]
        /// From the finger to the bot's middle.
        let grip: CGFloat
        var finger: CGFloat
        let start: CGFloat
        var landing: RailPlaces.Landing
        var moved = false
        /// Let go: on its way into its place, this far down the list.
        var settles: CGFloat?
    }

    private struct Portrait: Hashable {
        let name: String
        let face: BotFaceSpec?
        let dark: Bool
        let mood: BotFaceView.Mood
    }

    private func portrait(_ row: BotRow, waiting: Bool) -> Portrait {
        Portrait(name: row.bot.name, face: row.bot.face, dark: scheme == .dark,
                 mood: (row.bot.state ?? .idle).mood(waiting: waiting, working: row.statusLine != nil, activity: model.activity[row.id]))
    }

    private func needsAttention(_ row: BotRow) -> Bool {
        cards.privateEntries.prompts.contains { $0.bot == row.id } ||
        cards.cards.contains { ($0.bot == row.id || $0.session == row.bot.mainSession) && cards.note(for: $0) == nil }
    }

    private func prepare(_ keys: [Portrait]) async {
        let wanted = Set(keys)
        portraits = portraits.filter { wanted.contains($0.key) }
        for key in keys {
            guard !Task.isCancelled else { return }
            let look = BotFaceView.look(name: key.name, face: key.face)
            // One that lived in the panel comes back as it stood.
            if let pose = LivingFaces.shared.pose(.init(look: look, dark: key.dark), size: 40) { portraits[key] = pose; continue }
            guard portraits[key] == nil else { continue }
            let pose = await FaceAnimator.shared.portrait(name: key.name, face: key.face, look: look,
                                                          mood: key.mood.rawValue, dark: key.dark)
            guard !Task.isCancelled else { return }
            portraits[key] = pose
        }
    }

    /// Where a dot sits on a face of 40 points, from its middle: a little over the edge of that shape.
    static func dot(on shape: String?, top: Bool) -> CGSize {
        let (x, y): (CGFloat, CGFloat) = switch shape {
        case "drop", "peak": top ? (9, 11) : (15, 15)
        case "gem": (12, 12)
        case "pill": (16, 10)
        case "ball": (14, 14)
        default: (16, 16)
        }
        return CGSize(width: x, height: top ? -y : y)
    }

    private func face(_ row: BotRow) -> some View {
        let waiting = needsAttention(row)
        let state = row.bot.state ?? .idle
        let key = portrait(row, waiting: waiting)
        let selected = current == row.id
        return Button { if held == nil, menu == nil, CACurrentMediaTime() - letGo > 0.3 { onPick(row.bot) } } label: {
            // The list itself keeps only the rows near the screen. A face is not asked whether it is in view: the first rows are
            // told they are not while the list settles under its bar, and nothing tells them otherwise until it is scrolled.
            BotInPanel(bot: row.bot, mood: key.mood, pose: portraits[key])
                .frame(width: 56, height: 56)
                .modifier(GrowsUnderPointer())
                .overlay {
                    if waiting {
                        Circle().fill(Theme.waiting).frame(width: 11, height: 11).overlay(Circle().stroke(Theme.drawer, lineWidth: 2))
                            .offset(Self.dot(on: row.bot.portrait != nil ? "ball" : row.bot.face?.shape, top: true))
                    }
                }
                .overlay { if row.unread { UnreadDot(size: 10).offset(Self.dot(on: row.bot.portrait != nil ? "ball" : row.bot.face?.shape, top: false)) } }
                // In the hand it is drawn over the list. Lifted, it still stands under itself, so it never blinks; once it moves, its
                // place stays open.
                .opacity(held?.id == row.id && held?.moved == true ? 0 : 1)
                .frame(width: Self.width, height: 56)
                // The selected bot: a short bar in its colour at the panel's edge, which slides to the next pick.
                .overlay(alignment: .leading) {
                    if selected {
                        UnevenRoundedRectangle(bottomTrailingRadius: 3, topTrailingRadius: 3, style: .continuous)
                            .fill(CardPalette.botAccent(name: row.bot.name, face: row.bot.face).map { CardPalette.color($0) } ?? Color.primary)
                            .frame(width: 4, height: 30)
                            .matchedGeometryEffect(id: "pick", in: pick)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(row.bot.name)
        .accessibilityValue((waiting ? phoneText("Needs you") : row.statusLine ?? phoneText(state.rawValue)) + (row.unread ? phoneText(", unread") : "") + (model.isPinned(row.id) ? phoneText(", pinned") : ""))
        .accessibilityIdentifier("rail-bot-" + row.id)
        .accessibilityAddTraits(selected ? .isSelected : [])
        // The row itself says its choices to VoiceOver (below).
        .background { if menu == row.id { MenuDoor(items: choices(row)) { if menu == row.id { menu = nil } } } }
        .accessibilityActions {
            ForEach(choices(row), id: \.id) { item in Button(item.title, action: item.act) }
            if model.canStep(row.id, by: -1) { Button("Move up") { model.step(row.id, by: -1) } }
            if model.canStep(row.id, by: 1) { Button("Move down") { model.step(row.id, by: 1) } }
        }
    }

    private func choices(_ row: BotRow) -> [MenuDoor.Item] {
        let pinned = model.isPinned(row.id)
        return [.init(id: "rail-look-" + row.id, title: phoneText("Customize"), icon: .palette) { onBotLook(row.bot) },
                .init(id: "rail-settings-" + row.id, title: phoneText("Bot settings"), icon: .gear) { onBotSettings(row.bot) },
                .init(id: "rail-pin-" + row.id, title: pinned ? phoneText("Unpin") : phoneText("Pin"), icon: pinned ? .unpin : .pin) { model.togglePin(row.id) }]
    }

    // MARK: A bot in the hand

    private var quiet: Bool { reduceMotion || Motion.stillForTests }

    private func lift(at finger: CGFloat) {
        let ids = (model.pinned + model.others).map(\.id)
        let places = RailPlaces(count: ids.count, pinned: model.pinned.count)
        guard held == nil, menu == nil, finger > 0, finger < viewHeight,
              let from = ids.indices.first(where: { abs(listTop + places.middle($0, pinned: places.pinned) - finger) <= RailPlaces.row / 2 }) else { return }
        let id = ids[from], middle = listTop + places.middle(from, pinned: places.pinned)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        withAnimation(quiet ? nil : .snappy(duration: 0.18)) {
            held = Held(id: id, from: from, places: places, ids: ids, grip: middle - finger, finger: finger, start: finger,
                        landing: places.landing(from: from, y: places.middle(from, pinned: places.pinned)))
        }
    }

    private func follow(_ finger: CGFloat) {
        guard var next = held, next.settles == nil else { return }
        next.finger = finger
        if abs(finger - next.start) > 6 { next.moved = true }
        guard next.moved else { return }
        let landing = next.places.landing(from: next.from, y: finger + next.grip - listTop)
        if landing != next.landing { UISelectionFeedbackGenerator().selectionChanged() }
        next.landing = landing
        held = next
        drift()
    }

    /// At an edge the list goes on under the finger.
    private func drift() {
        guard drifting == nil else { return }
        drifting = Task {
            defer { drifting = nil }
            var last = CACurrentMediaTime()
            try? await Task.sleep(for: .milliseconds(16))
            while !Task.isCancelled, let now = held, now.moved, now.settles == nil {
                let time = CACurrentMediaTime(), at = -listTop
                let by = RailPlaces.drift(y: now.finger, top: 0, bottom: viewHeight) * min(0.1, time - last)
                last = time
                let to = min(max(0, listHeight - viewHeight), max(0, at + by))
                guard by != 0, abs(to - at) > 0.01 else { return }
                scroll.scrollTo(y: to)
                try? await Task.sleep(for: .milliseconds(16))
                // The finger as it is now: it may have moved on meanwhile.
                if let finger = held?.finger { follow(finger) }
            }
        }
    }

    private func drop(cancelled: Bool) {
        guard var last = held, last.settles == nil else { return }
        drifting?.cancel()
        letGo = CACurrentMediaTime()
        if !last.moved {
            held = nil
            if !cancelled { menu = last.id }
            return
        }
        let back = cancelled || last.landing == last.places.landing(from: last.from, y: last.places.middle(last.from, pinned: last.places.pinned))
        if back { last.landing = .init(at: last.from, place: .init(pinned: last.from < last.places.pinned, index: 0)) }
        let landing = last.landing
        last.settles = last.places.middle(landing.at, pinned: pinnedNow(last))
        UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.6)
        withAnimation(quiet ? nil : .snappy(duration: 0.2), completionCriteria: .logicallyComplete) { held = last } completion: {
            held = nil
            if !back { model.place(last.id, at: landing.place) }
        }
    }

    /// How many stand above the line while a bot is held.
    private func pinnedNow(_ held: Held) -> Int {
        held.places.pinned - (held.from < held.places.pinned ? 1 : 0) + (held.landing.place.pinned ? 1 : 0)
    }

    /// The list with the held bot's open place where it would land.
    private func shown() -> (rows: [BotRow], pinned: Int, lined: Bool) {
        guard let held else {
            let top = model.pinned, rest = model.others
            return (top + rest, top.count, !top.isEmpty && !rest.isEmpty)
        }
        var ids = held.ids.filter { $0 != held.id }
        ids.insert(held.id, at: min(ids.count, held.landing.at))
        return (ids.compactMap { id in model.rows.first { $0.id == id } }, pinnedNow(held), held.places.lined)
    }

    @ViewBuilder private var inHand: some View {
        if let held, let row = model.rows.first(where: { $0.id == held.id }) {
            let waiting = needsAttention(row), key = portrait(row, waiting: waiting)
            BotInPanel(bot: row.bot, mood: key.mood, pose: LivingFaces.shared.pose(.init(look: BotFaceView.look(name: row.bot.name, face: row.bot.face), dark: scheme == .dark), size: 40) ?? portraits[key])
                .frame(width: 56, height: 56)
                .scaleEffect(held.settles == nil ? 1.16 : 1)
                .shadow(color: .black.opacity(held.settles == nil ? 0.18 : 0), radius: 10, y: 4)
                .position(x: Self.width / 2, y: held.settles.map { listTop + $0 } ?? held.finger + held.grip)
                .allowsHitTesting(false).accessibilityHidden(true)
                .transition(.identity)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let frame = geo.frame(in: .global)
            let (rows, pinnedCount, lined) = shown()
            let count = min(rows.count, Int(ceil(frame.height / 66)) + 1)
            let keys = rows.prefix(count).map { portrait($0, waiting: needsAttention($0)) }
            // Only immutable poses remain while closed. The toolbar must leave the
            // hierarchy too, since its controls can escape accessibilityHidden.
            ZStack {
                Color.clear.accessibilityHidden(true)
                if !hidden {
                    NavigationStack {
                        VStack(spacing: 0) {
                            ScrollView {
                                LazyVStack(spacing: RailPlaces.gap) {
                                    // One run of rows, the line among them: a bot that crosses it stays the same row, and in the hand.
                                    ForEach(lined ? rows.prefix(pinnedCount).map(Line.bot) + [.line] + rows.dropFirst(pinnedCount).map(Line.bot) : rows.map(Line.bot)) { line in
                                        switch line {
                                        case .bot(let row): face(row)
                                        case .line: Capsule().fill(Color.primary.opacity(0.14)).frame(width: 24, height: 1).accessibilityHidden(true)
                                        }
                                    }
                                }.padding(.vertical, RailPlaces.top)
                                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { listTop = $0.minY; listHeight = $0.height }
                                .animation(quiet ? nil : .snappy(duration: 0.22), value: held?.landing)
                                .animation(reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.25), value: current)
                                .padding(.top, -raised)
                            }
                            .scrollPosition($scroll)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewHeight = $0 }
                            // Under the window's own buttons the strip begins lower: the faces are gone before that edge, as at the foot.
                            .overlay(alignment: .top) {
                                if windowControls.height > 0 {
                                    LinearGradient(stops: [.init(color: Theme.drawer, location: 0), .init(color: Theme.drawer.opacity(0.92), location: 0.3),
                                                           .init(color: Theme.drawer.opacity(0.55), location: 0.65), .init(color: Theme.drawer.opacity(0), location: 1)],
                                                   startPoint: .top, endPoint: .bottom)
                                        .frame(height: 64)
                                        .ignoresSafeArea(.container, edges: .top)
                                        .allowsHitTesting(false)
                                }
                            }
                            .overlay(alignment: .topLeading) { inHand }
                            // The list's, not a row's: a row on its way to another place may be drawn anew, and the hold goes on.
                            .gesture(HoldToMove(began: { lift(at: $0.y) }, moved: { follow($0.y) }, ended: { drop(cancelled: $0) }))
                            .coordinateSpace(.named(Self.space))
                            .scrollIndicators(.hidden)
                            .scrollEdgeEffectStyle(.soft, for: .vertical)
                            // A bar, not an inset: the faces fade out under it, as the system does at a list's edge.
                            .safeAreaBar(edge: .bottom, spacing: 0) {
                                // At the panel's foot, level with the tab bar beside it.
                                VStack(spacing: 4) {
                                    Button(action: onSearch) { MossGlyph(.search, size: 22).dynamicTypeSize(...ComposerMetrics.iconCap) }
                                        .buttonStyle(.plain)
                                        .railButton(phoneText("Search bots and messages"), id: "bot-search")
                                    Button(action: onSettings) { ProfileMark() }
                                        .buttonStyle(.plain)
                                        .railButton(phoneText("Settings"), id: "rail-settings")
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.top, 36)
                                // The system's soft edge only blurs here; at the top its bar fades the faces as well. The same
                                // fade by hand: half gone at the search button, gone at the person.
                                .background {
                                    LinearGradient(stops: [.init(color: Theme.drawer.opacity(0), location: 0), .init(color: Theme.drawer.opacity(0.2), location: 0.14),
                                                           .init(color: Theme.drawer.opacity(0.62), location: 0.33), .init(color: Theme.drawer, location: 0.56)],
                                                   startPoint: .top, endPoint: .bottom)
                                        .ignoresSafeArea(.container, edges: .bottom)
                                        .allowsHitTesting(false)
                                }
                            }
                        }
                        .ignoresSafeArea(.keyboard)
                        .containerBackground(Theme.drawer, for: .navigation)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .principal) {
                                Button(phoneText("New bot"), moss: .plus, action: onNew)
                                    .labelStyle(.iconOnly)
                                    .accessibilityIdentifier("new")
                                    // Level with the round buttons of the page beside it, which start a little lower than the
                                    // system's bar. The bar itself stays: moved off the safe area it would sink further.
                                    .offset(y: BotTopBar.buttonTop - raised)
                            }
                        }
                    }
                    .transition(.identity)
                }
            }
            .task(id: scenePhase == .active && hidden ? keys : nil) {
                guard scenePhase == .active, hidden else { return }
                await prepare(keys)
            }
            #if DEBUG
            .onChange(of: hidden) { _, closed in
                if !closed && FaceProbe.shared.enabled {
                    let ready = keys.filter { portraits[$0] != nil }.count
                    FaceProbe.shared.railReady = "prepared=\(ready)/\(keys.count)"
                }
            }
            #endif
        }
    }
}

/// Computers at the foot of the sessions panel.
struct HostStrip: View {
    let hosts: [PairedHost]
    let onSwitch: (PairedHost) -> Void
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(hosts) { host in
                    Button { onSwitch(host) } label: { HostMark(host: host, size: 36) }
                        .buttonStyle(.plain)
                        .railButton(host.isActive ? phoneText("{0}, in use", host.shown) : phoneText("Switch to {0}", host.shown), id: "rail-host-\(host.id)", selected: host.isActive)
                        .accessibilityValue(host.reachable == false ? phoneText("Can't be reached") : "")
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 4)
        }
        .scrollIndicators(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("host-strip")
    }
}

/// A first screen's navigation bar, with the system's own items: the panel button at the leading edge, and at the trailing edge
/// the bell (only while something waits, its count as the system's badge) and plus. Search is the system's own at the bottom.
struct FirstScreenBar: ViewModifier {
    let waiting: Int
    let plusLabel: String
    var drawerLabel: String? = nil
    var onDrawer: (() -> Void)? = nil
    let onBell: () -> Void
    let onPlus: () -> Void
    func body(content: Content) -> some View {
        content
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let onDrawer {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: onDrawer) { RailChevrons() }
                            .accessibilityLabel("Open the side panel")
                            .accessibilityIdentifier("drawer-open")
                    }
                }
                if waiting > 0 {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: onBell) { MossGlyph(.bell, size: 22) }
                            .badge(waiting)
                            .accessibilityLabel(waiting == 1 ? phoneText("1 thing needs you") : phoneText("{0} things need you", waiting))
                            .accessibilityIdentifier("bell")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: onPlus) { MossGlyph(.plus, size: 22) }
                        .accessibilityLabel(plusLabel)
                        .accessibilityIdentifier("new")
                }
            }
    }
}

extension View {
    func firstScreenBar(waiting: Int, plusLabel: String, drawerLabel: String? = nil, onDrawer: (() -> Void)? = nil, onBell: @escaping () -> Void, onPlus: @escaping () -> Void) -> some View {
        modifier(FirstScreenBar(waiting: waiting, plusLabel: plusLabel, drawerLabel: drawerLabel, onDrawer: onDrawer, onBell: onBell, onPlus: onPlus))
    }
}
