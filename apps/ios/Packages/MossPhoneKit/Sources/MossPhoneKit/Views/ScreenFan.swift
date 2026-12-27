import SwiftUI
import UIKit

/// What a computer's screen offers from the phone's left edge.
enum ScreenFanAct: String, CaseIterable, Identifiable {
    /// From the top down; the keyboard in the middle, where the finger comes out (the owner's word).
    case search, windows, copy, keyboard, paste, undo, screenshot
    var id: String { rawValue }
    var icon: MossIcon {
        switch self { case .search: .search; case .windows: .layers; case .copy: .copy; case .paste: .paste; case .undo: .undo; case .screenshot: .screenshot; case .keyboard: .keyboard }
    }
    var title: String {
        switch self { case .search: "Search"; case .windows: "All windows"; case .copy: "Copy"; case .paste: "Paste"; case .undo: "Undo"; case .screenshot: "Screenshot"; case .keyboard: "Keyboard" }
    }
}

/// A half circle of buttons that opens out of the left edge under the finger: slide on to one and let go, or let go before and tap one. It lies over
/// the whole page; closed it takes only the touches of a narrow strip at the edge.
struct ScreenFan: View {
    let acts: [ScreenFanAct]
    let act: (ScreenFanAct) -> Void
    /// Where it stands, how far it is out (0 to 1) and what the finger points at.
    @State private var middle: CGFloat?
    @State private var out: CGFloat = 0
    @State private var aim: ScreenFanAct?
    @State private var stays = false
    /// This pull has brought it all the way out.
    @State private var whole = false
    @Environment(\.accessibilityReduceMotion) private var still

    private static let radius: CGFloat = 132, side: CGFloat = 50, spread = 76.0
    private var spring: Animation? { still ? .easeOut(duration: 0.15) : .spring(response: 0.32, dampingFraction: 0.74) }

    var body: some View {
        GeometryReader { page in
            ZStack(alignment: .topLeading) {
                if let middle {
                    Color.black.opacity(0.45 * out).contentShape(Rectangle())
                        .onTapGesture { close() }
                        .accessibilityLabel("Close").accessibilityAddTraits(.isButton)
                    ForEach(Array(acts.enumerated()), id: \.element) { n, one in button(one, at: place(n, middle), named: n == 0 ? .top : n == acts.count - 1 ? .bottom : .trailing) }
                }
                Capsule().fill(.white.opacity(middle == nil ? 0.4 : 0)).frame(width: 4, height: 44)
                    .position(x: 6, y: page.size.height * (page.size.height > page.size.width ? 0.66 : 0.5)).allowsHitTesting(false).accessibilityHidden(true)
                Color.clear.frame(width: 26).contentShape(Rectangle())
                    .gesture(pull(page.size))
                    .allowsHitTesting(!stays)
                    .accessibilityElement().accessibilityLabel("Computer controls").accessibilityAddTraits(.isButton)
                    .accessibilityAction { open(at: page.size.height / 2, in: page.size) }
                    .accessibilityIdentifier("screen-fan-edge")
            }
            .coordinateSpace(.named("fan"))
        }
        // The left edge is the phone's own, whatever way the words run.
        .environment(\.layoutDirection, .leftToRight)
        .sensoryFeedback(.selection, trigger: aim) { _, now in now != nil }
        .sensoryFeedback(.impact(weight: .light), trigger: stays) { _, now in now }
    }

    private func angle(_ n: Int) -> Double { acts.count < 2 ? 0 : (-Self.spread + 2 * Self.spread * Double(n) / Double(acts.count - 1)) * .pi / 180 }
    private func place(_ n: Int, _ middle: CGFloat) -> CGPoint {
        let far = Self.radius * out + 8
        return CGPoint(x: cos(angle(n)) * far, y: middle + sin(angle(n)) * far)
    }

