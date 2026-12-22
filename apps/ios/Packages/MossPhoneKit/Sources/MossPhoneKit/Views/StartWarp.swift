import SwiftUI
import MetalKit

/// Finds the window the opening stands in, once.
struct StartWarpHost: UIViewRepresentable {
    let start: (UIWindow?) -> Void

    final class Probe: UIView {
        var start: ((UIWindow?) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window, let start else { return }
            self.start = nil
            DispatchQueue.main.async { start(window) }
        }
    }
    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.isUserInteractionEnabled = false
        probe.start = start
        return probe
    }
    func updateUIView(_ view: Probe, context: Context) {}
}

/// The leaving's times, sizes and curves, as the desktop and Android have them.
struct StartWarpPose: Equatable {
    static let end: TimeInterval = 1.16
    /// 0 grey, 1 gold.
    var gold: CGFloat
    /// The ring's own time, 0 to 1. The ring is not there at 0.
    var ring: CGFloat
    /// How far the ring has run, in points.
    var radius: CGFloat
    var scale: CGFloat
    var logo: CGFloat
    /// The most the ring moves what it passes, in points.
    var bend: CGFloat
    var light: CGFloat

    init(at time: TimeInterval, reach: CGFloat) {
        func soft(_ t: CGFloat) -> CGFloat { t * t * (3 - 2 * t) }
        gold = soft(min(1, max(0, time / 0.3)))
        ring = min(1, max(0, (time - 0.4) / 0.76))
        let out = 1 - pow(1 - ring, 2.4)
        radius = out * reach * 1.3
        scale = ring > 0 ? 0.94 + 0.34 * out : 1 - 0.06 * gold
        logo = 1 - soft(min(1, ring / 0.42))
        bend = ring > 0 ? 12 * min(1, radius / 150) * pow(1 - ring, 0.8) : 0
        light = ring > 0 ? (1 - ring) * 0.55 / 3 : 0
    }
}

/// The logo turning gold and the ring that runs out from it, drawn over the window for a little more than a second. The
/// app stands live under it and takes every touch. Only the ring draws a picture of the app, bent.
final class StartWarpView: MTKView, MTKViewDelegate {
    private struct Values {
        var size: SIMD2<Float>, centre: SIMD2<Float>
        var page: SIMD4<Float>, ink: SIMD4<Float>
        var gold: Float, ring: Float, radius: Float, scale: Float, logo: Float, bend: Float, light: Float, hasApp: Float
    }

    private let queue: any MTLCommandQueue
    private let pipeline: any MTLRenderPipelineState
    private let grey: any MTLTexture, golden: any MTLTexture
    private var app: (any MTLTexture)?
    private weak var under: UIView?
    private let page: SIMD4<Float>, ink: SIMD4<Float>
    private let held: TimeInterval?
    private var began: CFTimeInterval?
    private var frames = 0
    private var shown: (() -> Void)?, done: (() -> Void)?

    init?(app kind: PhoneApp, dark: Bool, level: Double, held: TimeInterval?, over window: UIWindow) {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(),
              let library = try? device.makeLibrary(source: Self.shader, options: nil) else { return nil }
        let plan = MTLRenderPipelineDescriptor()
        plan.vertexFunction = library.makeFunction(name: "startCorner")
        plan.fragmentFunction = library.makeFunction(name: "startWarp")
        plan.colorAttachments[0].pixelFormat = .bgra8Unorm
        guard let pipeline = try? device.makeRenderPipelineState(descriptor: plan),
              let grey = Self.logo(device, scale: window.traitCollection.displayScale, draw: { cg in
                  cg.addPath(StartMark.path(kind)); cg.setFillColor(gray: 1, alpha: 1); cg.fillPath()
              }),
              let golden = Self.logo(device, scale: window.traitCollection.displayScale, draw: { StartMark.drawGold(kind, in: $0) }) else { return nil }
        (self.queue, self.pipeline, self.grey, self.golden, self.held) = (queue, pipeline, grey, golden, held)
        page = dark ? [0, 0, 0, 1] : [1, 1, 1, 1]
        let tone: Float = dark ? 0xED / 255 : 0x1F / 255
        ink = [tone, tone, tone, Float(level)]
        under = window.rootViewController?.view
        super.init(frame: window.bounds, device: device)
        colorPixelFormat = .bgra8Unorm
        (layer as? CAMetalLayer)?.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        isOpaque = false
        clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        preferredFramesPerSecond = window.screen.maximumFramesPerSecond
        delegate = self
        window.addSubview(self)
    }
    required init(coder: NSCoder) { fatalError("made in code only") }

