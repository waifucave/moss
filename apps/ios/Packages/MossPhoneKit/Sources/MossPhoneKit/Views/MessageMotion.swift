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

    /// The same as an animation, for what moves by itself.
    private struct Push: CustomAnimation {
        func animate<V: VectorArithmetic>(value: V, time: TimeInterval, context: inout AnimationContext<V>) -> V? {
            time >= over ? nil : value.scaled(by: 1 - springAt(time, 1))
        }
    }
    static let spring = Animation(Push())

    /// A bubble that comes by itself: a little smaller and lower, for a moment.
    static let smaller = 1 - 0.2 * strength, lower: CGFloat = 10, shows = 0.14
    /// One that comes out of the text field.
    static let leaves = 0.09
    /// The thinking bubble goes to its next words, or becomes the message.
    static let change = 0.34 / speed, oldWords = 0.11 / speed, newWords = 0.21 / speed, newWordsAfter = 0.09 / speed
    static var changes: Animation { .timingCurve(0.3, 1 + bounce * 0.5, 0.45, 1, duration: change) }
    /// The same, `t` seconds after it began.
    static func changed(_ t: Double) -> Double { t >= change ? 1 : changing.value(at: t / change) }
    private static let changing = UnitCurve.bezier(startControlPoint: UnitPoint(x: 0.3, y: 1 + bounce * 0.5), endControlPoint: UnitPoint(x: 0.45, y: 1))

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
    /// The thinking bubble alone, and with the screen in it.
    static let thinking = "thinking", thinkingScreen = "thinking/screen"
    static func piece(_ row: String, _ i: Int) -> String { "\(row)/\(i)" }
    /// The line over a reply that says what it answers.
    static func quote(_ row: String) -> String { "quote/" + row }
    /// A question's card: the same one in its own row and at the end, open and answered.
    static func question(_ call: String) -> String { "question/" + call }

    /// The height of each measured bubble, with the gap over it. Whoever asks for some hears of those alone: the rows of an earlier page, far from the end,
    /// don't have the whole conversation drawn again as they are measured.
    struct Heights {
        fileprivate let room: ChatRoom
        @MainActor subscript(_ key: String) -> CGFloat? {
            _ = room.remeasured
            room.asked.insert(key)
            return room.measures[key]
        }
    }
    var heights: Heights { Heights(room: self) }
    @ObservationIgnored private var measures: [String: CGFloat] = [:]
    @ObservationIgnored private var asked: Set<String> = []
    private var remeasured = 0
    /// Something came while the person was here: from now on the bubbles move.
    var awake = false
    /// The thinking bubble's own size as it stands on the screen, mid-change too, and whether it stands there.
    @ObservationIgnored var thinkingSize = CGSize.zero
    @ObservationIgnored var thinks = false
    /// The letters of its step that are there now.
    @ObservationIgnored var thinkingWords = ""
    /// The text field, on the screen.
    @ObservationIgnored var field = CGRect.zero
    /// How high the conversation's part of the screen is.
    @ObservationIgnored var sight: CGFloat = 1000

    func measured(_ key: String, _ height: CGFloat) {
        guard measures[key] != height else { return }
        measures[key] = height
        if asked.contains(key) { remeasured += 1 }
    }

    /// The clock of the bubbles that make room (s): it runs only while one of them moves.
    private(set) var now = 0.0
    @ObservationIgnored private var moving: [ObjectIdentifier: any Moving] = [:]
    @ObservationIgnored private var link: CADisplayLink?
    var runs: Bool { link != nil }

    func runs(_ m: any Moving) {
        moving[ObjectIdentifier(m)] = m
        guard link == nil else { return }
        let l = CADisplayLink(target: Frames(self), selector: #selector(Frames.frame))
        l.add(to: .main, forMode: .common)
        link = l
    }
    func tick(from start: Double, to now: Double) {
        moving = moving.filter { $0.value.tick(from: start, to: now) }
        self.now = now
        if moving.isEmpty { link?.invalidate(); link = nil }
    }
    /// The display link holds on to its target: this one lets the conversation go.
    private final class Frames: NSObject {
        weak var room: ChatRoom?
        init(_ room: ChatRoom) { self.room = room }
        @MainActor @objc func frame(_ link: CADisplayLink) {
            guard let room else { link.invalidate(); return }
            room.tick(from: link.timestamp, to: link.targetTimestamp)
        }
    }
}

/// Where a bubble stands: how many are between it and the end, and how much stands beneath it (none: out of sight, it is simply
/// where it is).
struct BubblePlace: Equatable {
    var after = 0
    var below: CGFloat?
    var moves = false
}

/// Something that moves by the conversation's clock: what began since the last frame begins at `start`; false once it stands.
@MainActor
protocol Moving: AnyObject {
    func tick(from start: Double, to now: Double) -> Bool
}

/// What one bubble still has to go: each push is a spring of its own, and they add up.
@MainActor
final class Moves: Moving {
    private var pushes: [(way: CGFloat, near: Double, at: Double?)] = []
    private var below: CGFloat?

    /// The bubble stands at `place` now: it is drawn where it was, and goes there.
    func stands(at place: BubblePlace, in room: ChatRoom) {
        guard place.below != below else { return }
        if place.moves, let was = below, let now = place.below {
            pushes.append((now - was, MessageMotion.near(max(0, place.after - 1)), nil))
            room.runs(self)
        }
        below = place.below
    }
    /// How far it still is from its place. The clock is only read, and so only followed, while there is a way.
    func way(in room: ChatRoom) -> CGFloat {
        if pushes.isEmpty { return 0 }
        let now = room.now
        return pushes.reduce(0) { $0 + $1.way * MessageMotion.springAt($1.at.map { max(0, now - $0) } ?? 0, $1.near) }
    }
    func tick(from start: Double, to now: Double) -> Bool {
        for i in pushes.indices where pushes[i].at == nil { pushes[i].at = start }
        pushes.removeAll { now - ($0.at ?? now) > MessageMotion.over }
        return !pushes.isEmpty
    }
}

