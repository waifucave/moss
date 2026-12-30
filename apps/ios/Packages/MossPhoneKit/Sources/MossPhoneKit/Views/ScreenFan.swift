import SwiftUI
import UIKit

enum ScreenFanAct: String, CaseIterable, Identifiable {
    case search, windows, copy, keyboard, paste, undo, screenshot
    var id: String { rawValue }
    var icon: MossIcon {
        switch self {
        case .search: .search
        case .windows: .layers
        case .copy: .copy
        case .keyboard: .keyboard
        case .paste: .paste
        case .undo: .undo
        case .screenshot: .screenshot
        }
    }
    var title: String {
        switch self {
        case .search: phoneText("Search")
        case .windows: phoneText("All windows")
        case .copy: phoneText("Copy")
        case .keyboard: phoneText("Keyboard")
        case .paste: phoneText("Paste")
        case .undo: phoneText("Undo")
        case .screenshot: phoneText("Screenshot")
        }
    }
}

/// Geometry in points from the physical left edge. Once opened, moving back to either end never retracts the fan.
struct ScreenFanPull {
    var middle: CGFloat?
    var out: CGFloat = 0
    var aim: ScreenFanAct?
    var stays = false

    static func angle(_ index: Int, _ count: Int) -> CGFloat {
        count < 2 ? 0 : (-76 + 152 * CGFloat(index) / CGFloat(count - 1)) * .pi / 180
    }

    static func center(_ start: CGFloat, height: CGFloat) -> CGFloat {
        let half = min(height / 2, height >= 390 ? 195 : 165)
        return min(max(start, half), height - half)
    }

    mutating func move(from start: CGPoint, to p: CGPoint, height: CGFloat, acts: [ScreenFanAct]) {
        // The navigation bar can still be leaving as the phone turns.
        middle = Self.center(start.y, height: height)
        if out < 1 { out = min(1, max(0, (p.x - start.x) / 70)) }
        let y = p.y - (middle ?? start.y)
        guard out == 1, hypot(p.x, y) > 56 else { aim = nil; return }
        let direction = atan2(y, p.x)
        func distance(_ n: Int) -> CGFloat { abs(Self.angle(n, acts.count) - direction) }
        aim = acts.indices.min { distance($0) < distance($1) }.map { acts[$0] }
    }

    mutating func release() -> ScreenFanAct? {
        let chosen = aim
        if chosen == nil, out > 0.35 { out = 1; stays = true }
        else { self = Self() }
        return chosen
    }

    mutating func open(height: CGFloat) { middle = height / 2; out = 1; stays = true }
}

/// The page's left edge, in the fan's points: which touches there are the menu's. All the others are the computer's.
struct ScreenEdge: Equatable {
    /// What a finger does to the menu.
    enum Touch: Equatable { case tap, pull(ScreenGesturePhase, from: CGPoint, to: CGPoint) }

    static let strip: CGFloat = 26
    /// How far the handle takes a tap where the picture isn't under it.
    static let reach: CGFloat = 44

    var size: CGSize
    /// All that takes the computer's touches, what is seen of its picture in there, and the row of keys.
    var room: CGRect = .null
    var picture: CGRect = .null
    var keys: CGRect = .null

    var handle: CGPoint { CGPoint(x: 6, y: size.height * (size.height > size.width ? 0.66 : 0.5)) }

    /// A tap opens the menu on the handle alone: over the picture only where it is drawn.
    func opens(_ p: CGPoint) -> Bool {
        let off = abs(p.y - handle.y)
        return (p.x <= 16 && off <= Self.reach / 2 + 4) || (p.x <= Self.reach && off <= Self.reach && !picture.contains(p))
    }

    /// A drag that began at the edge is the menu's when it goes to the right, and the computer's when it goes up, down or back.
    func pulls(from start: CGPoint, to p: CGPoint) -> Bool {
        start.x <= Self.strip && p.x - start.x > abs(p.y - start.y)
    }

    /// Where neither the computer nor the keys take touches, the edge and the handle are the menu's own. `beyond`: from the page to the phone's physical edge.
    func free(beyond: CGFloat) -> [CGRect] {
        let edge = CGRect(x: -beyond, y: 0, width: beyond + Self.strip, height: size.height)
        let grip = CGRect(x: -beyond, y: handle.y - Self.reach, width: beyond + Self.reach, height: 2 * Self.reach)
        return [room, keys].reduce([edge, grip]) { parts, taken in parts.flatMap { Self.cut($0, by: taken) } }
    }

