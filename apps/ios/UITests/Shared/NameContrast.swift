import UIKit
import XCTest

/// How well a name reads where it stands: the letters' own colour as drawn against EVERY spot of ground within a few points of them; the worst one counts.
/// Which pixel is a letter and which is ground is known, not guessed: the name is drawn once more in the same font and laid over the picture. Where the
/// letters aren't found there is no reading, and nothing passes for that.
struct NameContrast {
    static let needed = 4.5
    /// Ground is read this far around the letters. Nearer to them than `rim` a pixel is a mixture of both.
    static let reach: CGFloat = 4, rim = 2

    let worst: Double
    let at: CGPoint
    let ink: [Int], ground: [Int]
    let spots: Int
    let area: CGRect

    var words: String {
        "worst \(String(format: "%.1f", worst)) to 1 at \(Int(at.x)), \(Int(at.y)); letters \(ink), ground there \(ground), \(spots) spots read"
    }

    /// The words of a button in the system's bar, which has its own weight, and at the largest text a size of its own between two: the font that
    /// fits best. (One that doesn't may lie on bare ground, and reads as nothing.)
    static func readInBar(_ name: String, in frame: CGRect, size: String?, of image: UIImage) -> NameContrast? {
        var best: NameContrast?
        for points in size == nil ? [17] : Array(17...24) {
            for weight in [UIFont.Weight.medium, .semibold, .regular] {
                let font = UIFont.systemFont(ofSize: CGFloat(points), weight: weight), wide = NSAttributedString(string: name, attributes: [.font: font]).size()
                guard wide.width <= frame.width + 1, wide.height <= frame.height + 1 else { continue }
                guard let found = read(name, in: frame, somewhere: true, size: size, font: font, of: image) else { continue }
                if found.worst >= needed { return found }
                if found.worst > best?.worst ?? 0 { best = found }
            }
        }
        return best
    }

    /// `frame`: the text's own, or (`somewhere`) a place it stands in. `size`: the letters' size, nil for the usual one.
    static func read(_ name: String, in frame: CGRect, somewhere: Bool = false, size: String?, font: UIFont? = nil, of image: UIImage) -> NameContrast? {
        guard let shot = Shot(image) else { return nil }
        let scale = image.scale, trait = UITraitCollection(preferredContentSizeCategory: size.map { UIContentSizeCategory(rawValue: $0) } ?? .large)
        let text = NSAttributedString(string: name, attributes: [.font: font ?? UIFont.preferredFont(forTextStyle: .body, compatibleWith: trait)])
        let wide = text.size()
        // Another font or another size than the one it is drawn in: nothing would fit.
        if !somewhere, abs(wide.width - frame.width) > 1.5 || abs(wide.height - frame.height) > 1.5 { return nil }
        let margin = Int((reach * scale).rounded(.up)) + 1
        let w = Int((wide.width * scale).rounded(.up)) + 2 * margin, h = Int((wide.height * scale).rounded(.up)) + 2 * margin
        let format = UIGraphicsImageRendererFormat(); format.scale = 1; format.opaque = true
        let drawn = UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format).image { c in
            UIColor.black.setFill(); c.fill(CGRect(x: 0, y: 0, width: w, height: h))
            c.cgContext.translateBy(x: CGFloat(margin), y: CGFloat(margin)); c.cgContext.scaleBy(x: scale, y: scale)
            let white = NSMutableAttributedString(attributedString: text)
            white.addAttribute(.foregroundColor, value: UIColor.white, range: NSRange(location: 0, length: white.length))
            white.draw(at: .zero)
        }
        guard let mask = Shot(drawn) else { return nil }
        var letter = [Bool](repeating: false, count: w * h), core: [(Int, Int)] = []
        for y in 0..<h { for x in 0..<w {
            let v = mask.data[(y * w + x) * 4]
            letter[y * w + x] = v > 4
            if v > 243 { core.append((x, y)) }
        } }
        guard core.count > 40 else { return nil }
        let near = grown(letter, w, h, by: rim), far = grown(letter, w, h, by: margin - 1), edge = grown(near, w, h, by: 2)
        var around: [(Int, Int)] = [], ring: [(Int, Int)] = []
        for y in 0..<h { for x in 0..<w where !near[y * w + x] {
            if far[y * w + x] { around.append((x, y)) }
            if edge[y * w + x] { ring.append((x, y)) }
        } }

