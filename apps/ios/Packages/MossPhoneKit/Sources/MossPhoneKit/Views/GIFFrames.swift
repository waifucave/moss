import ImageIO
import SwiftUI

enum GIFInput: Sendable {
    case bytes(Data), file(URL)

    static func matches(_ name: String) -> Bool { name.lowercased().hasSuffix(".gif") }
    static func matches(_ bytes: Data) -> Bool {
        bytes.starts(with: "GIF89a".utf8) || bytes.starts(with: "GIF87a".utf8)
    }
}

/// Keep the encoded source and one displayed frame. ImageIO composes partial frames
/// and handles disposal. Reads and scaling run off the main actor, only on demand.
actor GIFReader {
    private let input: GIFInput
    private let pixels: Int
    private var source: CGImageSource?
    private var index = 0
    private var loops: Int?
    private var done = false
    init(_ input: GIFInput, pixels: Int) { self.input = input; self.pixels = pixels }

    func next() -> (image: UIImage, seconds: Double)? {
        guard !done, !Task.isCancelled else { return nil }
        if source == nil {
            let options = [kCGImageSourceShouldCache: false] as CFDictionary
            switch input {
            case .file(let url): source = CGImageSourceCreateWithURL(url as CFURL, options)
            case .bytes(let data): source = CGImageSourceCreateWithData(data as CFData, options)
            }
            guard let source, let kind = CGImageSourceGetType(source), kind as String == "com.compuserve.gif",
                  CGImageSourceGetCount(source) > 0 else { done = true; return nil }
            let properties = CGImageSourceCopyProperties(source, nil) as? [CFString: Any]
            let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
            let repeatCount = gif?[kCGImagePropertyGIFLoopCount] as? Int
            loops = CGImageSourceGetCount(source) == 1 ? 1 : (repeatCount == 0 ? nil : (repeatCount ?? 0) + 1)
        }
        guard let source else { return nil }
        return autoreleasepool {
            let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
            let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
            let delay = (gif?[kCGImagePropertyGIFUnclampedDelayTime] ?? gif?[kCGImagePropertyGIFDelayTime]) as? Double ?? 0.1
            guard let frame = CGImageSourceCreateThumbnailAtIndex(source, index, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: pixels,
                kCGImageSourceShouldCache: false,
                kCGImageSourceShouldCacheImmediately: true
            ] as CFDictionary) else { return nil }
            CGImageSourceRemoveCacheAtIndex(source, index)
            index += 1
            if index == CGImageSourceGetCount(source) {
                index = 0
                if let left = loops { loops = left - 1; done = left <= 1 }
            }
            return (UIImage(cgImage: frame), delay < 0.011 ? 0.1 : delay)
        }
    }
}

extension EnvironmentValues {
    /// The conversation a row stands in, for what it fetches or asks for when it is pressed. Never a closure: one is made anew each time the screen is gone
    /// through, and all that the rows are made of is looked through again for it.
    @Entry var shownConversation: ConversationModel? = nil
    @Entry var gifMessage: ChatMessage? = nil
}

/// The static preview remains the layout reference and the fallback for reduced motion.
struct GIFFrames<Content: View>: View {
    let id: String
    var pixels = 1024
    var enabled = true
    var full = false
    var needsPoster = false
    let load: @MainActor () async -> GIFInput?
    @ViewBuilder let content: (UIImage?) -> Content
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var scene
    @Environment(\.fileZoom) private var zoom
    @Environment(\.pageBounds) private var bounds
    @State private var visible = true
    @State private var inWindow = false
    @State private var frame: UIImage?

    var body: some View {
        let area = bounds
        let shown = enabled && scene == .active && (full || (visible && inWindow && zoom?.shown == nil))
        let moving = shown && !reduced && !Motion.stillForTests
        let reading = moving || (shown && needsPoster)
        content(reading ? frame : nil)
            .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
            .onGeometryChange(for: Bool.self) { g in
                area.isEmpty || area.intersects(g.frame(in: .global))
            } action: { inWindow = $0 }
            .task(id: reading ? id + (moving ? "/play" : "/poster") : nil) {
                frame = nil
                guard reading, let source = await load(), !Task.isCancelled else { return }
                let reader = GIFReader(source, pixels: pixels)
                while let next = await reader.next(), !Task.isCancelled {
                    frame = next.image
                    if !moving { return }
                    do { try await Task.sleep(for: .seconds(next.seconds)) } catch { return }
                }
            }
            .onDisappear { frame = nil }
    }
}

struct ReplyGIF<Content: View>: View {
    let file: ChatReplyFile
    let message: ChatMessage?
    var needsPoster = false
    @ViewBuilder let content: (UIImage?) -> Content
    @Environment(\.shownConversation) private var conversation
    @Environment(\.keptFiles) private var kept

    var body: some View {
        #if DEBUG
        let _ = CalmWatch.drew("gif")
        #endif
        if GIFInput.matches(file.name) || file.preview?.hasPrefix("R0lGOD") == true {
            GIFFrames(id: "\(file.of ?? message?.id ?? "")/\(file.n)/\(file.name)", enabled: kept?.shut(file) != true, needsPoster: needsPoster, load: {
                if let raw = file.preview, raw.hasPrefix("R0lGOD"), let data = Data(base64Encoded: raw) { return .bytes(data) }
                guard let message, let conversation else { return nil }
                if let id = file.file, let url = FetchedFiles.at(id) { return .file(url) }
                if let kept, !Fetches.byItself(kept.size(file), metered: await kept.metered()) { return nil }
                return await conversation.fetchReplyFile(file, in: message).map(GIFInput.file)
            }, content: content)
        } else { content(nil) }
    }
}
