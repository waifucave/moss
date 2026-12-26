import Foundation
import UIKit
import UniformTypeIdentifiers

/// The phone's clipboard, for a watched screen. It is read only in answer to the person's own paste, from what the system hands over for it, and nothing here
/// ever asks what is on it otherwise.
enum ScreenClipboard {
    /// What a paste may bring.
    static let types = [UTType.utf8PlainText, .plainText, .url, .png, .image].map(\.identifier)
    /// The longest side of a picture that isn't PNG already: a photo made PNG at its own size is over what is carried.
    static let sideMax: CGFloat = 2048

    /// What the person copied there, on his clipboard here.
    @MainActor static func put(_ clip: ScreenClip) {
        switch clip {
        case .text(let text): UIPasteboard.general.string = text
        case .picture(let png): UIPasteboard.general.setData(png, forPasteboardType: UTType.png.identifier)
        }
    }

    /// What a paste brought. Text wins over a picture: a program that copies both means the text.
    static func clip(from given: [NSItemProvider]) async -> ScreenClip? {
        for p in given {
            if let text = await object(p, NSString.self) as String?, !text.isEmpty { return .text(text) }
            if let url = await object(p, NSURL.self), let words = url.absoluteString, !url.isFileURL { return .text(words) }
        }
        for p in given {
            if p.hasItemConformingToTypeIdentifier(UTType.png.identifier), let png = await data(p, .png) { return .picture(png) }
            if p.hasItemConformingToTypeIdentifier(UTType.image.identifier), let raw = await data(p, .image), let png = png(from: raw) { return .picture(png) }
        }
        return nil
    }

    /// A photo as PNG, upright, no side longer than `sideMax`.
    static func png(from data: Data) -> Data? {
        guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let k = min(1, sideMax / max(pixels.width, pixels.height))
        let size = CGSize(width: max(1, (pixels.width * k).rounded()), height: max(1, (pixels.height * k).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).pngData { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    }

    private static func object<T: NSItemProviderReading>(_ p: NSItemProvider, _ type: T.Type) async -> T? {
        guard p.canLoadObject(ofClass: type) else { return nil }
        return await withCheckedContinuation { done in
            _ = p.loadObject(ofClass: type) { value, _ in done.resume(returning: value as? T) }
        }
    }

    private static func data(_ p: NSItemProvider, _ type: UTType) async -> Data? {
        await withCheckedContinuation { done in
            _ = p.loadDataRepresentation(for: type) { value, _ in done.resume(returning: value) }
        }
    }
}
