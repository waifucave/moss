import ImageIO
import SwiftUI
import UniformTypeIdentifiers

enum AttachmentSymbol {
    static func forName(_ name: String) -> MossIcon {
        let ext = (name as NSString).pathExtension.lowercased()
        switch ext {
        case "xls", "xlsx", "numbers", "csv", "tsv": return .sheet
        case "ppt", "pptx", "key": return .slides
        case "md", "txt", "doc", "docx", "rtf": return .fileText
        default: break
        }
        guard let type = UTType(filenameExtension: ext) else { return .file }
        if type.conforms(to: .pdf) { return .pdf }
        if type.conforms(to: .archive) { return .zip }
        if type.conforms(to: .image) { return .image }
        if type.conforms(to: .movie) { return .film }
        if type.conforms(to: .audio) { return .waveform }
        if type.conforms(to: .sourceCode) || type.conforms(to: .json) { return .code }
        if type.conforms(to: .text) { return .fileText }
        return .file
    }
}

/// A tab's own image only. Never hand a watched address to a web service.
struct SiteMark: View {
    let icon: String?

    static func thumbnail(_ icon: String?) -> CGImage? {
        guard let icon, icon.utf8.count <= 16384, icon.hasPrefix("data:image/"),
              let split = icon.range(of: ";base64,"),
              let data = Data(base64Encoded: String(icon[split.upperBound...])),
              let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 64
        ] as CFDictionary)
    }

    var body: some View {
        Group {
            if let image = Self.thumbnail(icon) {
                Image(decorative: image, scale: 1).resizable().scaledToFit()
            } else {
                MossGlyph(.browser, size: 20).dynamicTypeSize(...DynamicTypeSize.large)
            }
        }
        .frame(width: 20, height: 20)
        .accessibilityHidden(true)
    }
}
