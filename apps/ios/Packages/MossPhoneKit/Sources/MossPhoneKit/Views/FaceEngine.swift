import Foundation
import JavaScriptCore

/// One frame of a bot, as the kit's `poseOf` gives it: plain numbers in a 1000 by 1000 square.
struct FacePose: Decodable, Sendable {
    var fill: String
    var eye: String
    var outline: [[Double]]
    var foot: Double
    var x: Double, y: Double, roll: Double, sx: Double, sy: Double
    var eyes: [[Double]]
}

/// A bot's outline and foot: fixed for the bot (`makeBot`), so read once when it is made, not each frame.
private struct FaceShape: Decodable { var outline: [[Double]]; var foot: Double }

/// Runs the living-bots kit itself (`packages/plugin-sdk/src/ui/faces/living-bots.js`, the same file the desktop draws
/// with, kept byte for byte in `Resources/`) in JavaScriptCore, so a bot's face is exactly the desktop's.
final class FaceEngine {
    @MainActor static let shared = FaceEngine()
    private let context = JSContext()!
    private(set) var ready = false

    init() {
        guard let url = Bundle.module.url(forResource: "living-bots", withExtension: "js"),
              var source = try? String(contentsOf: url, encoding: .utf8) else { return }
        source = source.replacingOccurrences(of: "\nexport ", with: "\n")
        if source.hasPrefix("export ") { source.removeFirst("export ".count) }
        context.evaluateScript(source)
        context.evaluateScript("""
        var __bots = {}, __lives = {};
        function __make(key, name, shape, color, eyes, temper, seed, mood, material) {
          var o = {}; if (shape) o.shape = shape; if (color) o.color = color; if (eyes) o.eyes = eyes; if (temper) o.temper = temper; if (seed >= 0) o.seed = seed;
          __bots[key] = makeBot(name, o);
          if (material === 'glow' && __bots[key].colorName === 'gold') __bots[key].color = '#F6A217';
          __lives[key] = wake(__bots[key], mood);
        }
        function __mood(key, mood) { setMood(__lives[key], mood); }
        function __pose(key, dt, px, dark) {
          var B = __bots[key], S = __lives[key]; if (!B) return '';
          step(B, S, dt, false);
          return JSON.stringify(poseOf(B, S, px, { dark: dark }));
        }
        function __shape(key) { var B = __bots[key]; return B ? JSON.stringify({ outline: B.outline, foot: B.foot }) : ''; }
        // A frame with no JSON: the moving numbers written into one typed array the app reads in place, the fill and the eyes' colour returned.
        // x, y, roll, sx, sy, foot, then the eye count, then each eye's length and its points.
        var __out = new Float64Array(1024);
        function __frame(key, dt, px, dark) {
          var B = __bots[key], S = __lives[key]; if (!B) return '';
          // The kit caps a physics step at 50 ms. Advance elapsed time between
          // idle paints, stopping on a blink so the closed eyes reach the screen.
          var closed = S.blink >= 0.36 && S.blink <= 0.55;
          var left = Math.min(dt, 1.5);
          do {
            var seconds = Math.min(left, 0.05);
            step(B, S, seconds, false);
            left -= seconds;
            if (S.mood === 'idle' && !closed && S.blink >= 0.36 && S.blink <= 0.55) break;
          } while (left > 0.000001);
          var p = poseOf(B, S, px, { dark: dark }), need = 7;
          for (var e = 0; e < p.eyes.length; e++) need += 1 + p.eyes[e].length;
          if (need > __out.length) __out = new Float64Array(need * 2);
          var o = __out, n = 0;
          o[n++] = p.x; o[n++] = p.y; o[n++] = p.roll; o[n++] = p.sx; o[n++] = p.sy; o[n++] = p.foot; o[n++] = p.eyes.length;
          for (var e = 0; e < p.eyes.length; e++) { var pts = p.eyes[e]; o[n++] = pts.length; for (var i = 0; i < pts.length; i++) o[n++] = pts[i]; }
          return p.fill + '|' + p.eye;
        }
        function __drop(key) { delete __bots[key]; delete __lives[key]; }
        function __colorName(name, shape, color, eyes, temper, seed) {
          var o = {}; if (shape) o.shape = shape; if (color) o.color = color; if (eyes) o.eyes = eyes; if (temper) o.temper = temper; if (seed >= 0) o.seed = seed;
          return makeBot(name, o).colorName;
        }
        """)
        ready = context.exception == nil
    }

