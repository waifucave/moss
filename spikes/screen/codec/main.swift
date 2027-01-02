import AppKit
import CoreVideo
import VideoToolbox

// What another profile or codec would give a watched screen: the same made-up pictures through each, at the same bitrates, in the session the helper uses.
// Nothing of the screen is captured. It prints `[codec] …` lines and `[pic] …` (a few cut-outs, base64). Runs on a CI runner:
//   swiftc -O spikes/screen/codec/*.swift -o codec && ./codec probe && ./codec measure h264-base,h264-high,hevc [scene,…]

setvbuf(stdout, nil, _IOLBF, 0)
func say(_ s: String) { print("[codec] \(s)") }
func f(_ v: Double, _ n: Int = 2) -> String { String(format: "%.\(n)f", v) }
func mean(_ v: [Double]) -> Double { v.isEmpty ? 0 : v.reduce(0, +) / Double(v.count) }
func part(_ v: [Double], _ q: Double) -> Double { if v.isEmpty { return 0 }; let s = v.sorted(); return s[min(s.count - 1, Int(Double(s.count) * q))] }
func hex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined() }

/// The time all processors were busy until now, in ms: an encoder that is a program shows here, whichever process it runs in.
func busyMs() -> Double {
    var n: natural_t = 0, info: processor_info_array_t?, count: mach_msg_type_number_t = 0
    guard host_processor_info(mach_host_self(), PROCESSOR_CPU_LOAD_INFO, &n, &info, &count) == KERN_SUCCESS, let info else { return 0 }
    var t = 0.0
    for c in 0..<Int(n) { for s in [CPU_STATE_USER, CPU_STATE_SYSTEM, CPU_STATE_NICE] { t += Double(UInt32(bitPattern: info[c * Int(CPU_STATE_MAX) + Int(s)])) } }
    vm_deallocate(mach_task_self_, vm_address_t(bitPattern: info), vm_size_t(Int(count) * MemoryLayout<integer_t>.size))
    return t * 10
}

func probe() {
    var cf: CFArray?
    VTCopyVideoEncoderList(nil, &cf)
    for d in (cf as? [[String: Any]]) ?? [] {
        let c = (d["CodecType"] as? NSNumber)?.uint32Value ?? 0
        let four = String(bytes: [UInt8(c >> 24), UInt8((c >> 16) & 255), UInt8((c >> 8) & 255), UInt8(c & 255)], encoding: .ascii) ?? "?"
        if ["avc1", "hvc1", "av01"].contains(four) { say("listed \(four) \(d["EncoderID"] ?? "") | \(d["DisplayName"] ?? "") | hardware=\(d["IsHardwareAccelerated"] ?? false)") }
    }
    for (n, c) in [("h264", kCMVideoCodecType_H264), ("hevc", kCMVideoCodecType_HEVC), ("av1", kCMVideoCodecType_AV1)] { say("decoder \(n) in hardware=\(VTIsHardwareDecodeSupported(c))") }

    let camera = Camera(w: fullW, h: fullH), scene = CodeScroll()
    let pictures = (0..<8).map { camera.picture(scene, $0 * 2) }
    var tries: [Kind] = []
    for name in ["h264-base", "h264-cbase", "h264-main", "h264-high", "h264-chigh", "hevc"] { let k = kinds[name]!; tries.append(k); tries.append(Kind(name: k.name, codec: k.codec, profile: k.profile, lowLatency: false)) }
    for (id, c) in [("com.apple.videotoolbox.videoencoder.hevc.rtvc", kCMVideoCodecType_HEVC), ("com.apple.videotoolbox.videoencoder.ave.hevc", kCMVideoCodecType_HEVC), ("paravirtualized:com.apple.videotoolbox.videoencoder.ave.hevc", kCMVideoCodecType_HEVC), ("com.apple.videotoolbox.videoencoder.ave.avc", kCMVideoCodecType_H264)] {
        tries.append(Kind(name: "by-id", codec: c, profile: c == kCMVideoCodecType_HEVC ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_High_AutoLevel, encoderID: id))
    }
    for k in tries {
        let tag = "try \(k.name) low_latency=\(k.lowLatency)\(k.encoderID.map { " id=\($0)" } ?? "")"
        do {
            let e = try Encoder(k, width: fullW, height: fullH, kbps: 6000, fps: 60)
            let bad = e.status.filter { $0.value != 0 }.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
            say("\(tag): \(e.id) hardware=\(e.hardware) refused=[\(bad)]")
            let d = Decoder()
            var enc: [Double] = [], dec: [Double] = [], dropped = 0, held = 0, failed = 0, sets = "", bytes = 0
            let cpu = busyMs(), began = nowMs()
            for i in 0..<90 {
                switch e.encode(pictures[i % 8], atUs: Int64(i) * 16_667, key: i == 0) {
                case .picture(let p):
                    if p.key { sets = parameterSets(CMSampleBufferGetFormatDescription(p.sample)!).map(hex).joined(separator: " ") }
                    enc.append(p.ms); bytes += p.bytes
                    if let (_, ms) = d.decode(p.sample) { dec.append(ms) }
                case .dropped: dropped += 1
                case .held: held += 1
                case .failed: failed += 1
                }
                if held + failed > 3 { break }
            }
            say("\(tag): pictures=\(enc.count) dropped=\(dropped) held=\(held) failed=\(failed) kbps=\(f(Double(bytes) * 8 / 1.5 / 1000, 0)) encode_ms p50=\(f(part(enc, 0.5), 1)) p95=\(f(part(enc, 0.95), 1)) decode_ms p50=\(f(part(dec, 0.5), 1)) p95=\(f(part(dec, 0.95), 1)) decoder_hardware=\(d.hardware) decoder_held=\(d.held) decoder_errors=\(d.errors) processors_busy_ms_a_picture=\(f((busyMs() - cpu) / 90, 1)) of \(f((nowMs() - began) / 90, 1)) sets=\(sets)")
            e.finish(); d.finish()
        } catch { say("\(tag): can't be made: \((error as NSError).code)") }
    }
}

