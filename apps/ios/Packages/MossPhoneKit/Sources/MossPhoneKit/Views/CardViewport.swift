import SwiftUI
import QuartzCore
import UIKit

/// The part of a scroll view a person can actually see: its visible rect less the bars over it (the navigation bar, the
/// composer), in the scroll content's coordinates, and only while the surface is presented (settled in its place, the app
/// active, nothing over it). A card reports a part of itself as seen only when that part sits inside this rect; with none
/// (`.zero`) nothing is reported, so an approve stays refused. The model then counts a report only at the next presented
/// frame, and only while the surface stays settled (see `CardsModel.layout(_:_:userScrolling:)`).
struct CardViewportKey: EnvironmentKey { static let defaultValue: CGRect = .zero }
struct CardSurfaceKey: EnvironmentKey { static let defaultValue: String = "" }
/// Counts up each time the surface comes to stand presented (`CardsModel.presentations`).
struct CardPresentationKey: EnvironmentKey { static let defaultValue = 0 }
/// Something is over the screen (a sheet, the camera, a picker): its cards are not being looked at.
struct CardsCoveredKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    var cardViewport: CGRect { get { self[CardViewportKey.self] } set { self[CardViewportKey.self] = newValue } }
    var cardSurface: String { get { self[CardSurfaceKey.self] } set { self[CardSurfaceKey.self] = newValue } }
    var cardPresentation: Int { get { self[CardPresentationKey.self] } set { self[CardPresentationKey.self] = newValue } }
    var cardsCovered: Bool { get { self[CardsCoveredKey.self] } set { self[CardsCoveredKey.self] = newValue } }
}

extension View {
    /// Applied to the scroll view that holds cards: measures what of it is unobstructed, tells the model when the surface
    /// is presented, and hands the viewport to the cards only then.
    func cardViewport(_ model: CardsModel, covered: Bool = false) -> some View { modifier(CardViewportReader(model: model, coveredHere: covered)) }
    /// Calls `seen` with the surface's id each time this view sits wholly inside the presented viewport.
    func whenSeen(_ seen: @escaping (String) -> Void) -> some View { modifier(SeenInViewport(seen: seen)) }
    /// Applied to the outermost content view inside a card-holding scroll view (after its padding): names the space the
    /// scroll view's visible rect is measured in.
    func cardContent() -> some View { coordinateSpace(.named(cardContentSpace)) }
}

/// The scroll content's own coordinate space: what a card measures itself in, the same space the scroll view's visible
/// rect is given in, so neither a sheet's offset in the window nor how the bars are counted can put the two apart.
let cardContentSpace = "moss.cardContent"

/// Waits until the display has presented the next frame (two refreshes: the one in flight, then one drawn after it).
@MainActor enum FrameClock {
    static func presented() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in FrameTick(c).start() }
    }
}
@MainActor private final class FrameTick: NSObject {
    private var continuation: CheckedContinuation<Void, Never>?
    private var link: CADisplayLink?
    private var ticks = 0
    init(_ c: CheckedContinuation<Void, Never>) { continuation = c }
    func start() {
        let l = CADisplayLink(target: self, selector: #selector(tick))
        l.add(to: .main, forMode: .common)
        link = l
    }
    @objc private func tick() {
        ticks += 1
        guard ticks >= 2 else { return }
        link?.invalidate(); link = nil
        continuation?.resume(); continuation = nil
    }
}

/// Tells the cards whether the app is in front, from its own scene, and again when other cards take their place. Each app's root alone wears it: a
/// screen that closes, or stands in a window of its own, knows only of itself, and its "no" would keep every card from taking a yes.
struct CardsHearTheApp: ViewModifier {
    let cards: CardsModel
    @Environment(\.scenePhase) private var phase
    private struct Word: Equatable { let to: ObjectIdentifier, active: Bool }
    func body(content: Content) -> some View {
        content.onChange(of: Word(to: ObjectIdentifier(cards), active: phase == .active), initial: true) { _, now in cards.setAppActive(now.active) }
    }
}

private struct CardViewportReader: ViewModifier {
    let model: CardsModel
    let coveredHere: Bool
    @Environment(\.cardsCovered) private var coveredAbove
    @State private var surface = UUID().uuidString
    @State private var visible: CGRect = .zero
    /// The layout told last: a place that was put away and comes back as it was hears no change of it, and tells it again itself.
    @State private var told: CardsModel.SurfaceLayout?
    /// A drag or its deceleration is in progress: the person is moving it, and looking.
    @State private var userScrolling = false
    @State private var framing: Task<Void, Never>?

