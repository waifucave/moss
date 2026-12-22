import SwiftUI
import UIKit

/// How messages move in a bot's conversation. A new one takes its place at the end and the bubbles above make room, each on a
/// light spring: the nearest swings a little past its place, each one further away evenly less, and from `reach` on they only
/// glide. No bubble is ever bent or stretched: it only moves. The desktop's `motion.ts` and Android's `MessageMotion.kt` hold the
/// same rules; a coding session has none of it.
enum MessageMotion {
    // The owner's values, here only.
    static let strength = 0.7, bounce = 0.3, reach = 20.0, speed = 1.1

    /// How fully a bubble swings, by how many stand between it and the new message: 1 for the nearest, nothing from `reach` on.
    static func near(_ between: Int) -> Double { max(0, 1 - Double(between) / reach) }

    /// The damping that makes a bubble swing past its place `near` times as far as the nearest one does.
    static func damping(_ near: Double) -> Double {
        let z = 1 - bounce
        let full = z >= 1 ? 0 : exp(-Double.pi * z / (1 - z * z).squareRoot()) * near
        guard full > 1e-4 else { return 1 }
        return -log(full) / hypot(Double.pi, log(full))
    }

    /// A spring from 1 to its place, `t` seconds after it was let go.
    static func springAt(_ t: Double, _ near: Double) -> Double {
        let w = 19 * speed * (1 - 0.3 * strength * near), z = damping(near)
        if z >= 1 { return exp(-w * t) * (1 + w * t) }
        let wd = w * (1 - z * z).squareRoot()
        return exp(-z * w * t) * (cos(wd * t) + z * w / wd * sin(wd * t))
    }
    /// By then every spring stands still.
    static let over = 1.0

    /// Each push is a spring of its own and they add up. The system's own spring takes over from the one before it, and when that
    /// one's damping was another (a bubble is one further from the end now) it goes on from its time: the bubble jumped.
    private struct Push: CustomAnimation {
        let near: Double
        func animate<V: VectorArithmetic>(value: V, time: TimeInterval, context: inout AnimationContext<V>) -> V? {
            time >= over ? nil : value.scaled(by: 1 - springAt(time, near))
        }
    }
    static func spring(_ near: Double) -> Animation { Animation(Push(near: near)) }

    /// A bubble that comes by itself: a little smaller and lower, for a moment.
    static let smaller = 1 - 0.2 * strength, lower: CGFloat = 10, shows = 0.14
    /// One that comes out of the text field.
    static let leaves = 0.09
    /// The thinking bubble goes to its next words, or becomes the message.
    static let change = 0.34 / speed, oldWords = 0.11 / speed, newWords = 0.21 / speed, newWordsAfter = 0.09 / speed
    static var changes: Animation { .timingCurve(0.3, 1 + bounce * 0.5, 0.45, 1, duration: change) }

    /// A row drawn again later stands at once.
    static let fresh = 1.0
    static func comes(_ cameAt: Double?, now: Double = ProcessInfo.processInfo.systemUptime) -> Bool {
        guard let cameAt, !Motion.stillForTests else { return false }
        return now - cameAt < fresh
    }
}

/// What the open conversation knows of its bubbles while they move: how high each is, and where the thinking bubble and the text
/// field are. A bubble's way is the height that came or went beneath it.
@MainActor @Observable
final class ChatRoom {
    static let thinking = "thinking"
    static func piece(_ row: String, _ i: Int) -> String { "\(row)/\(i)" }

    /// The height of each measured bubble, with the gap over it.
    private(set) var heights: [String: CGFloat] = [:]
    /// Something came while the person was here: from now on the bubbles move.
    var awake = false
    /// The thinking bubble's own size as it stands on the screen, mid-change too, and whether it stands there.
    @ObservationIgnored var thinkingSize = CGSize.zero
    @ObservationIgnored var thinks = false
    /// The text field, on the screen.
    @ObservationIgnored var field = CGRect.zero
    /// How high the conversation's part of the screen is.
    @ObservationIgnored var sight: CGFloat = 1000

    func measured(_ key: String, _ height: CGFloat) { if heights[key] != height { heights[key] = height } }
}

/// Where a bubble stands: how many are between it and the end, and how much stands beneath it.
struct BubblePlace: Equatable {
    var after = 0
    var below: CGFloat = 0
    var moves = false
    /// As much beneath it and it is out of sight, before the change too: it is simply where it is.
    var sight = CGFloat.infinity
}

/// A bubble that makes room: it is drawn where it was and springs to where it is now.
struct MakesRoom: ViewModifier {
    let place: BubblePlace
    func body(content: Content) -> some View {
        content.animation(place.moves && place.below < place.sight ? MessageMotion.spring(MessageMotion.near(max(0, place.after - 1))) : nil) {
            $0.modifier(Follows(followed: place.below, below: place.below))
        }
    }
    private struct Follows: ViewModifier, @preconcurrency Animatable {
        var followed: CGFloat
        let below: CGFloat
        var animatableData: CGFloat { get { followed } set { followed = newValue } }
        func body(content: Content) -> some View { content.offset(y: below - followed) }
    }
}

