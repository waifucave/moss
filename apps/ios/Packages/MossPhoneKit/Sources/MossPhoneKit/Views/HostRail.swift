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

/// The person's own mark (Settings), as the first screen's corner had it.
struct ProfileMark: View {
    var size: CGFloat = 40
    var body: some View {
        MossGlyph(.account, size: size * 0.55).foregroundStyle(.primary)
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

struct HostRail: View {
    @Environment(\.colorScheme) private var scheme
    let model: BotsListModel
    let cards: CardsModel
    let current: String?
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
        return Button { onPick(row.bot) } label: {
            // The list itself keeps only the rows near the screen. A face is not asked whether it is in view: the first rows are
            // told they are not while the list settles under its bar, and nothing tells them otherwise until it is scrolled.
            BotFaceView(name: row.bot.name, face: row.bot.face, mood: key.mood, size: 40, inPanel: true)
                .prepared(portraits[key])
                .frame(width: 56, height: 56)
                .overlay {
                    if waiting {
                        Circle().fill(Theme.waiting).frame(width: 11, height: 11).overlay(Circle().stroke(Theme.drawer, lineWidth: 2))
                            .offset(Self.dot(on: row.bot.face?.shape, top: true))
                    }
                }
                .overlay { if row.unread { UnreadDot(size: 10).offset(Self.dot(on: row.bot.face?.shape, top: false)) } }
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
            Button("Bot settings", moss: .gear) { onBotSettings(row.bot) }
            Button(model.isPinned(row.id) ? "Unpin" : "Pin", moss: model.isPinned(row.id) ? .unpin : .pin) { model.togglePin(row.id) }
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
                            // A bar, not an inset: the faces fade out under it, as the system does at a list's edge.
                            .safeAreaBar(edge: .bottom, spacing: 0) {
                                // At the panel's foot, level with the tab bar beside it.
                                VStack(spacing: 4) {
                                    Button(action: onSearch) { MossGlyph(.search) }
                                        .buttonStyle(.plain)
                                        .railButton("Search bots and messages", id: "bot-search")
                                    Button(action: onSettings) { ProfileMark() }
                                        .buttonStyle(.plain)
                                        .railButton("Settings", id: "rail-settings")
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
                        .containerBackground(Theme.drawer, for: .navigation)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .principal) {
                                Button("New bot", moss: .plus, action: onNew)
                                    .labelStyle(.iconOnly)
                                    .accessibilityIdentifier("new")
                                    // Level with the round buttons of the page beside it, which start a little lower than the
                                    // system's bar. The bar itself stays: moved off the safe area it would sink further.
                                    .offset(y: BotTopBar.buttonTop)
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
                        Button(action: onDrawer) { RailChevrons() }
                            .accessibilityLabel("Open the side panel")
                            .accessibilityIdentifier("drawer-open")
                    }
                }
                if waiting > 0 {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: onBell) { MossGlyph(.bell, size: 22) }
                            .badge(waiting)
                            .accessibilityLabel(waiting == 1 ? "1 thing needs you" : "\(waiting) things need you")
                            .accessibilityIdentifier("bell")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: onPlus) { MossGlyph(.plus, size: 23) }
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