        // Where it lies, to the pixel: the letters of one colour, and set off from what is right beside them.
        let some = stride(from: 0, to: core.count, by: max(1, core.count / 160)).map { core[$0] }, beside = stride(from: 0, to: ring.count, by: max(1, ring.count / 160)).map { ring[$0] }
        func fit(_ ox: Int, _ oy: Int) -> Double {
            guard ox >= 0, oy >= 0, ox + w <= shot.w, oy + h <= shot.h else { return -.infinity }
            let inks = some.map { shot.luma(ox + $0.0, oy + $0.1) }.sorted(), mid = inks[inks.count / 2]
            let off = inks.reduce(0) { $0 + abs($1 - mid) } / Double(inks.count)
            let ground = beside.reduce(0) { $0 + shot.luma(ox + $1.0, oy + $1.1) } / Double(beside.count)
            return abs(mid - ground) - 2 * off
        }
        var best = (x: Int((frame.minX * scale).rounded()) - margin, y: Int((frame.minY * scale).rounded()) - margin)
        if somewhere {
            var top = -Double.infinity; let start = best
            for y in stride(from: start.y, through: Int((frame.maxY - wide.height) * scale) - margin, by: 2) {
                for x in stride(from: start.x, through: max(start.x, Int((frame.maxX - wide.width) * scale) - margin), by: 2) {
                    let f = fit(x, y); if f > top { top = f; best = (x, y) }
                }
            }
        }
        var top = -Double.infinity; let from = best
        for y in from.y - 3...from.y + 3 { for x in from.x - 3...from.x + 3 { let f = fit(x, y); if f > top { top = f; best = (x, y) } } }

        guard top.isFinite else { return nil }
        let inks = core.map { shot.colour(best.x + $0.0, best.y + $0.1) }
        let ink = (0..<3).map { c in inks.map { $0[c] }.sorted()[inks.count / 2] }
        // The letters are of one colour; where they aren't, something else was found.
        let same = inks.filter { i in (0..<3).allSatisfy { abs(i[$0] - ink[$0]) <= 16 } }.count
        guard Double(same) >= 0.9 * Double(inks.count) else { return nil }
        let l = light(ink)
        var worst = Double.infinity, spot = (0, 0)
        for p in around {
            let g = light(shot.colour(best.x + p.0, best.y + p.1)), r = (max(l, g) + 0.05) / (min(l, g) + 0.05)
            if r < worst { worst = r; spot = p }
        }
        guard worst.isFinite else { return nil }
        return NameContrast(worst: worst, at: CGPoint(x: CGFloat(best.x + spot.0) / scale, y: CGFloat(best.y + spot.1) / scale), ink: ink,
                            ground: shot.colour(best.x + spot.0, best.y + spot.1), spots: around.count,
                            area: CGRect(x: best.x, y: best.y, width: w, height: h))
    }

    /// What was read, kept with the run and in its log, whether it passes or not (a green run keeps its log alone).
    @MainActor static func keep(_ reading: NameContrast?, _ tag: String, of image: UIImage, in test: XCTestCase) {
        guard let cut = reading.flatMap({ image.cgImage?.cropping(to: $0.area) }) else { return }
        let size = CGSize(width: cut.width * 4, height: cut.height * 4), format = UIGraphicsImageRendererFormat(); format.scale = 1
        let large = UIGraphicsImageRenderer(size: size, format: format).image { c in
            c.cgContext.interpolationQuality = .none
            UIImage(cgImage: cut).draw(in: CGRect(origin: .zero, size: size))
        }
        if let small = UIImage(cgImage: cut).jpegData(compressionQuality: 0.9) {
            AuditRunner.printPicture("name-" + tag.replacingOccurrences(of: ",", with: "").replacingOccurrences(of: " ", with: "-"), small)
        }
        let kept = XCTAttachment(image: large)
        kept.name = "name measured \(tag)"; kept.lifetime = .keepAlways
        test.add(kept)
    }

    private static func light(_ c: [Int]) -> Double {
        let f = c.map { v -> Double in let s = Double(v) / 255; return s <= 0.03928 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4) }
        return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]
    }
    /// Every pixel within so many of one that is set.
    private static func grown(_ set: [Bool], _ w: Int, _ h: Int, by n: Int) -> [Bool] {
        var across = [Bool](repeating: false, count: w * h), all = across
        for y in 0..<h { for x in 0..<w where set[y * w + x] { for i in max(0, x - n)...min(w - 1, x + n) { across[y * w + i] = true } } }
        for y in 0..<h { for x in 0..<w where across[y * w + x] { for i in max(0, y - n)...min(h - 1, y + n) { all[i * w + x] = true } } }
        return all
    }

    private struct Shot {
        let w: Int, h: Int, data: [UInt8]
        init?(_ image: UIImage) {
            guard let cg = image.cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
            let w = cg.width, h = cg.height
            var all = [UInt8](repeating: 0, count: w * h * 4)
            let drawn = all.withUnsafeMutableBytes { raw -> Bool in
                guard let c = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
                c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
                return true
            }
            guard drawn else { return nil }
            self.w = w; self.h = h; data = all
        }
        func colour(_ x: Int, _ y: Int) -> [Int] { let i = (y * w + x) * 4; return [Int(data[i]), Int(data[i + 1]), Int(data[i + 2])] }
        func luma(_ x: Int, _ y: Int) -> Double { let i = (y * w + x) * 4; return (0.2126 * Double(data[i]) + 0.7152 * Double(data[i + 1]) + 0.0722 * Double(data[i + 2])) / 255 }
    }
}
