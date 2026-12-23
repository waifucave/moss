import Foundation
import QuartzCore

/// The faces that move, worked out together: one bot's face once, however many places draw it (the top of its chat and the side
/// panel show the same pose and the same blink at the same moment), and all that are due at a display tick in one go. Each place
/// takes a seat while it moves; with no seat taken nothing is worked out and no tick is asked for.
@MainActor
final class LivingFaces {
    static let shared = LivingFaces()

    struct Key: Hashable, Sendable {
        let look: String
        let dark: Bool
    }

    /// What one place asks for: its size, the bot's mood as it knows it, and how often it wants to be drawn.
    struct Seat {
        let size: CGFloat
        let mood: BotFaceView.Mood
        let interval: Double
    }

    /// The mood shown when two places know a different one: what the bot does comes before what it is.
    static func shown(_ moods: [BotFaceView.Mood]) -> BotFaceView.Mood {
        let order: [BotFaceView.Mood] = [.asking, .stuck, .working, .thinking, .listening, .done, .asleep, .idle]
        return order.first { moods.contains($0) } ?? .idle
    }

    private final class Face {
        let id = UUID().uuidString
        let name: String
        let spec: BotFaceSpec?
        var seats: [UUID: (seat: Seat, stream: AsyncStream<FaceAnimator.Frame>.Continuation)] = [:]
        var latest: [CGFloat: FaceAnimator.Frame] = [:]
        var cadence: FaceCadence?
        var last: Double?
        var left = 0.0
        init(name: String, spec: BotFaceSpec?) { self.name = name; self.spec = spec }
        var interval: Double { seats.values.map(\.seat.interval).min() ?? 1 }
    }

    private var faces: [Key: Face] = [:]
    private var loop: Task<Void, Never>?
    private var pace: Double?
    /// Faces nobody draws keep their pose for the next time; the ones left longest ago go beyond this many.
    static let kept = 24

    /// Takes a seat: this face's frames from now on, the pose it stands in first.
    func sit(_ id: UUID, at key: Key, name: String, spec: BotFaceSpec?, seat: Seat) -> AsyncStream<FaceAnimator.Frame> {
        let face = faces[key] ?? Face(name: name, spec: spec)
        faces[key] = face
        let (stream, frames) = AsyncStream<FaceAnimator.Frame>.makeStream(bufferingPolicy: .bufferingNewest(1))
        if let pose = face.latest[seat.size] { frames.yield(pose) }
        face.seats[id] = (seat, frames)
        face.cadence = FaceCadence(interval: face.interval)
        run()
        return stream
    }

    func leave(_ id: UUID, at key: Key) {
        guard let face = faces[key], let gone = face.seats.removeValue(forKey: id) else { return }
        gone.stream.finish()
        if face.seats.isEmpty { face.left = CACurrentMediaTime(); face.last = nil; face.cadence = nil }
        else { face.cadence = FaceCadence(interval: face.interval) }
        run()
        prune()
    }

    /// The pose a face was last drawn in at this size.
    func pose(_ key: Key, size: CGFloat) -> FaceAnimator.Frame? { faces[key]?.latest[size] }

    /// How many faces are being worked out now.
    var living: Int { faces.values.filter { !$0.seats.isEmpty }.count }

    /// One loop for all, at the pace of the quickest; none while nobody sits.
    private func run() {
        let next = faces.values.filter { !$0.seats.isEmpty }.map(\.interval).min()
        guard next != pace else { return }
        pace = next
        loop?.cancel()
        guard let next else { loop = nil; return }
        loop = Task { [weak self] in
            let subscription = UUID()
            defer { FaceDisplayClock.shared.stop(subscription) }
            for await time in FaceDisplayClock.shared.ticks(subscription, interval: next) {
                guard let self, !Task.isCancelled else { return }
                await self.draw(time)
            }
        }
    }

    private func draw(_ time: Double) async {
        var asks: [FaceAnimator.Ask] = [], due: [Face] = []
        for (key, face) in faces where !face.seats.isEmpty && face.cadence?.due(time) == true {
            let seats = face.seats.values.map(\.seat)
            asks.append(.init(key: face.id, look: key.look, name: face.name, face: face.spec, mood: Self.shown(seats.map(\.mood)).rawValue,
                              sizes: Array(Set(seats.map(\.size))), dark: key.dark, dt: face.last.map { min(1.5, max(0, time - $0)) } ?? 0))
            due.append(face)
            #if DEBUG
            if let last = face.last { FaceProbe.shared.record(id: face.id, dt: time - last, active: true, interval: face.interval) }
            #endif
            face.last = time
        }
        guard !asks.isEmpty else { return }
        let drawn = await FaceAnimator.shared.frames(asks)
        for (face, frames) in zip(due, drawn) {
            face.latest.merge(frames) { $1 }
            for (seat, stream) in face.seats.values { if let frame = frames[seat.size] { stream.yield(frame) } }
        }
    }

    private func prune() {
        let idle = faces.filter { $0.value.seats.isEmpty }.sorted { $0.value.left < $1.value.left }
        for (key, face) in idle.prefix(max(0, idle.count - Self.kept)) {
            faces[key] = nil
            let id = face.id
            Task { await FaceAnimator.shared.drop(id) }
        }
    }
}