// MARK: measuring

final class Leg {
    let kind: Kind, enc: Encoder, dec = Decoder()
    var seen: CVPixelBuffer?
    var encMs: [Double] = [], decMs: [Double] = [], bytes: [Int] = [], dropped = 0, held = 0, failed = 0
    /// What the viewer sees beside what the screen shows then, and only for the pictures that came.
    var close: [Close] = [], came: [Close] = []
    init?(_ k: Kind, w: Int, h: Int, kbps: Int, fps: Int) {
        kind = k
        do { enc = try Encoder(k, width: w, height: h, kbps: kbps, fps: fps) } catch { say("\(k.name): can't be made: \((error as NSError).code)"); return nil }
    }
    /// The bytes that went out for a picture; the viewer then sees it, or goes on seeing the one before.
    @discardableResult func take(_ pb: CVPixelBuffer, us: Int64, key: Bool) -> Int {
        switch enc.encode(pb, atUs: us, key: key) {
        case .picture(let p):
            encMs.append(p.ms); bytes.append(p.bytes)
            if let (i, ms) = dec.decode(p.sample) { seen = i; decMs.append(ms) }
            return p.bytes
        case .dropped: dropped += 1
        case .held: held += 1
        case .failed: failed += 1
        }
        bytes.append(0)
        return 0
    }
}

func words(_ c: Close) -> String { "psnr=\(f(c.psnr)) ssim=\(f(c.ssim, 4)) text_psnr=\(f(c.textPsnr)) text_ssim=\(f(c.textSsim, 4)) text_color=\(f(c.textColor))" }
func average(_ c: [Close]) -> Close { var o = Close(); o.psnr = mean(c.map(\.psnr)); o.ssim = mean(c.map(\.ssim)); o.textPsnr = mean(c.map(\.textPsnr)); o.textSsim = mean(c.map(\.textSsim)); o.textColor = mean(c.map(\.textColor)); return o }

/// The same piece of the picture that went in and of what each viewer sees, one under the other.
func cutOuts(_ name: String, _ source: CVPixelBuffer, _ legs: [Leg], _ text: CGRect) {
    let r = CGRect(x: text.minX + 40, y: text.minY + 40, width: min(560, text.width - 40), height: min(150, text.height - 40)).integral
    let all = [("source", source)] + legs.compactMap { l in l.seen.map { (l.kind.name, $0) } }
    let b = Bitmap(Int(r.width), (Int(r.height) + 20) * all.count)
    for (k, one) in all.enumerated() {
        let y = CGFloat(k) * (r.height + 20)
        b.fill(CGRect(x: 0, y: y, width: r.width, height: 20), .black)
        b.text(NSAttributedString(string: one.0, attributes: [.font: NSFont.systemFont(ofSize: 14), .foregroundColor: NSColor.yellow]), x: 4, y: y + 1)
        if let i = image(one.1, r) { b.draw(i, in: CGRect(x: 0, y: y + 20, width: r.width, height: r.height)) }
    }
    if let i = b.ctx.makeImage() { printPicture(name, i) }
}

