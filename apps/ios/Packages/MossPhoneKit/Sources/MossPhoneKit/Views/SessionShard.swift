import JavaScriptCore
import SwiftUI

extension EnvironmentValues {
    @Entry var personalShard: ShardDesign? = nil
}

/// Generate the same personal cut as the desktop. Only paths and numbers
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
            let shape, seam, back: String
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
            "\nfunction cutForPhone(id, options) { return JSON.stringify(makeBot(id, options)); }")
    }

    // The native tab row creates its image in a detached ImageRenderer, outside
    // SwiftUI's environment. Keep only the current account's committed design.
    var tabDesign = ShardDesign.standard

    // A nil override means the seed chooses the seam. Resolve the same
    // cached recipe as the tab image, including when no swatch was picked.
    func accent(for design: ShardDesign?) -> Color {
        personalCut(stillSize: 23, design: design)?.seam ?? Theme.waitingText
    }

    func personalCut(stillSize: CGFloat?, design: ShardDesign? = nil) -> Cut? {
        let design = design ?? tabDesign
        let key = "\(stillSize ?? 0):\(design.shape ?? ""):\(design.pieces ?? 0):\(design.seam ?? ""):\(design.seed)" as NSString
        if let hit = cache.object(forKey: key) { return hit }
        var options: [String: Any] = [:]
        if let shape = design.shape { options["shape"] = shape }
        if let pieces = design.pieces { options["pieces"] = pieces }
        if let seam = design.seam { options["seam"] = seam }
        guard let json = context.objectForKeyedSubscript("cutForPhone")?.call(withArguments: [design.seed, options])?.toString(),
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
    var previewMood: ShardMood? = nil
    @Environment(\.personalShard) private var design

    var body: some View {
        let cut = ShardLibrary.shared.personalCut(stillSize: time == nil ? size : nil, design: design)
        let asking = waiting || row?.badge == .needsYou
        let mood: ShardMood = previewMood ?? (row?.motion == .ended ? .asleep : asking ? .idle : working ? .working : row?.motion == .running ? .thinking : .idle)
        let asleep = mood == .asleep
        Canvas { context, bounds in
            guard let cut else { return }
            let r = cut.recipe
            let t = time ?? 0
            let thinking = mood == .thinking
            let busy = mood == .working
            let done = t.truncatingRemainder(dividingBy: 3.4) / 3.4
            func easeOut(_ x: Double) -> Double { 1 - pow(1 - min(1, max(0, x)), 2) }
            func pulse(_ period: Double, _ offset: Double = 0) -> Double {
                (1 - cos((t + offset) * 2 * .pi / period)) / 2
            }
            let scale = bounds.width / 880
            context.translateBy(x: bounds.width / 2, y: bounds.height / 2)
            context.scaleBy(x: scale, y: scale)
            if asleep { context.rotate(by: .degrees(-13)) }
            else if time != nil && mood == .done {
                let peak = done < 0.21 ? easeOut((done - 0.15) / 0.06) : 1 - easeOut((done - 0.21) / 0.09)
                context.scaleBy(x: 1 + peak * 0.06, y: 1 + peak * 0.06)
            } else if time != nil && mood == .idle {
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
                    } else if mood == .done {
                        let p = easeOut(done / 0.15)
                        reach = done < 0.15 ? 62 - 65 * p : -3 * (1 - easeOut((done - 0.15) / 0.07))
                        turn = sign * 8 * (1 - p)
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
            if asking || row?.status == .failed || working || row?.motion == .running {
                Circle().fill(asking ? Theme.waiting : row?.status == .failed ? Color(uiColor: .systemRed) : Color.primary)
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
