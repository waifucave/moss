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
    let ms, x, y: Double

    init(_ ms: Double, _ x: Double, _ y: Double) {
        self.ms = ms
        self.x = x
        self.y = y
    }

    static func sample(_ frames: [ToolPose], at ms: Double) -> ToolPose {
        guard let i = frames.firstIndex(where: { $0.ms >= ms }) else { return frames[frames.count - 1] }
        if i == 0 { return frames[0] }
        let a = frames[i - 1], b = frames[i]
        let t = (ms - a.ms) / (b.ms - a.ms)
        func mix(_ start: Double, _ end: Double) -> Double { start + (end - start) * t }
        return ToolPose(ms, mix(a.x, b.x), mix(a.y, b.y))
    }
}

struct ToolLine: Sendable {
    let y: CGFloat
    let start, full, end: Double

    func fraction(at ms: Double) -> CGFloat {
        guard ms > start, ms < end else { return 0 }
        return CGFloat(min(1, (ms - start) / (full - start)))
    }
}

struct ToolLayers {
    private let isTerminal: Bool
    let frame: Path
    let moving: Path
    private let arrow, cursor: Path
    let poses: [ToolPose]

    init(_ icon: MossIcon, fixed: Int, poses: [ToolPose]) throws {
        isTerminal = icon == .terminal
        let sections = icon.pathData.components(separatedBy: " M")
        frame = try SVGPath.path(sections.prefix(fixed).joined(separator: " M"))
        moving = try SVGPath.path("M" + sections.dropFirst(fixed).joined(separator: " M"))
        if icon == .terminal {
            arrow = try SVGPath.path("M" + sections[fixed])
            cursor = try SVGPath.path("M" + sections[fixed + 1])
        } else {
            arrow = Path()
            cursor = Path()
        }
        self.poses = poses
    }

    @MainActor
    func mark(side: CGFloat, at ms: Double) -> some View {
        let pose = ToolPose.sample(self.poses, at: ms)
        return Canvas { context, size in
            let scale = size.width / MossIcon.gridSize
            context.scaleBy(x: scale, y: scale)
            let pen = StrokeStyle(lineWidth: MossIcon.stroke, lineCap: .round, lineJoin: .round)
            context.stroke(self.frame, with: .foreground, style: pen)
            if isTerminal {
                let bounds = CGRect(x: 0, y: 0, width: MossIcon.gridSize, height: MossIcon.gridSize)
                let inset = MossToolData.terminalInset
                context.clip(to: Path(bounds.insetBy(dx: inset, dy: inset)))
            }
            // Settle on the original path once the next prompt has arrived.
            let y = isTerminal ? pose.y.truncatingRemainder(dividingBy: Double(MossToolData.terminalAdvance)) : pose.y
            context.translateBy(x: pose.x, y: y)
            if !isTerminal || y == 0 {
                context.stroke(self.moving, with: .foreground, style: pen)
                return
            }
            if ms < MossToolData.terminalArrowEnd { context.stroke(arrow, with: .foreground, style: pen) }
            if ms < MossToolData.terminalCursorEnd { context.stroke(cursor, with: .foreground, style: pen) }
            let left = MossToolData.terminalLeft
            for line in MossToolData.terminalRows {
                let fraction = line.fraction(at: ms)
                guard fraction > 0 else { continue }
                var path = Path()
                path.move(to: CGPoint(x: left, y: line.y))
                path.addLine(to: CGPoint(x: left + (MossToolData.terminalRight - left) * fraction, y: line.y))
                context.stroke(path, with: .foreground, style: pen)
            }
            if ms >= MossToolData.terminalReturnAt {
                context.translateBy(x: 0, y: MossToolData.terminalAdvance)
                context.stroke(self.moving, with: .foreground, style: pen)
            }
        }
        .frame(width: side, height: side)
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
    @State private var entered = Date()
    private var layers: ToolLayers? {
        switch icon {
        case .terminal: ToolLayers.terminal
        case .computerUse: ToolLayers.pointer
        default: nil
        }
    }

    var body: some View {
        if let layers, !reduce, !Motion.stillForTests, phase == .active {
            MovesWhileSeen { seen in
                TimelineView(.animation(minimumInterval: icon == .terminal ? 1.0 / 60 : 1.0 / 30, paused: !seen)) { tick in
                    let terminal = icon == .terminal
                    let elapsed = terminal ? tick.date.timeIntervalSince(entered) : tick.date.timeIntervalSinceReferenceDate
                    let duration = terminal ? MossToolData.terminalDuration : MossToolData.pointerDuration
                    let ms = (max(0, elapsed) * 1000).truncatingRemainder(dividingBy: Double(duration))
                    #if DEBUG
                    let _ = CalmWatch.drew("tool")
                    #endif
                    layers.mark(side: side, at: ms)
                }
            }
            .onAppear { entered = Date() }
            .onChange(of: icon) { _, _ in entered = Date() }
        } else {
            MossGlyph(icon, size: 18)
        }
    }
}
