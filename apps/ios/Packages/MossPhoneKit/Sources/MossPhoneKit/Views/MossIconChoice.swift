/// Stable asset names for manual choices. The separate MossRelease asset is
/// selected by iOS when alternateIconName is nil.
enum MossIconChoice {
    static let faces = 1...6

    static func name(for face: Int) -> String {
        precondition(faces.contains(face))
        return face == 1 ? "AppIcon" : "AppIcon\(face)"
    }
}
