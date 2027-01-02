import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import VideoToolbox
import Vision

// How close a decoded picture is to the one that went in: all of it, and the small text alone.

struct Close {
    var psnr = 0.0          // luma, the whole picture
    var ssim = 0.0          // luma, the whole picture
    var textPsnr = 0.0      // luma, where the text stands
    var textSsim = 0.0      // luma there, only blocks that have something in them (letters, not their background)
    var textColor = 0.0     // PSNR of the two colour planes there
}

private func squares(_ a: UnsafePointer<UInt8>, _ sa: Int, _ b: UnsafePointer<UInt8>, _ sb: Int, x0: Int, x1: Int, y0: Int, y1: Int) -> Double {
    let rows = y1 - y0
    var sums = [Int](repeating: 0, count: rows)
    sums.withUnsafeMutableBufferPointer { p in
        let out = UnsafeMutableBufferPointer(rebasing: p[...])
        DispatchQueue.concurrentPerform(iterations: rows) { r in
            let pa = a + (y0 + r) * sa, pb = b + (y0 + r) * sb
            var s: Int32 = 0
            for x in x0..<x1 { let d = Int32(pa[x]) - Int32(pb[x]); s &+= d &* d }
            out[r] = Int(s)
        }
    }
    return Double(sums.reduce(0, +)) / Double(rows * (x1 - x0))
}

private func ssim(_ a: UnsafePointer<UInt8>, _ sa: Int, _ b: UnsafePointer<UInt8>, _ sb: Int, x0: Int, x1: Int, y0: Int, y1: Int, step: Int, least: Double) -> Double {
    let rows = (y1 - y0 - 8) / step + 1
    var sums = [Double](repeating: 0, count: rows), counts = [Int](repeating: 0, count: rows)
    sums.withUnsafeMutableBufferPointer { s in
        counts.withUnsafeMutableBufferPointer { c in
            let s = UnsafeMutableBufferPointer(rebasing: s[...]), c = UnsafeMutableBufferPointer(rebasing: c[...])
            DispatchQueue.concurrentPerform(iterations: rows) { r in
                let y = y0 + r * step
                var total = 0.0, n = 0, x = x0
                while x + 8 <= x1 {
                    var ma: Int32 = 0, mb: Int32 = 0, aa: Int32 = 0, bb: Int32 = 0, ab: Int32 = 0
                    for j in 0..<8 {
                        let pa = a + (y + j) * sa + x, pb = b + (y + j) * sb + x
                        for i in 0..<8 { let u = Int32(pa[i]), v = Int32(pb[i]); ma &+= u; mb &+= v; aa &+= u &* u; bb &+= v &* v; ab &+= u &* v }
                    }
                    let fa = Double(ma) / 64, fb = Double(mb) / 64
                    let va = Double(aa) / 64 - fa * fa, vb = Double(bb) / 64 - fb * fb, cov = Double(ab) / 64 - fa * fb
                    if va >= least {
                        total += ((2 * fa * fb + 6.5025) * (2 * cov + 58.5225)) / ((fa * fa + fb * fb + 6.5025) * (va + vb + 58.5225)); n += 1
                    }
                    x += step
                }
                s[r] = total; c[r] = n
            }
        }
    }
    return sums.reduce(0, +) / Double(max(1, counts.reduce(0, +)))
}

private func db(_ mse: Double) -> Double { mse < 0.0065 ? 70 : 10 * log10(255 * 255 / mse) }

func compare(_ a: CVPixelBuffer, _ b: CVPixelBuffer, text r: CGRect) -> Close {
    CVPixelBufferLockBaseAddress(a, .readOnly); CVPixelBufferLockBaseAddress(b, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(a, .readOnly); CVPixelBufferUnlockBaseAddress(b, .readOnly) }
    func plane(_ p: CVPixelBuffer, _ i: Int) -> (UnsafePointer<UInt8>, Int) { (UnsafePointer(CVPixelBufferGetBaseAddressOfPlane(p, i)!.assumingMemoryBound(to: UInt8.self)), CVPixelBufferGetBytesPerRowOfPlane(p, i)) }
    let (ya, sa) = plane(a, 0), (yb, sb) = plane(b, 0), (ca, ta) = plane(a, 1), (cb, tb) = plane(b, 1)
    let w = CVPixelBufferGetWidth(a), h = CVPixelBufferGetHeight(a)
    let x0 = Int(r.minX) & ~1, x1 = Int(r.maxX) & ~1, y0 = Int(r.minY) & ~1, y1 = Int(r.maxY) & ~1
    var c = Close()
    c.psnr = db(squares(ya, sa, yb, sb, x0: 0, x1: w, y0: 0, y1: h))
    c.ssim = ssim(ya, sa, yb, sb, x0: 0, x1: w, y0: 0, y1: h, step: 8, least: 0)
    c.textPsnr = db(squares(ya, sa, yb, sb, x0: x0, x1: x1, y0: y0, y1: y1))
    c.textSsim = ssim(ya, sa, yb, sb, x0: x0, x1: x1, y0: y0, y1: y1, step: 4, least: 60)
    c.textColor = db(squares(ca, ta, cb, tb, x0: x0, x1: x1, y0: y0 / 2, y1: y1 / 2))
    return c
}

func image(_ pb: CVPixelBuffer, _ r: CGRect) -> CGImage? {
    var i: CGImage?
    VTCreateCGImageFromCVPixelBuffer(pb, options: nil, imageOut: &i)
    return i?.cropping(to: r)
}

/// What a reader of letters makes of a piece of a picture; nil where the system can't say.
func letters(_ i: CGImage?) -> String? {
    guard let i else { return nil }
    let q = VNRecognizeTextRequest()
    q.recognitionLevel = .accurate
    q.usesLanguageCorrection = false
    q.recognitionLanguages = ["en-US"]
    do { try VNImageRequestHandler(cgImage: i).perform([q]) } catch { return nil }
    return (q.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

/// How much of `a` is in `b`, 0 to 1 (by the number of letters that have to be changed).
func alike(_ a: String, _ b: String) -> Double {
    let x = Array(a.utf8), y = Array(b.utf8)
    if x.isEmpty { return 1 }
    var row = Array(0...y.count)
    for i in 1...x.count {
        var before = row[0]; row[0] = i
        if y.isEmpty { continue }
        for j in 1...y.count { let keep = row[j]; row[j] = min(row[j] + 1, row[j - 1] + 1, before + (x[i - 1] == y[j - 1] ? 0 : 1)); before = keep }
    }
    return max(0, 1 - Double(row[y.count]) / Double(x.count))
}

func png(_ i: CGImage) -> Data {
    let d = NSMutableData()
    if let to = CGImageDestinationCreateWithData(d, UTType.png.identifier as CFString, 1, nil) { CGImageDestinationAddImage(to, i, nil); CGImageDestinationFinalize(to) }
    return d as Data
}

/// A picture, into the log: base64 in lines of 4000 letters.
func printPicture(_ name: String, _ i: CGImage) {
    let s = Array(png(i).base64EncodedString().utf8)
    var k = 0, at = 0
    while at < s.count { print("[pic] \(name) \(k) \(String(decoding: s[at..<min(at + 4000, s.count)], as: UTF8.self))"); k += 1; at += 4000 }
    print("[pic] \(name) end \(k)")
}
