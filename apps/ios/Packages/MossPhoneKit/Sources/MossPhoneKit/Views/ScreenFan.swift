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

struct ScreenFan: View {
    let acts: [ScreenFanAct]
    let typing: Bool
    let act: (ScreenFanAct) -> Void
    @State private var pull = ScreenFanPull()
    @GestureState private var dragging = false
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @AccessibilityFocusState private var focus: ScreenFanAct?

    private var spring: Animation? { still ? nil : .spring(response: 0.3, dampingFraction: 0.8) }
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
                        .onTapGesture { close() }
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
                        .frame(width: 4, height: 44).position(x: 6, y: size.height * (size.height > size.width ? 0.66 : 0.5))
                        .allowsHitTesting(false).accessibilityHidden(true)
                    // On either side of the camera the pull can still begin at the physical edge.
                    Color.clear.frame(width: 26 + page.safeAreaInsets.leading).contentShape(Rectangle())
                        .gesture(gesture(size.height))
                        .onTapGesture { open(size.height) }
                        .accessibilityElement().accessibilityLabel(phoneText("Screen controls")).accessibilityAddTraits(.isButton)
                        .accessibilityAction { open(size.height) }.accessibilityIdentifier("screen-fan-edge")
                        .accessibilityHidden(pull.middle != nil)
                        .offset(x: -page.safeAreaInsets.leading)
                }
            }
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .coordinateSpace(.named("fan"))
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(pull.middle == nil ? [] : .isModal)
            .accessibilityAction(.escape) { close() }
            .onChange(of: dragging) { _, down in if !down && !pull.stays { close() } }
            .onChange(of: pull.stays) { _, open in if open { focus = acts.first } }
            #if DEBUG
            // The simulator can hold a drag for pictures without invoking its action.
            .onChange(of: size, initial: true) { _, size in
                let args = ProcessInfo.processInfo.arguments
                guard args.contains("-fanFirst") || args.contains("-fanLast") else { return }
                let start = CGPoint(x: 6, y: size.height / 2)
                pull.move(from: start, to: CGPoint(x: 90, y: start.y), height: size.height, acts: acts)
                pull.move(from: start, to: CGPoint(x: 34, y: start.y + (args.contains("-fanFirst") ? -136 : 136)), height: size.height, acts: acts)
            }
            #endif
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
                            .lineLimit(1).minimumScaleFactor(0.55).padding(.horizontal, 9).padding(.vertical, 4)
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

    private func gesture(_ height: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("fan"))
            .updating($dragging) { _, value, _ in value = true }
            .onChanged { g in pull.move(from: g.startLocation, to: g.location, height: height, acts: acts) }
            .onEnded { g in
                pull.move(from: g.startLocation, to: g.location, height: height, acts: acts)
                if let one = withAnimation(spring, { pull.release() }) { act(one) }
            }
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
