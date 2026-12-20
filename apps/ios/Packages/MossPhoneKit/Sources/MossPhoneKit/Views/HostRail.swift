import SwiftUI

/// The hosts paired with this phone, for the side panel: read when it opens, and the switch Settings > Hosts makes (hosts are
/// never merged; each keeps its own drafts and pins).
@MainActor @Observable
final class HostsRailModel {
    private let client: any EngineClient
    private(set) var hosts: [PairedHost] = []
    private(set) var switching = false
    init(client: any EngineClient) { self.client = client }

    func load() async { hosts = await client.hosts() }

    func follow(whileOpen open: Bool) async {
        guard open else { return }
        let events = await client.events()
        await load()
        for await event in events {
            if Task.isCancelled { break }
            if case .connection = event { await load() }
        }
    }

    /// Switches to the host; the computer now active, or nil when it did not switch (or it already was the one).
    func switchTo(_ host: PairedHost) async -> PairedComputer? {
        guard !host.isActive, !switching else { return nil }
        switching = true
        defer { switching = false }
        let next = try? await client.selectHost(id: host.id)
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
                    Image(systemName: "bolt.horizontal.circle.fill")
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(Color(uiColor: .systemBackground), Theme.subtle)
                        .font(.system(size: size * 0.36))
                        .offset(x: 3, y: 3)
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

/// The person's own mark (Settings), as the first screen's corner had it.
struct ProfileMark: View {
    var size: CGFloat = 40
    var body: some View {
        Image(systemName: "person").font(.system(size: size * 0.46, weight: .medium)).foregroundStyle(.primary)
            .frame(width: size, height: size).background(Color.primary.opacity(0.1), in: Circle())
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

extension View {
    func railButton(_ label: String, id: String, selected: Bool = false) -> some View {
        self.frame(width: 44, height: 44).contentShape(Rectangle())
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
            .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// Match the visible page's controls, even when larger text changes the composer.
struct RailMetrics: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { _, latest in latest })
    }
}

extension View {
    func railBaseline(_ name: String) -> some View {
        background {
            GeometryReader { geo in
                Color.clear.preference(key: RailMetrics.self, value: [name: geo.frame(in: .global).midY])
            }
        }
    }
}

/// Only the pictures, never a hidden scroll view. Keep the first screenful
/// ready on the host that owns them and release old looks on a change.
@MainActor
final class RailPictures {
    private var frames: [String: FaceAnimator.Frame] = [:]
    struct Request: Equatable {
        let bots: [Bot]
        let dark: Bool
        let active: Bool
    }

    func preload(_ request: Request) async {
        guard request.active else { return }
        var result: [String: FaceAnimator.Frame] = [:]
        for bot in request.bots {
            guard !Task.isCancelled else { return }
            let look = BotFaceView.look(name: bot.name, face: bot.face)
            let cacheKey = look + (request.dark ? "/dark" : "/light")
            if let frame = frames[cacheKey] { result[cacheKey] = frame; continue }
            let key = UUID().uuidString
            let frame = await FaceAnimator.shared.frame(key: key, look: look, name: bot.name, face: bot.face,
                mood: (bot.state ?? .idle).faceMood.rawValue, size: 40, dark: request.dark, dt: 0)
            await FaceAnimator.shared.drop(key)
            result[cacheKey] = frame
        }
        if !Task.isCancelled { frames = result }
    }

    func picture(_ bot: Bot, dark: Bool) -> FaceAnimator.Frame? {
        frames[BotFaceView.look(name: bot.name, face: bot.face) + (dark ? "/dark" : "/light")]
    }
}

struct HostRail: View {
    let pictures: RailPictures
    @Environment(\.colorScheme) private var scheme
    let model: BotsListModel
    let cards: CardsModel
    let current: String?
    let metrics: [String: CGFloat]
    let onPick: (Bot) -> Void
    let onBotSettings: (Bot) -> Void
    let onNew: () -> Void
    let onSettings: () -> Void
    static let width: CGFloat = 76
    let onSearch: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.drawerFacesPaused) private var hidden
    @Namespace private var pick
    @Environment(\.scenePhase) private var scenePhase
    @State private var portraits: [Portrait: FaceAnimator.Frame] = [:]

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
        cards.cards.contains { ($0.bot == row.id || $0.session == row.bot.mainSession) && cards.note(for: $0) == nil }
    }

    private func prepare(_ keys: [Portrait]) async {
        let wanted = Set(keys)
        portraits = portraits.filter { wanted.contains($0.key) }
        for key in keys where portraits[key] == nil {
            guard !Task.isCancelled else { return }
            let look = BotFaceView.look(name: key.name, face: key.face)
            let pose = await FaceAnimator.shared.portrait(name: key.name, face: key.face, look: look,
                                                          mood: key.mood.rawValue, dark: key.dark)
            guard !Task.isCancelled else { return }
            portraits[key] = pose
        }
    }

    private func face(_ row: BotRow) -> some View {
        let waiting = needsAttention(row)
        let state = row.bot.state ?? .idle
        let key = portrait(row, waiting: waiting)
        let selected = current == row.id
        return Button { onPick(row.bot) } label: {
            BotFaceView(name: row.bot.name, face: row.bot.face, mood: key.mood, size: 40)
                .prepared(portraits[key])
                .frame(width: 56, height: 56)
                .overlay(alignment: .topTrailing) {
                    if waiting { Circle().fill(Theme.waiting).frame(width: 11, height: 11).overlay(Circle().stroke(Theme.panel, lineWidth: 2)) }
                }
                .overlay(alignment: .bottomTrailing) { if row.unread { UnreadDot(size: 10) } }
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
        .accessibilityValue((waiting ? "Needs you" : row.statusLine ?? state.rawValue) + (row.unread ? ", unread" : "") + (model.isPinned(row.id) ? ", pinned" : ""))
        .accessibilityIdentifier("rail-bot-" + row.id)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu {
            Button("Bot settings", systemImage: "gearshape") { onBotSettings(row.bot) }
            Button(model.isPinned(row.id) ? "Unpin" : "Pin", systemImage: model.isPinned(row.id) ? "pin.slash" : "pin") { model.togglePin(row.id) }
                .accessibilityIdentifier("rail-pin-" + row.id)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let frame = geo.frame(in: .global)
            let rows = model.pinned + model.others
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
                                LazyVStack(spacing: 10) {
                                    ForEach(rows) { row in face(row) }
                                }.padding(.vertical, 8)
                                .animation(reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.25), value: current)
                            }
                            .scrollIndicators(.hidden)
                            .scrollEdgeEffectStyle(.soft, for: .vertical)
                            .safeAreaInset(edge: .bottom, spacing: 0) {
                                VStack(spacing: 4) {
                                    Button(action: onSearch) { Image(systemName: "magnifyingglass") }
                                        .buttonStyle(.plain)
                                        .railButton("Search bots and messages", id: "bot-search")
                                    Button(action: onSettings) { ProfileMark() }
                                        .buttonStyle(.plain)
                                        .railButton("Settings", id: "rail-settings")
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.top, 6)
                                .padding(.bottom, min(frame.height * 0.2, max(0, frame.maxY - (metrics["question-actions"] ?? metrics["bottom"] ?? frame.maxY - 22) - 22)))
                                .background(Theme.panel)
                            }
                        }
                        .containerBackground(Theme.panel, for: .navigation)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .principal) {
                                Button("New bot", systemImage: "plus", action: onNew)
                                    .labelStyle(.iconOnly)
                                    .accessibilityIdentifier("new")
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
                        .railButton(host.isActive ? "\(host.name), in use" : "Switch to \(host.name)", id: "rail-host-\(host.id)", selected: host.isActive)
                        .accessibilityValue(host.reachable == false ? "Can't be reached" : "")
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
                        Button(action: onDrawer) { Image(systemName: "chevron.backward.2") }
                            .accessibilityLabel("Open the side panel")
                            .accessibilityIdentifier("drawer-open")
                    }
                }
                if waiting > 0 {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: onBell) { Image(systemName: "bell") }
                            .badge(waiting)
                            .accessibilityLabel(waiting == 1 ? "1 thing needs you" : "\(waiting) things need you")
                            .accessibilityIdentifier("bell")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: onPlus) { Image(systemName: "plus") }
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
