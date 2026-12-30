import UIKit

/// A picture readied for `session.stageImage` as the desktop readies one (protocol `methods.ts`): its bytes go
/// UNCHANGED when they fit what one staging request carries and every environment can show their kind to a model. An
/// iPhone's HEIC can be shown by a Mac alone, and a TIFF or BMP has no name here: those are written again as JPEG, at their
/// own size where that fits. Over the limit, the long edge is scaled to `maxLongEdge`. One the phone can't read as a
/// picture, or that is still too big, is refused.
public enum PicturePrep {
    /// `STAGE_IMAGE_MAX_BYTES`: the most a staged picture may weigh (what one request line carries).
    public static let maxBytes = 6_094_848
    /// `IMAGE_ATTACH_MAX_LONG_EDGE`: the long edge a picture that doesn't fit is scaled to.
    public static let maxLongEdge: CGFloat = 1568

    public enum Refusal: Error, Equatable { case notAPicture, tooLarge }

    /// PNG, JPEG, GIF or WebP, by the first bytes.
    static func goesAsItIs(_ data: Data) -> Bool {
        let b = [UInt8](data.prefix(12))
        func has(_ s: String, at: Int = 0) -> Bool { b.count >= at + s.utf8.count && b[at..<at + s.utf8.count].elementsEqual(s.utf8) }
        return b.starts(with: [0x89, 0x50, 0x4E, 0x47]) || b.starts(with: [0xFF, 0xD8, 0xFF]) || has("GIF8") || (has("RIFF") && has("WEBP", at: 8))
    }

    /// `prepare` away from the screen's thread: a very large HEIC is decoded, drawn and written again, twice where the first
    /// doesn't fit, which takes seconds and hundreds of megabytes.
    static func ready(_ data: Data, by work: @escaping @Sendable (Data) throws -> (data: Data, thumbnail: Data) = { try prepare($0) }) async throws -> (data: Data, thumbnail: Data) {
        try await Task.detached(priority: .userInitiated) { try work(data) }.value
    }

    /// The bytes to stage, and a small thumbnail for the chip.
    public static func prepare(_ data: Data, maxBytes: Int = maxBytes) throws -> (data: Data, thumbnail: Data) {
        guard let image = UIImage(data: data) else { throw Refusal.notAPicture }
        let thumb = image.preparingThumbnail(of: CGSize(width: 168, height: 168))?.pngData() ?? Data()
        let asItIs = goesAsItIs(data)
        if asItIs, data.count <= maxBytes { return (data, thumb) }
        let size = image.size, long = max(size.width, size.height)
        /// Drawn the right way up, its long edge no more than `side`.
        func jpeg(_ side: CGFloat) -> Data? {
            let scale = long > side ? side / long : 1
            let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
            let format = UIGraphicsImageRendererFormat.default(); format.scale = 1
            return UIGraphicsImageRenderer(size: target, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: target)) }.jpegData(compressionQuality: 0.85)
        }
        // One that only changes its kind keeps its size where the request carries it.
        if !asItIs, data.count <= maxBytes, long <= 8192, let out = jpeg(long), out.count <= maxBytes { return (out, thumb) }
        guard let out = jpeg(maxLongEdge), out.count <= maxBytes else { throw Refusal.tooLarge }
        return (out, thumb)
    }
}