    /// Nothing lies over it. Whether the app is in front is the app's to say (`CardsHearTheApp`): one screen never says it for the others.
    private var inFront: Bool { !coveredAbove && !coveredHere }

    func body(content: Content) -> some View {
        content
            .environment(\.cardViewport, model.isPresented(surface) ? visible : .zero)
            .environment(\.cardSurface, surface)
            .environment(\.cardPresentation, model.presentations[surface] ?? 0)
            // The scroll view's visible rect, in content coordinates, less its content insets: the parts of its bounds the
            // system itself counts as covered (the navigation bar, the composer bar, the home indicator).
            .onScrollGeometryChange(for: CardsModel.SurfaceLayout.self) { g in
                let v = g.visibleRect, i = g.contentInsets
                return CardsModel.SurfaceLayout(contentSize: g.contentSize,
                                                visible: CGRect(x: v.minX + i.leading, y: v.minY + i.top,
                                                                width: max(0, v.width - i.leading - i.trailing), height: max(0, v.height - i.top - i.bottom)))
            } action: { _, new in
                visible = new.visible
                told = new
                model.layout(surface, new, userScrolling: userScrolling)
            }
            .onScrollPhaseChange { _, p in
                switch p {
                case .tracking, .interacting, .decelerating: userScrolling = true
                case .idle, .animating: userScrolling = false
                @unknown default: userScrolling = false
                }
            }
            .onChange(of: inFront, initial: true) { _, front in model.surface(surface, inFront: front) }
            // The model asks for a presented frame (to settle, or to count what was reported); answer with its ticket.
            .onChange(of: model.frameRequest[surface], initial: true) { _, ticket in
                guard let ticket else { return }
                framing?.cancel()
                framing = model.frames(for: surface, from: ticket) { await FrameClock.presented() }
            }
            .onAppear {
                model.surface(surface, inFront: inFront)
                if let told { model.layout(surface, told, userScrolling: false) }
            }
            .onDisappear { framing?.cancel(); model.surfaceGone(surface) }
    }
}

private struct SeenInViewport: ViewModifier {
    let seen: (String) -> Void
    @Environment(\.cardViewport) private var viewport
    @Environment(\.cardSurface) private var surface
    @Environment(\.cardPresentation) private var presentation
    func body(content: Content) -> some View {
        content.background {
            GeometryReader { g in
                let f = g.frame(in: .named(cardContentSpace))
                Color.clear
                    .onAppear { check(f, viewport) }
                    .onChange(of: f) { _, new in check(new, viewport) }
                    .onChange(of: viewport) { _, new in check(f, new) }
                    .onChange(of: presentation) { check(f, viewport) }
            }
        }
    }
    private func check(_ frame: CGRect, _ viewport: CGRect) {
        guard !surface.isEmpty, viewport.height > 1, frame.height > 0 else { return }
        if viewport.insetBy(dx: -1, dy: -1).contains(frame) { seen(surface) }
    }
}

/// Reads by itself, when asked, whether the mark at the end of a card's words stands in what their scroll view shows. Nothing of it is a view's state.
@MainActor final class CardEye {
    fileprivate(set) weak var mark: UIView?
    var seesIt: Bool {
        guard let mark, mark.window != nil, mark.bounds.height > 0,
              let scroll = sequence(first: mark.superview, next: { $0?.superview }).lazy.compactMap({ $0 as? UIScrollView }).first else { return false }
        // What the bars take of a page is no part of it; nothing lies over the words' own scroll view.
        let at = mark.convert(mark.bounds, to: scroll), shown = scroll.bounds.inset(by: scroll.adjustedContentInset)
        return shown.height > 1 && at.minY >= shown.minY - 1 && at.maxY <= shown.maxY + 1
    }
}
final class CardEyeView: UIView {}
struct CardEyeMark: UIViewRepresentable {
    let eye: CardEye
    func makeUIView(context: Context) -> UIView { let v = CardEyeView(); v.isUserInteractionEnabled = false; eye.mark = v; return v }
    func updateUIView(_ v: UIView, context: Context) { eye.mark = v }
}
