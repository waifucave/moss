import SwiftUI

enum DaybreakPhase: Equatable {
    case welcome, reaching, waiting, unavailable, offline

    var faceMood: BotFaceView.Mood {
        switch self {
        case .reaching: .asleep
        case .waiting: .thinking
        case .unavailable, .offline: .stuck
        case .welcome: .listening
        }
    }

    var shardMood: ShardMood {
        switch self {
        case .reaching: .thinking
        case .waiting: .working
        case .unavailable, .offline: .asleep
        case .welcome: .idle
        }
    }

    static func link(offline: Bool, slow: Bool, expired: Bool) -> Self {
        if offline { return .offline }
        if expired { return .unavailable }
        return slow ? .waiting : .reaching
    }
}

/// Static landscape, with the same animated characters used in the apps.
struct DaybreakScene: View {
    let app: PhoneApp
    let phase: DaybreakPhase
    var compact = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var scenePhase

    @Environment(\.demoDoor) private var demoDoor
    @State private var visible = false
    private var moving: Bool { visible && demoDoor?.isOpen != true && !reduced && !Motion.stillForTests && scenePhase == .active }
    @ViewBuilder private func character(_ time: Double?) -> some View {
        if app == .moss {
            BotFaceView(name: "MOSS", face: BotFaceSpec(shape: "tile", color: "coral", eyes: "round", material: "glow"),
                        mood: phase.faceMood, size: compact ? 60 : 88, tracksScroll: false, initialElapsed: phase == .reaching ? 1.4 : 0.65)
        } else {
            ShardFrame(size: compact ? 58 : 84, time: time, previewMood: phase.shardMood)
        }
    }
    private var hill: Color { Theme.color(hex: scheme == .dark ? "#F7B243" : "#DD9825") }
    private var sunlight: RadialGradient {
        RadialGradient(colors: [.orange.opacity(0.35), .yellow.opacity(0.055)], center: .center, startRadius: 0, endRadius: compact ? 56 : 80)
    }

    var body: some View {
        ZStack {
            Circle().fill(sunlight).frame(width: compact ? 110 : 160)
            Ellipse().fill(sunlight).frame(width: compact ? 130 : 185, height: 26).offset(y: compact ? 35 : 48)
            Canvas { context, size in
                context.scaleBy(x: size.width / 360, y: size.height / 216)
                for i in 0..<3 {
                    let n = CGFloat(i)
                    var band = Path()
                    band.move(to: CGPoint(x: 4, y: 160 + n * 8))
                    band.addQuadCurve(to: CGPoint(x: 169, y: 157 + n * 8), control: CGPoint(x: 68, y: 101 + n * 31))
                    band.addQuadCurve(to: CGPoint(x: 356, y: 123 + n * 28), control: CGPoint(x: 270, y: 213 - n * 15))
                    band.addLine(to: CGPoint(x: 356, y: 216))
                    band.addLine(to: CGPoint(x: 4, y: 216))
                    band.closeSubpath()
                    context.fill(band, with: .color(hill.opacity(0.09 + Double(i) * 0.07)))
                }
            }
            .mask(Ellipse().fill(RadialGradient(colors: [.white, .clear], center: .center, startRadius: 0, endRadius: compact ? 104 : 156))
                .scaleEffect(x: 1, y: 0.53).offset(y: compact ? 30 : 44))
            Canvas { context, size in
                let sparks: [(CGFloat, CGFloat, CGFloat)] = [(86,64,5),(251,47,7),(288,97,3),(120,29,3),(59,122,2),(275,153,4)]
                context.scaleBy(x: size.width / 360, y: size.height / 216)
                for (x,y,r) in sparks {
                    var path = Path()
                    path.move(to: CGPoint(x: x, y: y-r))
                    for point in [CGPoint(x: x+r, y: y), CGPoint(x: x, y: y+r), CGPoint(x: x-r, y: y), CGPoint(x: x, y: y-r)] {
                        path.addQuadCurve(to: point, control: CGPoint(x: x, y: y))
                    }
                    context.fill(path, with: .color(hill))
                }
            }
            if moving {
                TimelineView(.animation(minimumInterval: 1.0 / 15)) { tick in
                    let time = tick.date.timeIntervalSinceReferenceDate
                    character(time).offset(y: 2.5 * (cos(time * .pi / 1.65) - 1))
                }
            } else if visible && demoDoor?.isOpen != true {
                character(nil)
            }
        }
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .aspectRatio(5.0 / 3.0, contentMode: .fit)
        .frame(maxWidth: compact ? 215 : 345)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

struct DaybreakPage<Actions: View>: View {
    let app: PhoneApp
    let phase: DaybreakPhase
    let title: String
    let detail: String
    /// What stands at the page's very bottom, below all the rest.
    var foot: AnyView? = nil
    @ViewBuilder let actions: () -> Actions
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                if let foot {
                    // In the page's own column: on a small phone or with large text it comes after the rest, by scrolling.
                    VStack(spacing: 0) {
                        Spacer(minLength: 0)
                        page(proxy)
                        Spacer(minLength: 0)
                        foot
                    }
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                } else {
                    page(proxy).frame(maxWidth: .infinity, minHeight: proxy.size.height)
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Theme.color(hex: scheme == .dark ? "#1C1B19" : "#FCFBF7").ignoresSafeArea())
        .tint(Theme.accent)
    }

    private func page(_ proxy: GeometryProxy) -> some View {
        VStack(spacing: 18) {
            DaybreakScene(app: app, phase: phase, compact: typeSize.isAccessibilitySize || proxy.size.height < 550)
            Text(title).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
            if !detail.isEmpty { Text(detail).foregroundStyle(Theme.subtle) }
            actions()
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: 430)
        .padding(.horizontal, 24).padding(.vertical, 22)
    }
}

struct DaybreakAction: View {
    let title: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).frame(maxWidth: .infinity).foregroundStyle(Color(uiColor: .systemBackground))
        }
        .buttonStyle(.borderedProminent).controlSize(.large).tint(Theme.accent)
    }
}