/// A bubble that makes room: it is drawn where it was and springs to where it is now. By our own clock: the system's animations
/// jumped to near their end when a bubble's spring changed with its place (it is one further from the end).
struct MakesRoom: ViewModifier {
    let place: BubblePlace
    let room: ChatRoom?
    @State private var moves = Moves()
    func body(content: Content) -> some View { content.offset(y: way) }
    private var way: CGFloat {
        guard let room else { return 0 }
        moves.stands(at: place, in: room)
        return moves.way(in: room)
    }
}

/// A question's card among the bubbles: its height counts, and it makes room as they do.
struct QuestionSeat: ViewModifier {
    let call: String
    let place: BubblePlace
    let room: ChatRoom?
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(ChatRoom.question(call), $0) }
            .modifier(MakesRoom(place: place, room: room))
    }
}

/// A bubble that comes by itself, with the same light push.
struct Arrives: ViewModifier {
    let anchor: UnitPoint
    @State private var here: Bool
    init(_ comes: Bool, anchor: UnitPoint = .bottomLeading) { self.anchor = anchor; _here = State(initialValue: !comes) }
    func body(content: Content) -> some View {
        content
            .animation(MessageMotion.spring) { $0.scaleEffect(here ? 1 : MessageMotion.smaller, anchor: anchor).offset(y: here ? 0 : MessageMotion.lower) }
            .animation(.easeOut(duration: MessageMotion.shows)) { $0.opacity(here ? 1 : 0) }
            .onAppear { here = true }
    }
}

/// The line over a reply comes up from behind the bubble that the thinking bubble becomes: it shows on its way, or its end would stand beside the bubble at once.
struct ShowsAsItRises: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var here: Bool
    init(_ comes: Bool) { _here = State(initialValue: !comes) }
    func body(content: Content) -> some View {
        content
            .animation(reduceMotion ? nil : .easeOut(duration: MessageMotion.shows)) { $0.opacity(here ? 1 : 0) }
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
            .animation(MessageMotion.spring) { $0.modifier(On(way: way ?? .zero, left: left)) }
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
    let room: ChatRoom
    static func == (a: Becoming, b: Becoming) -> Bool { a.size == b.size && a.words == b.words && a.room === b.room }
}
extension EnvironmentValues {
    @Entry var becoming: Becoming?
}

/// The bubble's ground on its way from one size to another: it stays where it stands, at the bottom of its leading edge.
struct GrowingGround: Shape {
    let from: CGSize
    let grown: Double
    let radius: CGFloat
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
            .overlay(alignment: .leading) { Text(from.words).font(.body).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true).padding(.horizontal, ChatRhythm.horizontal) }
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
        let from: Becoming? = if comes, became != nil, let room, room.thinks, room.thinkingSize.width > 0 { Becoming(size: room.thinkingSize, words: room.thinkingWords.isEmpty ? " " : room.thinkingWords, room: room) } else { nil }
        _from = State(initialValue: from)
    }
    var body: some View {
        content
            .environment(\.becoming, isBubble ? from : nil)
            .modifier(Arrives(comes && (from == nil || !isBubble)))
            .background(alignment: .bottomLeading) { if !isBubble, let from { GivesWay(from: from) } }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(key, $0) }
            .modifier(MakesRoom(place: place, room: room))
    }
}

/// How long ago a bubble began to grow, by the conversation's clock.
@MainActor
final class Growth: Moving {
    private var at: Double?, begun = false, done = false
    func since(in room: ChatRoom) -> Double {
        if done { return .infinity }
        if !begun { begun = true; room.runs(self) }
        let now = room.now
        return at.map { max(0, now - $0) } ?? 0
    }
    func tick(from start: Double, to now: Double) -> Bool {
        if at == nil { at = start }
        done = now - at! > MessageMotion.over
        return !done
    }
}

/// A message that was the thinking bubble: the same bubble grows to its size, the old words fade in it and the new ones come in. By
/// our own clock: the system's animation of a shape moves the bubble's place too, and it hopped.
struct Became: ViewModifier {
    let from: Becoming
    let radius: CGFloat
    var rim = false
    @State private var growth = Growth()
    func body(content: Content) -> some View {
        let t = growth.since(in: from.room)
        let ground = GrowingGround(from: from.size, grown: MessageMotion.changed(t), radius: radius)
        content
            .opacity(min(1, max(0, (t - MessageMotion.newWordsAfter) / MessageMotion.newWords)))
            .background(alignment: .bottomLeading) {
                Text(from.words).font(.body).foregroundStyle(Theme.subtle).lineLimit(1).fixedSize()
                    .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
                    .opacity(max(0, 1 - t / MessageMotion.oldWords))
                    .accessibilityHidden(true)
            }
            // Old words and new are only ever seen inside the bubble as it stands.
            .clipShape(ground).background(Theme.botBubble, in: ground)
            .overlay {
                // Twice the rim's width, the outer half of it cut off: the ground on its way is no shape that can be stroked within.
                if rim { ground.stroke(BubbleRim.colour, lineWidth: 2 * BubbleRim.width).clipShape(ground).allowsHitTesting(false).accessibilityHidden(true) }
            }
    }
}