    private func button(_ one: ScreenFanAct, at: CGPoint, named side: Edge) -> some View {
        let on = aim == one
        return Button { choose(one) } label: {
            MossGlyph(one.icon, size: 22).foregroundStyle(on ? Color.black : .white)
                .frame(width: Self.side, height: Self.side)
                .background(on ? Color.white : .clear, in: Circle())
                .contentShape(Circle())
                .glassEffect(.regular.interactive(), in: .circle)
                .overlay(alignment: side == .trailing ? .leading : side == .top ? .topLeading : .bottomLeading) {
                    // Its name stands outside the circle, where the finger isn't, and can be pressed as well; the two at the ends have theirs over
                    // and under them, for the room.
                    if on || stays {
                        Text(one.title).font(.footnote.weight(.medium)).foregroundStyle(.white).fixedSize()
                            .padding(.horizontal, 9).padding(.vertical, 4).background(.black.opacity(0.62), in: Capsule())
                            .contentShape(Rectangle().inset(by: -5))
                            .offset(x: side == .trailing ? Self.side + 7 : 0, y: side == .trailing ? 0 : side == .top ? -30 : 30)
                            .transition(.opacity).accessibilityHidden(true)
                    }
                }
        }
        .buttonStyle(.plain)
        .scaleEffect((on ? 1.16 : 1) * (0.4 + 0.6 * out)).opacity(out)
        .position(at)
        .animation(spring, value: on)
        .accessibilityLabel(one.title).accessibilityIdentifier("screen-fan-" + one.rawValue)
    }

    /// The circle stays whole on the page however near the finger was to an end.
    private func room(_ y: CGFloat, _ page: CGSize) -> CGFloat {
        let half = Self.radius + 8 + Self.side / 2
        return page.height < half * 2 ? page.height / 2 : min(max(y, half), page.height - half)
    }

    private func pull(_ page: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("fan"))
            .onChanged { g in
                if middle == nil { middle = room(g.startLocation.y, page) }
                guard let middle else { return }
                let x = g.location.x, y = g.location.y - middle
                // Once it is out it stays so until the finger lets go: the ones at the ends lie back at the edge.
                if !whole {
                    let far = min(1, max(0, g.translation.width / 70))
                    whole = far == 1
                    withAnimation(whole ? spring : .interactiveSpring(duration: 0.15)) { out = far }
                }
                // Pointed at by its direction, from the middle of the circle on, however near the edge.
                guard whole, hypot(x, y) > 56 else { aim = nil; return }
                let to = atan2(y, x)
                aim = acts.indices.min { abs(angle($0) - to) < abs(angle($1) - to) }.map { acts[$0] }
            }
            .onEnded { _ in
                whole = false
                if let aim { choose(aim) } else if out > 0.35 { withAnimation(spring) { out = 1; stays = true } } else { close() }
            }
    }

    private func open(at y: CGFloat, in page: CGSize) { middle = room(y, page); withAnimation(spring) { out = 1; stays = true } }
    private func choose(_ one: ScreenFanAct) { close(); act(one) }
    private func close() {
        stays = false
        withAnimation(.easeOut(duration: 0.18)) { out = 0; aim = nil } completion: { if out == 0 { middle = nil } }
    }
}

extension ScreenWatchModel {
    /// The computer's own keys for these; what isn't a key is the page's.
    func press(_ act: ScreenFanAct) {
        let pc = display.os?.isPc == true, main: ScreenModifier = pc ? .control : .command
        func keys(_ held: ScreenModifier, _ code: UInt16) { if !heldForNext.contains(held) { toggle(held) }; press(code) }
        switch act {
        case .copy: if let k = ScreenKeys.key(for: "c") { keys(main, k.code) }
        case .paste: if let k = ScreenKeys.key(for: "v") { keys(main, k.code) }
        case .undo: if let k = ScreenKeys.key(for: "z") { keys(main, k.code) }
        case .windows: pc ? keys(.command, ScreenKeys.tab) : keys(.control, ScreenKeys.up)
        case .search: if pc, let k = ScreenKeys.key(for: "s") { keys(.command, k.code) } else { keys(.command, ScreenKeys.space) }
        case .screenshot, .keyboard: break
        }
    }
    /// The picture as it is now, as a file to share.
    func screenshot() -> URL? {
        guard let image = showsVideo ? video.still : picture, let data = image.pngData() else { return nil }
        let at = FileManager.default.temporaryDirectory.appendingPathComponent("Screenshot \(Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false).timeSeparator(.omitted)).replacingOccurrences(of: "T", with: " ")).png")
        return (try? data.write(to: at)) == nil ? nil : at
    }
}