    func run(shown: @escaping () -> Void, done: @escaping () -> Void) {
        (self.shown, self.done) = (shown, done)
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        let now = CACurrentMediaTime()
        frames += 1
        // Two frames of the same picture first: the page under this one goes only when this one is on the screen.
        if frames == 3 { shown?(); shown = nil; began = now }
        let time = min(held ?? .infinity, began.map { now - $0 } ?? 0)
        if time >= StartWarpPose.end || window == nil { leave(); return }
        // The app's picture is taken in the logo's rest, when a long frame can't be seen.
        if app == nil, let began, now - began > 0.31 { app = picture() }

        let centre = CGPoint(x: bounds.midX, y: bounds.midY)
        let pose = StartWarpPose(at: time, reach: hypot(centre.x, centre.y))
        guard let pass = currentRenderPassDescriptor, let drawable = currentDrawable, let buffer = queue.makeCommandBuffer(),
              let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
        var values = Values(size: [Float(bounds.width), Float(bounds.height)], centre: [Float(centre.x), Float(centre.y)], page: page, ink: ink,
                            gold: Float(pose.gold), ring: Float(pose.ring), radius: Float(pose.radius), scale: Float(pose.scale), logo: Float(pose.logo),
                            bend: Float(pose.bend), light: Float(pose.light), hasApp: app == nil ? 0 : 1)
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentBytes(&values, length: MemoryLayout<Values>.stride, index: 0)
        encoder.setFragmentTexture(grey, index: 0)
        encoder.setFragmentTexture(golden, index: 1)
        encoder.setFragmentTexture(app ?? grey, index: 2)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        buffer.present(drawable)
        buffer.commit()
    }

    private func leave() {
        isPaused = true
        delegate = nil
        app = nil
        removeFromSuperview()
        shown?()
        done?()
        (shown, done) = (nil, nil)
    }

    private func picture() -> (any MTLTexture)? {
        guard let under, let device else { return nil }
        let format = UIGraphicsImageRendererFormat(for: traitCollection)
        format.preferredRange = .standard
        format.opaque = true
        let image = UIGraphicsImageRenderer(bounds: under.bounds, format: format).image { _ in
            under.drawHierarchy(in: under.bounds, afterScreenUpdates: false)
        }
        return image.cgImage.flatMap { Self.texture(device, $0) }
    }

    private static func logo(_ device: any MTLDevice, scale: CGFloat, draw: (CGContext) -> Void) -> (any MTLTexture)? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale * 1.3
        format.preferredRange = .standard
        let size = CGSize(width: StartMark.size, height: StartMark.size)
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
            context.cgContext.scaleBy(x: size.width / 100, y: size.height / 100)
            draw(context.cgContext)
        }
        return image.cgImage.flatMap { texture(device, $0) }
    }
    private static func texture(_ device: any MTLDevice, _ image: CGImage) -> (any MTLTexture)? {
        try? MTKTextureLoader(device: device).newTexture(cgImage: image, options: [.SRGB: false, .textureUsage: MTLTextureUsage.shaderRead.rawValue])
    }

    /// Built on the phone: a package's .metal file would need the separate Metal toolchain on every machine that builds the app.
    static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct Values {
        float2 size, centre;
        float4 page, ink;
        float gold, ring, radius, scale, logo, bend, light, hasApp;
    };
    struct Corner { float4 at [[position]]; float2 uv; };
    vertex Corner startCorner(uint i [[vertex_id]]) {
        float2 uv = float2((i << 1) & 2, i & 2);
        return { float4(uv * float2(2, -2) + float2(-1, 1), 0, 1), uv };
    }
    static float4 logoAt(texture2d<float> t, float2 uv) {
        constexpr sampler s(filter::linear, address::clamp_to_zero);
        return t.sample(s, uv);
    }
    fragment float4 startWarp(Corner in [[stage_in]], constant Values &v [[buffer(0)]],
                              texture2d<float> grey [[texture(0)]], texture2d<float> golden [[texture(1)]], texture2d<float> app [[texture(2)]]) {
        constexpr sampler s(filter::linear, address::clamp_to_edge);
        float2 p = in.uv * v.size, from = p - v.centre;
        float far = max(length(from), 0.001);
        float along = far / max(v.radius, 1.0) - 1.0;
        float push = v.bend * exp(-pow(along / 0.22, 2.0)) * (1.0 - smoothstep(0.36, 0.47, along));
        p -= from / far * push;
        far -= push;
        float open = v.ring > 0.0 ? saturate((v.radius - far) / 70.0) : 0.0;
        float3 cover = v.page.rgb;
        float2 uv = (p - v.centre) / (\(Int(StartMark.size)).0 * v.scale) + 0.5;
        cover = mix(cover, v.ink.rgb, logoAt(grey, uv).a * v.ink.a * (1.0 - v.gold));
        float4 g = logoAt(golden, uv) * v.gold * v.logo;
        cover = g.rgb + cover * (1.0 - g.a);
        float light = v.light * (far < v.radius - 34.0 ? saturate((far - v.radius + 95.0) / 61.0) : saturate((v.radius + 16.0 - far) / 50.0));
        float3 tint = float3(\(StartMark.gold.red), \(StartMark.gold.green), \(StartMark.gold.blue));
        if (push > 0.02 && v.hasApp > 0.5) {
            return float4(mix(mix(cover, app.sample(s, p / v.size).rgb, open), tint, light), 1.0);
        }
        float held = 1.0 - open;
        return float4(mix(cover * held, tint, light), mix(held, 1.0, light));
    }
    """
}
