import Foundation

/// The shell stores one JSON string in account settings. A plain seed is also
/// valid. Only the four desktop fields are ever passed to the generator.
struct ShardDesign: Codable, Hashable, Sendable {
    static let setting = "plugin:moss/shell.appearance.shard"
    static let standard = ShardDesign(seed: "session-5")
    static let shapes = ["disc", "egg", "tile", "dome", "pebble", "lozenge"]
    static let swatches = [
        ("Gold", "#E5A72E"), ("Rose", "#E76F81"), ("Mint", "#59B98C"),
        ("Ember", "#DF8353"), ("Orchid", "#BD78BE"), ("Lime", "#A5BB4E")
    ]
    var seed: String
    var shape: String?
    var pieces: Int?
    var seam: String?

    static func read(_ raw: String?) -> Self {
        guard let raw, raw.utf16.count <= 8192 else { return .standard }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .standard }
        guard trimmed.first == "{" else { return Self(seed: raw) }
        guard let fields = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
              let seed = fields["seed"] as? String,
              !seed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .standard }
        var result = Self(seed: seed)
        if let shape = fields["shape"] as? String, shapes.contains(shape) { result.shape = shape }
        if let n = fields["pieces"] as? Int, (3...5).contains(n) { result.pieces = n }
        if let seam = fields["seam"] as? String, seam.utf8.count == 7, seam.first == "#",
           seam.dropFirst().allSatisfy({ $0.isHexDigit && $0.isASCII }) { result.seam = seam }
        return result
    }

    var wire: String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(self) else { return nil }
        let text = String(decoding: data, as: UTF8.self)
        guard text.utf16.count <= 8192, Self.read(text) == self else { return nil }
        return text
    }

    func withShape(_ shape: String) -> Self {
        var next = self
        next.shape = shape
        return next
    }
}

enum ShardMood: String, CaseIterable {
    case idle, thinking, working, done, asleep
}