    private static func cut(_ r: CGRect, by taken: CGRect) -> [CGRect] {
        let x = r.intersection(taken)
        guard !x.isNull, !x.isEmpty else { return [r] }
        return [CGRect(x: r.minX, y: r.minY, width: r.width, height: x.minY - r.minY),
                CGRect(x: r.minX, y: x.maxY, width: r.width, height: r.maxY - x.maxY),
                CGRect(x: r.minX, y: x.minY, width: x.minX - r.minX, height: x.height),
                CGRect(x: x.maxX, y: x.minY, width: r.maxX - x.maxX, height: x.height)].filter { !$0.isEmpty }
    }
}

struct ScreenFan: View {
    let acts: [ScreenFanAct]
    let typing: Bool
    /// Nil until the page knows where everything is.
    let edge: ScreenEdge?
    @Binding var pull: ScreenFanPull
    /// Where the fan's own points are on the page.
    let placed: (CGRect) -> Void
    let act: (ScreenFanAct) -> Void
    @GestureState private var dragging = false
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @AccessibilityFocusState private var focus: ScreenFanAct?

    static func spring(still: Bool) -> Animation? { still ? nil : .spring(response: 0.3, dampingFraction: 0.8) }
    private var spring: Animation? { Self.spring(still: still) }
    private func title(_ one: ScreenFanAct) -> String { one == .keyboard && typing ? phoneText("Hide keyboard") : one.title }

