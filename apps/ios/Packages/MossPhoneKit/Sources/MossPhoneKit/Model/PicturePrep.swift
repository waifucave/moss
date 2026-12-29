import UIKit

/// A picture readied for `session.stageImage` as the desktop readies one (protocol `methods.ts`): its bytes go
/// UNCHANGED when they fit what one staging request carries and are of a kind it takes; any other picture is written again
/// as JPEG, its long edge no more than `maxLongEdge`. One the phone can't read as a picture, or that is still too big, is refused.
public enum PicturePrep {
    /// `STAGE_IMAGE_MAX_BYTES`: the most a staged picture may weigh (what one request line carries).
    public static let maxBytes = 6_094_848
    /// `IMAGE_ATTACH_MAX_LONG_EDGE`: the long edge a picture that doesn't fit is scaled to.
    public static let maxLongEdge: CGFloat = 1568

    public enum Refusal: Error, Equatable { case notAPicture, tooLarge }

    /// What goes as it is, by its first bytes: PNG, JPEG, GIF, WebP and HEIC. Anything else the phone can draw (TIFF, BMP, AVIF) is
    /// written again as a JPEG: the environment would be told another kind than it is, and refuse it.
    static func taken(_ data: Data) -> Bool {
        let b = [UInt8](data.prefix(12))
        func has(_ s: String, at: Int = 0) -> Bool { b.count >= at + s.utf8.count && b[at..<at + s.utf8.count].elementsEqual(s.utf8) }
        if b.starts(with: [0x89, 0x50, 0x4E, 0x47]) || b.starts(with: [0xFF, 0xD8, 0xFF]) || has("GIF8") || (has("RIFF") && has("WEBP", at: 8)) { return true }
        return has("ftyp", at: 4) && ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].contains { has($0, at: 8) }
    }

    /// The bytes to stage, and a small thumbnail for the chip.
    public static func prepare(_ data: Data, maxBytes: Int = maxBytes) throws -> (data: Data, thumbnail: Data) {
        guard let image = UIImage(data: data) else { throw Refusal.notAPicture }
        let thumb = image.preparingThumbnail(of: CGSize(width: 168, height: 168))?.pngData() ?? Data()
        if data.count <= maxBytes, taken(data) { return (data, thumb) }
        let size = image.size, long = max(size.width, size.height)
        let scale = long > maxLongEdge ? maxLongEdge / long : 1
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat.default(); format.scale = 1
        let smaller = UIGraphicsImageRenderer(size: target, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: target)) }
        guard let out = smaller.jpegData(compressionQuality: 0.85), out.count <= maxBytes else { throw Refusal.tooLarge }
        return (out, thumb)
    }
}