/// A screen that stands still: the last picture encoded again by the helper's own rule (Refiner.swift), each once the one before has arrived over a link
/// of `kbps`. Prints what the viewer has, and when it has it.
func still(_ tag: String, _ l: Leg, _ pb: CVPixelBuffer, text: CGRect, kbps: Int, us: inout Int64, first: Int) {
    let change = us
    var arrives = Double(first) * 8 / Double(kbps)          // ms after the change
    var left = Int(Double(CVPixelBufferGetWidth(pb) * CVPixelBufferGetHeight(pb)) * 0.25), small = 0
    var credit = Double(kbps) * 125 - Double(first), sent = first, t = 200.0, before = 0.0, said = 0.0
    var c = compare(pb, l.seen!, text: text)
    var when95 = c.textSsim >= 0.95 ? arrives : -1, when98 = c.textSsim >= 0.98 ? arrives : -1
    say("\(tag) \(l.kind.name) still at_ms=\(f(arrives, 0)) bytes=\(sent) \(words(c))")
    if kbps < 4000 { l.enc.setBitrate(4000) }
    while left > 0, small < 20, t < 8000 {
        t = max(t + 50, arrives + 30)
        credit = min(Double(kbps) * 250, credit + (t - before) * Double(kbps) / 8); before = t
        if credit <= 0 { continue }
        us = change + Int64(t * 1000)
        let n = l.take(pb, us: us, key: false)
        sent += n; credit -= Double(n); left -= n
        small = n < 400 ? small + 1 : 0
        arrives = t + Double(n) * 8 / Double(kbps)
        c = compare(pb, l.seen!, text: text)
        if when95 < 0, c.textSsim >= 0.95 { when95 = arrives }
        if when98 < 0, c.textSsim >= 0.98 { when98 = arrives }
        if arrives >= said + 500 { said = arrives; say("\(tag) \(l.kind.name) still at_ms=\(f(arrives, 0)) bytes=\(sent) \(words(c))") }
    }
    say("\(tag) \(l.kind.name) still_end at_ms=\(f(arrives, 0)) bytes=\(sent) ms_to_text_095=\(f(when95, 0)) ms_to_text_098=\(f(when98, 0)) \(words(c))")
    if kbps < 4000 { l.enc.setBitrate(kbps) }
}

func read(_ tag: String, _ legs: [Leg], _ pb: CVPixelBuffer, _ text: CGRect) {
    guard let truth = letters(image(pb, text)), !truth.isEmpty else { say("\(tag) letters: nothing was read"); return }
    for l in legs { if let s = l.seen, let got = letters(image(s, text)) { say("\(tag) \(l.kind.name) letters=\(f(alike(truth, got), 3)) of \(truth.utf8.count)") } }
}