    /// Each made bot's outline and foot, by key (read once at `make`).
    private var shapes: [String: FaceShape] = [:]

    func make(key: String, name: String, face: BotFaceSpec?, mood: String) {
        guard ready else { return }
        let seedArg: NSNumber = NSNumber(value: face?.seed.map { Int64($0) } ?? -1)
        context.objectForKeyedSubscript("__make").call(withArguments: [key, name, face?.shape ?? "", face?.color ?? "", face?.eyes ?? "", face?.temper ?? "", seedArg, mood, face?.material ?? ""])
        if let s = context.objectForKeyedSubscript("__shape").call(withArguments: [key])?.toString(), let d = s.data(using: .utf8),
           let shape = try? JSONDecoder().decode(FaceShape.self, from: d) {
            shapes[key] = shape
        } else {
            shapes[key] = nil
        }
    }
    func setMood(key: String, mood: String) {
        guard ready else { return }
        context.objectForKeyedSubscript("__mood").call(withArguments: [key, mood])
    }
    /// One frame: the kit steps the bot and writes the moving numbers into a typed array read here in place; the outline is
    /// the one read at `make`. No JSON per frame (it was about 8 KB, encoded and decoded on the main actor each frame).
    func pose(key: String, dt: Double, px: Double, dark: Bool) -> FacePose? {
        guard ready, let shape = shapes[key],
              let colours = context.objectForKeyedSubscript("__frame").call(withArguments: [key, dt, px, dark])?.toString().split(separator: "|"), colours.count == 2,
              let out = context.objectForKeyedSubscript("__out") else { return nil }
        let ctx = context.jsGlobalContextRef
        guard let obj = JSValueToObject(ctx, out.jsValueRef, nil), let raw = JSObjectGetTypedArrayBytesPtr(ctx, obj, nil) else { return nil }
        let count = JSObjectGetTypedArrayLength(ctx, obj, nil)
        let o = UnsafeBufferPointer(start: raw.assumingMemoryBound(to: Double.self), count: count)
        guard count >= 7 else { return nil }
        var eyes: [[Double]] = []
        var n = 7
        for _ in 0..<min(Int(o[6]), 8) {
            guard n < count else { break }
            let len = Int(o[n]); n += 1
            guard len >= 0, n + len <= count else { break }
            eyes.append(Array(o[n..<(n + len)])); n += len
        }
        return FacePose(fill: String(colours[0]), eye: String(colours[1]), outline: shape.outline, foot: o[5], x: o[0], y: o[1], roll: o[2], sx: o[3], sy: o[4], eyes: eyes)
    }

    /// The frame as it was made before (the whole pose as JSON, decoded here): kept only so the cost row can print both.
    func poseByJSON(key: String, dt: Double, px: Double, dark: Bool) -> FacePose? {
        guard ready, let s = context.objectForKeyedSubscript("__pose").call(withArguments: [key, dt, px, dark])?.toString(), !s.isEmpty,
              let d = s.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(FacePose.self, from: d)
    }
    private var colourNames: [String: String] = [:]

    /// The kit's own name for the colour of the bot with this name and these pins (`makeBot(...).colorName`): one of the ten,
    /// `ink`, or `custom` for a face colour pinned as a hex. What a card in this bot's reply wears is decided by this, the desktop's function.
    func colorName(name: String, face: BotFaceSpec?) -> String? {
        guard ready else { return nil }
        let seedText = face?.seed.map(String.init) ?? ""
        let key = [name, face?.shape ?? "", face?.color ?? "", face?.eyes ?? "", face?.temper ?? "", seedText].joined(separator: "\u{1}")
        if let hit = colourNames[key] { return hit }
        let seedArg: NSNumber = NSNumber(value: face?.seed.map { Int64($0) } ?? -1)
        let args: [Any] = [name, face?.shape ?? "", face?.color ?? "", face?.eyes ?? "", face?.temper ?? "", seedArg]
        guard let named = context.objectForKeyedSubscript("__colorName").call(withArguments: args)?.toString(), named != "undefined" else { return nil }
        colourNames[key] = named
        return named
    }

    func drop(key: String) {
        shapes[key] = nil
        guard ready else { return }
        context.objectForKeyedSubscript("__drop").call(withArguments: [key])
    }
}
