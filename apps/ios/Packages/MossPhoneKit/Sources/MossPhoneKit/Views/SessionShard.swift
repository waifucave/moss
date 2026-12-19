import JavaScriptCore
import SwiftUI

/// Run the same seeded cuts as the desktop once per identity. Only paths and numbers
/// cross into Swift. Canvas draws every frame, including the system tab label images.
@MainActor
final class ShardLibrary {
    static let shared = ShardLibrary()
    private let context = JSContext()!
    private let cache = NSCache<NSString, Cut>()

    final class Cut {
        struct Recipe: Decodable {
            struct Piece: Decodable { let d: String; let out: [Double] }
            struct Still: Decodable { let pieces: [String] }
            let seam, back: String
            let pieces: [Piece]
            let tiny, small, mid: Still
            let reach, turnDegrees, breathSeconds, staggerSeconds: Double
            let whole: String?
        }
        let recipe: Recipe
        let back: Path
        let pieces: [Path]
        let seam: Color

        init(_ r: Recipe, stillSize: CGFloat?) throws {
            recipe = r
            back = try SVGPath.path(r.back)
            seam = Theme.color(hex: r.seam)
            if let size = stillSize, size < 56 {
                let cut = size < 20 ? r.tiny : size < 32 ? r.small : r.mid
                pieces = try cut.pieces.map(SVGPath.path)
            } else {
                pieces = try r.pieces.map { try SVGPath.path($0.d) }
            }
        }
    }

    private init() {
        cache.countLimit = 256
        guard let url = Bundle.module.url(forResource: "shard-bots", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8) else { return }
        context.evaluateScript(source.replacingOccurrences(of: "\nexport ", with: "\n") +
            "\nfunction cutForPhone(id) { return JSON.stringify(makeBot(id)); }")
    }

    /// The generator needs a seed. Use one stable default until the paired computer supplies the person's selection.
    func personalCut(stillSize: CGFloat?) -> Cut? {
        cut("moss-code", stillSize: stillSize)
    }

    private func cut(_ id: String, stillSize: CGFloat?) -> Cut? {
        let key = "\(stillSize ?? 0):\(id)" as NSString
        if let hit = cache.object(forKey: key) { return hit }
        guard let json = context.objectForKeyedSubscript("cutForPhone")?.call(withArguments: [id])?.toString(),
              let recipe = try? JSONDecoder().decode(Cut.Recipe.self, from: Data(json.utf8)),
              let value = try? Cut(recipe, stillSize: stillSize) else { return nil }
        cache.setObject(value, forKey: key)
        return value
    }
}

struct ShardFrame: View {
    var row: SessionRow? = nil
    var waiting = false
    var working = false
    let size: CGFloat
    let time: Double?

    var body: some View {
        let cut = ShardLibrary.shared.personalCut(stillSize: time == nil ? size : nil)
        let asleep = row?.motion == .ended
        let asking = waiting || row?.badge == .needsYou
        Canvas { context, bounds in
            guard let cut else { return }
            let r = cut.recipe
            let t = time ?? 0
            let thinking = !asking && row?.motion == .running
            let busy = working && !asking
            func pulse(_ period: Double, _ offset: Double = 0) -> Double {
                (1 - cos((t + offset) * 2 * .pi / period)) / 2
            }
            let scale = bounds.width / 880
            context.translateBy(x: bounds.width / 2, y: bounds.height / 2)
            context.scaleBy(x: scale, y: scale)
            if asleep { context.rotate(by: .degrees(-13)) }
            else if time != nil && !thinking && !busy {
                if r.whole == "rock" {
                    context.translateBy(x: 0, y: 300)
                    context.rotate(by: .degrees(8 * pulse(2.6) - 4))
                    context.translateBy(x: 0, y: -300)
                } else if r.whole == "sway" {
                    context.rotate(by: .degrees(14 * pulse(6.4) - 7))
                }
            }
            context.translateBy(x: -500, y: -500)
            context.fill(cut.back, with: .color(cut.seam.opacity(asleep && time != nil ? 0.4 : 1)))
            for (index, path) in cut.pieces.enumerated() {
                var piece = context
                if time != nil {
                    let j = Double(index)
                    let sign: Double = index.isMultiple(of: 2) ? 1 : -1
                    let reach, turn: Double
                    if asleep {
                        reach = 4 * pulse(7.5); turn = 0
                    } else if busy {
                        let phase = (t + 2 - j * 0.5).truncatingRemainder(dividingBy: 2)
                        reach = phase < 0.52 ? 11 * (1 - cos(phase * 2 * .pi / 0.52)) : 0
                        turn = 0
                    } else if thinking {
                        let p = pulse(2.8, j * 0.6)
                        reach = 40 + 16 * p; turn = sign * (5 - 10 * p)
                    } else {
                        let p = pulse(r.breathSeconds, j * r.staggerSeconds)
                        reach = r.reach * p; turn = sign * r.turnDegrees * p
                    }
                    let direction = r.pieces[index].out
                    let rect = path.boundingRect
                    piece.translateBy(x: rect.midX + direction[0] * reach, y: rect.midY + direction[1] * reach)
                    piece.rotate(by: .degrees(turn))
                    piece.translateBy(x: -rect.midX, y: -rect.midY)
                }
                piece.fill(path, with: .color(.primary))
            }
        }
        .frame(width: size, height: size)
        .opacity(asleep && time == nil ? 0.65 : 1)
        .overlay(alignment: .bottomTrailing) {
            if asking || row?.status == .failed {
                Circle().fill(asking ? Theme.waiting : Color(uiColor: .systemRed))
                    .frame(width: 7, height: 7)
                    .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 1.5))
            }
        }
        .accessibilityHidden(true)
    }
}

struct SessionShard: View {
    var row: SessionRow? = nil
    var waiting = false
    var working = false
    let size: CGFloat
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var visible = false

    var body: some View {
        let still = reduce || Motion.stillForTests || (!working && row?.motion != .running)
        TimelineView(.animation(minimumInterval: 0.25, paused: still || phase != .active || !visible)) { tick in
            ShardFrame(row: row, waiting: waiting, working: working, size: size,
                       time: still ? nil : tick.date.timeIntervalSinceReferenceDate)
        }
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
    }
}
