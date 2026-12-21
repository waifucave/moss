import SwiftUI

extension MossIcon {
    /// Resolve a tool name to artwork before it reaches the status line.
    public static func tool(named wire: String) -> MossIcon {
        func key(_ part: String) -> String { part.filter { $0 != "_" && $0 != "-" && $0 != " " } }
        var parts = wire.lowercased().components(separatedBy: "__")
        if parts.first == "mcp" || parts.first == "plugin" { parts.removeFirst() }
        if MossToolData.local.contains(parts.first ?? "") { parts.removeFirst() }
        let leaf = parts.popLast() ?? ""
        let server = key(parts.first ?? "")
        if let icon = MossToolData.server(server) { return icon }
        if !server.isEmpty && !MossToolData.passthrough.contains(server) { return .plugin }
        return MossToolData.call(key(leaf)) ?? MossToolData.call(key(String(leaf.prefix { $0 != " " })))
            ?? (server.isEmpty ? .tools : .plugin)
    }
}

/// A pose changes only the ink inside the screen. The frame and its pen stay fixed.
struct ToolPose: Sendable {
    let ms, x, y, opacity, length: Double

    init(_ ms: Double, _ x: Double, _ y: Double, _ opacity: Double, _ length: Double) {
        self.ms = ms
        self.x = x
        self.y = y
        self.opacity = opacity
        self.length = length
    }

    static func sample(_ frames: [ToolPose], at ms: Double) -> ToolPose {
        guard let i = frames.firstIndex(where: { $0.ms >= ms }) else { return frames[frames.count - 1] }
        if i == 0 { return frames[0] }
        let a = frames[i - 1], b = frames[i]
        let t = (ms - a.ms) / (b.ms - a.ms)
        func mix(_ start: Double, _ end: Double) -> Double { start + (end - start) * t }
        return ToolPose(ms, mix(a.x, b.x), mix(a.y, b.y), mix(a.opacity, b.opacity), mix(a.length, b.length))
    }
}

private struct ToolLayers {
    let frame: Path
    let moving: Path
    let poses: [ToolPose]

    init(_ icon: MossIcon, fixed: Int, poses: [ToolPose]) throws {
        let sections = icon.pathData.components(separatedBy: " M")
        frame = try SVGPath.path(sections.prefix(fixed).joined(separator: " M"))
        moving = try SVGPath.path("M" + sections.dropFirst(fixed).joined(separator: " M"))
        self.poses = poses
    }

    static let terminal = try? ToolLayers(.terminal, fixed: MossToolData.terminalFixed, poses: MossToolData.terminal)
    static let pointer = try? ToolLayers(.computerUse, fixed: MossToolData.pointerFixed, poses: MossToolData.pointer)
}

/// A live status mark. Resting controls and the session picker always use MossGlyph.
struct LiveToolGlyph: View {
    let icon: MossIcon
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.scenePhase) private var phase
    @ScaledMetric private var side: CGFloat = 18
    private var layers: ToolLayers? {
        switch icon {
        case .terminal: ToolLayers.terminal
        case .computerUse: ToolLayers.pointer
        default: nil
        }
    }

    var body: some View {
        if let layers, !reduce, !Motion.stillForTests, phase == .active {
            TimelineView(.animation(minimumInterval: 1.0 / 30)) { tick in
                let ms = (tick.date.timeIntervalSinceReferenceDate * 1000).truncatingRemainder(dividingBy: Double(MossToolData.duration))
                let pose = ToolPose.sample(layers.poses, at: ms)
                Canvas { context, size in
                    let scale = size.width / MossIcon.gridSize
                    context.scaleBy(x: scale, y: scale)
                    let pen = StrokeStyle(lineWidth: MossIcon.stroke, lineCap: .round, lineJoin: .round)
                    context.stroke(layers.frame, with: .foreground, style: pen)
                    context.translateBy(x: pose.x, y: pose.y)
                    context.opacity = pose.opacity
                    let inside = pose.length == 1 ? layers.moving : layers.moving.trimmedPath(from: 0, to: pose.length)
                    context.stroke(inside, with: .foreground, style: pen)
                }
                .frame(width: side, height: side)
            }
        } else {
            MossGlyph(icon, size: 18)
        }
    }
}