func measure(_ names: [String], _ only: [String]) {
    let scenes: [(String, () -> Scene)] = [("code-scroll", { CodeScroll() }), ("web-scroll", { WebScroll() }), ("window-drag", { WindowDrag() }), ("game", { Game() }), ("page-change", { PageChange() })]
    // The direct link's picture is the display's own; the relay's is 1280 wide, 20 a second, at most 600 kbit/s (packages/core/src/screen/host.ts).
    let setups: [(w: Int, h: Int, kbps: Int, fps: Int)] = [(1280, 830, 600, 20), (1280, 830, 300, 20), (fullW, fullH, 600, 60), (fullW, fullH, 2000, 60), (fullW, fullH, 6000, 60), (fullW, fullH, 12000, 60)]
    for (name, make) in scenes where only.isEmpty || only.contains(name) {
        let scene = make()
        for s in setups {
            let tag = "\(name) \(s.w)x\(s.h)@\(s.fps) \(s.kbps)kbps"
            let camera = Camera(w: s.w, h: s.h), scale = CGFloat(s.w) / CGFloat(fullW)
            let text = CGRect(x: scene.text.minX * scale, y: scene.text.minY * scale, width: scene.text.width * scale, height: scene.text.height * scale).integral
            let legs = names.compactMap { kinds[$0] }.compactMap { Leg($0, w: s.w, h: s.h, kbps: s.kbps, fps: s.fps) }
            let pictured = s.kbps == 600 || s.kbps == 2000 || (s.kbps == 6000 && name != "window-drag")
            if name == "page-change" {
                var us = [Int64](repeating: 0, count: legs.count)
                for i in 0..<scene.frames {
                    let pb = camera.picture(scene, i)
                    var first = [Int]()
                    for (k, l) in legs.enumerated() { us[k] += 2_000_000; first.append(l.take(pb, us: us[k], key: i == 0)) }
                    read("\(tag) page=\(i) at_once", legs, pb, text)
                    if pictured, i == 2 { cutOuts("\(tag) page=\(i) at once".replacingOccurrences(of: " ", with: "_"), pb, legs, text) }
                    for (k, l) in legs.enumerated() { still("\(tag) page=\(i)", l, pb, text: text, kbps: s.kbps, us: &us[k], first: first[k]) }
                    read("\(tag) page=\(i) after", legs, pb, text)
                    if pictured, i == 2 { cutOuts("\(tag) page=\(i) after".replacingOccurrences(of: " ", with: "_"), pb, legs, text) }
                }
            } else {
                let every = 60 / s.fps, count = scene.frames / every, ask = count * 4 / 5
                var last: CVPixelBuffer?
                for i in 0..<count {
                    let pb = camera.picture(scene, i * every)
                    last = pb
                    for l in legs { l.take(pb, us: Int64(i) * 1_000_000 / Int64(s.fps), key: i == 0 || i == ask) }
                    if i >= 10, i < ask, i % 3 == 0 { for l in legs { let c = compare(pb, l.seen!, text: text); l.close.append(c); if l.bytes[i] > 0 { l.came.append(c) } } }
                    if name != "game", i == ask / 2 || i == ask - 1 { read("\(tag) picture=\(i)", legs, pb, text) }
                    if [ask - 1, ask, ask + 1, ask + 5, count - 1].contains(i) { for l in legs { say("\(tag) \(l.kind.name) around_key=\(i - ask) bytes=\(l.bytes[i]) \(words(compare(pb, l.seen!, text: text)))") } }
                    if pictured, i == ask - 1 { cutOuts("\(tag) moving".replacingOccurrences(of: " ", with: "_"), pb, legs, text) }
                }
                for l in legs {
                    let n = l.bytes[10..<ask], went = Double(n.reduce(0, +)) * 8 * Double(s.fps) / Double(n.count) / 1000
                    let d = n.map(Double.init)
                    say("\(tag) \(l.kind.name) moving kbps=\(f(went, 0)) pictures_a_second=\(f(Double(n.filter { $0 > 0 }.count) * Double(s.fps) / Double(n.count), 1)) \(words(average(l.close))) came_text_psnr=\(f(average(l.came).textPsnr)) came_text_ssim=\(f(average(l.came).textSsim, 4)) worst_tenth_text_ssim=\(f(part(l.close.map(\.textSsim), 0.1), 4)) bytes_p50=\(f(part(d, 0.5), 0)) bytes_p95=\(f(part(d, 0.95), 0)) bytes_max=\(f(d.max() ?? 0, 0)) dropped=\(l.dropped) held=\(l.held) failed=\(l.failed) first_key=\(l.bytes[0]) asked_key=\(l.bytes[ask]) encode_ms=\(f(part(l.encMs, 0.5), 1))/\(f(part(l.encMs, 0.95), 1)) decode_ms=\(f(part(l.decMs, 0.5), 1))/\(f(part(l.decMs, 0.95), 1)) decoder_held=\(l.dec.held) decoder_errors=\(l.dec.errors)")
                }
                if name == "code-scroll" || name == "web-scroll", let pb = last {
                    for l in legs { var us = Int64(count) * 1_000_000 / Int64(s.fps); still(tag, l, pb, text: text, kbps: s.kbps, us: &us, first: l.bytes.last ?? 0) }
                }
            }
            for l in legs { l.enc.finish(); l.dec.finish() }
        }
    }
}

let args = Array(CommandLine.arguments.dropFirst())
let listed: (Int) -> [String] = { i in args.count > i ? args[i].split(separator: ",").map(String.init) : [] }
switch args.first {
case "probe": probe()
case "measure": measure(listed(1), listed(2))
default: print("codec probe | codec measure <kind,…> [scene,…]"); exit(2)
}
say("done")