    var body: some View {
        GeometryReader { page in
            let size = page.size
            ZStack(alignment: .topLeading) {
                if let origin = pull.middle {
                    let middle = ScreenFanPull.center(origin, height: size.height)
                    Color.black.opacity(0.45 * pull.out)
                        .overlay {
                            RadialGradient(colors: [.black.opacity(0.6 * pull.out), .clear],
                                           center: UnitPoint(x: 74 / max(size.width, 1), y: middle / max(size.height, 1)),
                                           startRadius: 160, endRadius: 310)
                        }
                        .ignoresSafeArea(.container, edges: .horizontal)
                        .contentShape(Rectangle())
                        .onTapGesture { if pull.stays { close() } }
                        .accessibilityLabel(phoneText("Close")).accessibilityAddTraits(.isButton)
                        .accessibilityAction { close() }.accessibilitySortPriority(-1)
                    if pull.stays && (type.isAccessibilitySize || size.height < 330 || size.width < 310) {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(acts) { one in
                                    Button { choose(one) } label: {
                                        Label(title(one), moss: one.icon).font(.body).foregroundStyle(.white)
                                            .fixedSize(horizontal: false, vertical: true).frame(minHeight: 50)
                                    }.accessibilityFocused($focus, equals: one).accessibilityIdentifier("screen-fan-" + one.id)
                                }
                            }.padding()
                        }
                        .scrollBounceBehavior(.basedOnSize).frame(maxWidth: min(390, size.width - 44))
                        .background(.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 22))
                    } else {
                        ForEach(Array(acts.enumerated()), id: \.element) { n, one in
                            button(one, n, middle, size)
                        }
                    }
                }
                if !pull.stays {
                    Capsule().fill(.white.opacity(pull.middle == nil ? 0.65 : 0)).shadow(color: .black.opacity(0.65), radius: 2)
                        .frame(width: 4, height: 44).position(ScreenEdge(size: size).handle)
                        .allowsHitTesting(false).accessibilityHidden(true)
                    // On either side of the camera the pull can still begin at the physical edge.
                    let beyond = page.safeAreaInsets.leading
                    if let edge { beside(edge, beyond, size.height) }
                    // Read out, the whole edge is one button. It takes no touch of its own.
                    Color.clear.frame(width: ScreenEdge.strip + beyond).allowsHitTesting(false)
                        .accessibilityElement().accessibilityLabel(phoneText("Screen controls")).accessibilityAddTraits(.isButton)
                        .accessibilityAction { open(size.height) }.accessibilityIdentifier("screen-fan-edge")
                        .accessibilityHidden(pull.middle != nil)
                        .offset(x: -beyond)
                }
            }
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .coordinateSpace(.named("fan"))
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { placed($0) }
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(pull.middle == nil ? [] : .isModal)
            .accessibilityAction(.escape) { close() }
            .onChange(of: dragging) { _, down in if !down && !pull.stays { close() } }
            .onChange(of: pull.stays) { _, open in if open { focus = acts.first } }
            .onChange(of: acts) { _, _ in close(); hold(size) }
            .onChange(of: size, initial: true) { _, size in hold(size) }
        }
        .environment(\.layoutDirection, .leftToRight)
        .sensoryFeedback(.selection, trigger: pull.aim) { _, now in now != nil }
        .sensoryFeedback(.impact(weight: .light), trigger: pull.stays) { _, now in now }
    }

    private func button(_ one: ScreenFanAct, _ n: Int, _ middle: CGFloat, _ size: CGSize) -> some View {
        let on = pull.aim == one
        let angle = ScreenFanPull.angle(n, acts.count)
        let far = 132 * pull.out + 8
        let x = cos(angle) * far
        let y = middle + sin(angle) * far
        let end: CGFloat = n == 0 ? -1 : n == acts.count - 1 ? 1 : 0
        let namedOutside = end != 0 && size.height >= 390
        let nameX = namedOutside ? 10 : end == 0 ? x + 32 : 128
        let nameY = namedOutside ? y + end * 43 : y + end * 6
        return Button { choose(one) } label: {
            MossGlyph(one == .keyboard && typing ? .hideKeyboard : one.icon, size: 22)
                .foregroundStyle(on ? Color.black : .white).frame(width: 50, height: 50)
                .glassEffect(.regular.tint(on ? .white : .black.opacity(0.48)).interactive(), in: .circle)
                .contentShape(Circle())
                .scaleEffect((on && !still ? 1.16 : 1) * (0.4 + 0.6 * pull.out))
                .animation(spring, value: on)
                .overlay(alignment: .leading) {
                    if on || pull.stays {
                        Text(title(one)).font(.footnote.weight(.medium)).foregroundStyle(.white)
                            .fadesWhenLong(alwaysFade: true).minimumScaleFactor(0.55).padding(.horizontal, 9).padding(.vertical, 4)
                            .background(.black.opacity(0.75), in: Capsule())
                            .frame(width: max(1, size.width - nameX - 6), alignment: .leading)
                            .offset(x: nameX - x + 25, y: nameY - y).accessibilityHidden(true)
                    }
                }
        }
        .buttonStyle(.plain).opacity(pull.out).position(x: x, y: y)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityLabel(title(one)).accessibilityIdentifier("screen-fan-" + one.id)
        .accessibilityFocused($focus, equals: one).accessibilitySortPriority(Double(acts.count - n))
    }

    /// The edge beside the computer's picture. Over the picture nothing of the menu's lies: ScreenTouchSurface tells its touches from the computer's there.
    private func beside(_ edge: ScreenEdge, _ beyond: CGFloat, _ height: CGFloat) -> some View {
        var free = Path()
        for r in edge.free(beyond: beyond) { free.addRect(r.offsetBy(dx: beyond, dy: 0)) }
        return Color.clear.frame(width: beyond + ScreenEdge.reach, height: height)
            .contentShape(free)
            .gesture(gesture(height))
            .onTapGesture(coordinateSpace: .named("fan")) { p in if edge.opens(p) { open(height) } }
            .accessibilityHidden(true)
            .offset(x: -beyond)
    }

    private func gesture(_ height: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("fan"))
            .updating($dragging) { _, value, _ in value = true }
            .onChanged { g in pull.move(from: g.startLocation, to: g.location, height: height, acts: acts) }
            .onEnded { g in
                pull.move(from: g.startLocation, to: g.location, height: height, acts: acts)
                if let one = withAnimation(spring, { pull.release() }) { act(one) }
            }
    }

    /// The simulator can hold a drag for pictures without invoking its action.
    private func hold(_ size: CGSize) {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        guard args.contains("-fanFirst") || args.contains("-fanLast") else { return }
        let start = CGPoint(x: 6, y: size.height / 2)
        pull.move(from: start, to: CGPoint(x: 90, y: start.y), height: size.height, acts: acts)
        pull.move(from: start, to: CGPoint(x: 34, y: start.y + (args.contains("-fanFirst") ? -136 : 136)), height: size.height, acts: acts)
        #endif
    }

    private func open(_ height: CGFloat) { withAnimation(spring) { pull.open(height: height) } }
    private func choose(_ one: ScreenFanAct) { close(); act(one) }
    private func close() { pull = ScreenFanPull() }
}

/// Share the decoded picture alone. Saving a copy is a choice in the system sheet.
struct ScreenShotSheet: UIViewControllerRepresentable {
    let image: UIImage
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [image], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