/// A bubble that comes by itself, with the same light push.
struct Arrives: ViewModifier {
    let anchor: UnitPoint
    @State private var here: Bool
    init(_ comes: Bool, anchor: UnitPoint = .bottomLeading) { self.anchor = anchor; _here = State(initialValue: !comes) }
    func body(content: Content) -> some View {
        content
            .animation(MessageMotion.spring(1)) { $0.scaleEffect(here ? 1 : MessageMotion.smaller, anchor: anchor).offset(y: here ? 0 : MessageMotion.lower) }
            .animation(.easeOut(duration: MessageMotion.shows)) { $0.opacity(here ? 1 : 0) }
            .onAppear { here = true }
    }
}

/// The person's message comes out of the text field into its place, with one light tick.
struct Leaves: ViewModifier {
    private let field: CGRect
    /// How much of its way is still to go, and the way itself, known once it is laid out.
    @State private var left: CGFloat
    @State private var way: CGSize?
    init(_ leaves: Bool, room: ChatRoom) {
        field = leaves ? room.field : .zero
        _left = State(initialValue: leaves && room.field != .zero ? 1 : 0)
    }
    func body(content: Content) -> some View {
        content
            .animation(MessageMotion.spring(1)) { $0.modifier(On(way: way ?? .zero, left: left)) }
            .animation(.easeOut(duration: MessageMotion.leaves)) { $0.opacity(left == 0 ? 1 : 0) }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { at in
                guard left != 0 else { return }
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                way = CGSize(width: max(field.minX, 16) + 14 - at.minX, height: field.minY + 2 - at.minY)
                left = 0
            }
    }
    private struct On: ViewModifier, @preconcurrency Animatable {
        let way: CGSize
        var left: CGFloat
        var animatableData: CGFloat { get { left } set { left = newValue } }
        func body(content: Content) -> some View { content.offset(x: way.width * left, y: way.height * left) }
    }
}

/// The thinking bubble a message grows from: the size it had and the words it said.
struct Becoming: Equatable {
    let size: CGSize
    let words: String
}
extension EnvironmentValues {
    @Entry var becoming: Becoming?
}

/// The bubble's ground on its way from one size to another: it stays where it stands, at the bottom of its leading edge.
struct GrowingGround: Shape {
    var from: CGSize
    var grown: Double
    let radius: CGFloat
    var animatableData: Double { get { grown } set { grown = newValue } }
    func path(in rect: CGRect) -> Path {
        let w = max(2 * radius, from.width + (rect.width - from.width) * grown), h = max(2 * radius, from.height + (rect.height - from.height) * grown)
        return RoundedRectangle(cornerRadius: radius, style: .continuous).path(in: CGRect(x: rect.minX, y: rect.maxY - h, width: w, height: h))
    }
}

/// The thinking bubble a component follows: it goes where it stood while the component comes.
struct GivesWay: View {
    let from: Becoming
    @State private var gone = false
    var body: some View {
        RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous).fill(Theme.botBubble)
            .overlay(alignment: .leading) { Text(from.words).font(.body).foregroundStyle(Theme.subtle).lineLimit(1).padding(.horizontal, ChatRhythm.horizontal) }
            .frame(width: from.size.width, height: from.size.height)
            .animation(.linear(duration: MessageMotion.oldWords)) { $0.opacity(gone ? 0 : 1) }
            .accessibilityHidden(true).allowsHitTesting(false)
            .onAppear { gone = true }
    }
}

/// One bubble or component of a bot's message as it comes: out of the thinking bubble, by itself, or there already.
struct ComingPiece<Content: View>: View {
    let place: BubblePlace
    let key: String
    let room: ChatRoom?
    let isBubble: Bool
    let content: Content
    @State private var from: Becoming?
    private let comes: Bool

    init(comes: Bool, became: String?, isBubble: Bool, place: BubblePlace, key: String, room: ChatRoom?, @ViewBuilder content: () -> Content) {
        self.comes = comes; self.isBubble = isBubble; self.place = place; self.key = key; self.room = room; self.content = content()
        let from: Becoming? = if comes, let became, let room, room.thinks, room.thinkingSize.width > 0 { Becoming(size: room.thinkingSize, words: became) } else { nil }
        _from = State(initialValue: from)
    }
    var body: some View {
        content
            .environment(\.becoming, isBubble ? from : nil)
            .modifier(Arrives(comes && (from == nil || !isBubble)))
            .background(alignment: .bottomLeading) { if !isBubble, let from { GivesWay(from: from) } }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(key, $0) }
            .modifier(MakesRoom(place: place))
    }
}

/// A message that was the thinking bubble: the same bubble grows to its size, the old words fade in it and the new ones come in.
struct Became: ViewModifier {
    let from: Becoming
    let radius: CGFloat
    @State private var grown = false
    func body(content: Content) -> some View {
        content
            .animation(.linear(duration: MessageMotion.newWords).delay(MessageMotion.newWordsAfter)) { $0.opacity(grown ? 1 : 0) }
            .background(alignment: .bottomLeading) {
                Text(from.words).font(.body).foregroundStyle(Theme.subtle).lineLimit(1).fixedSize()
                    .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
                    .animation(.linear(duration: MessageMotion.oldWords)) { $0.opacity(grown ? 0 : 1) }
                    .accessibilityHidden(true)
            }
            // Old words and new are only ever seen inside the bubble as it stands.
            .animation(MessageMotion.changes) { $0.clipShape(GrowingGround(from: from.size, grown: grown ? 1 : 0, radius: radius)) }
            .background { Color.clear.animation(MessageMotion.changes) { $0.background(Theme.botBubble, in: GrowingGround(from: from.size, grown: grown ? 1 : 0, radius: radius)) } }
            .onAppear { grown = true }
    }
}
