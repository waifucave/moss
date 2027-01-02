import AppKit
import AVFoundation
import ScreenCore
import WebKit

/// Small apps of the run's own, each this very program in a bundle with an identifier and a name (a runner only): a window that is left out of pictures
/// (LeftOutRun), and apps that each play one tone (SoundRun).
enum Fixture {
    static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("screen-fixtures-\(ProcessInfo.processInfo.processIdentifier)")

    /// `name`.app in `into`; with `background` it has no place in the Dock, as a helper.
    static func bundle(_ name: String, id: String, background: Bool = false, in into: URL = folder) throws -> URL {
        let app = into.appendingPathComponent("\(name).app"), programs = app.appendingPathComponent("Contents/MacOS")
        try FileManager.default.createDirectory(at: programs, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: Bundle.main.executableURL!, to: programs.appendingPathComponent(name))
        let info: [String: Any] = ["CFBundleIdentifier": id, "CFBundleName": name, "CFBundleDisplayName": name, "CFBundleExecutable": name, "CFBundlePackageType": "APPL", "CFBundleVersion": "1", "LSUIElement": background]
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
        return app
    }

    static func program(_ app: URL) -> URL { app.appendingPathComponent("Contents/MacOS/\(app.deletingPathExtension().lastPathComponent)") }

    /// Ends with the run.
    static func endsWith(_ pid: pid_t) {
        Thread.detachNewThread { while kill(pid, 0) == 0 { usleep(300_000) }; exit(0) }
    }

    // MARK: the window

    /// `window`: told on its input what to do with a magenta window over the card; with `says`, it gives MOSS's word as MOSS's apps do.
    static func window(says: Bool) {
        let place = NSRect(x: (NSScreen.main ?? NSScreen.screens[0]).frame.minX + 440, y: (NSScreen.main ?? NSScreen.screens[0]).frame.maxY - 140, width: 80, height: 80)
        func say() { if says { DistributedNotificationCenter.default().postNotificationName(LeftOut.word, object: nil, userInfo: nil, deliverImmediately: true) } }
        var win: NSWindow?
        func make() {
            let w = NSWindow(contentRect: place, styleMask: .borderless, backing: .buffered, defer: false)
            w.isReleasedWhenClosed = false
            w.level = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue + 1)
            w.backgroundColor = NSColor(srgbRed: 1, green: 0, blue: 1, alpha: 1)
            w.sharingType = .none
            win = w
            say()
        }
        Thread.detachNewThread {
            while let line = readLine() {
                DispatchQueue.main.sync {
                    switch line {
                    case "make": make()
                    case "show": win?.orderFrontRegardless(); say()
                    case "hide": win?.orderOut(nil); say()
                    case "close": win?.close(); win = nil; say()
                    case "in": win?.sharingType = .readOnly; say()
                    case "out": win?.sharingType = .none; say()
                    case "move": if let w = win { w.setFrameOrigin(NSPoint(x: w.frame.minX == place.minX ? place.minX + 8 : place.minX, y: place.minY)) }
                    default: break
                    }
                    CATransaction.flush()
                }
                print(line); fflush(stdout)
            }
            exit(0)
        }
    }

    // MARK: the tones

    private static var engine: AVAudioEngine?
    private static var web: WKWebView?
    private static var shown: NSWindow?

    /// `tone <hz> <pid of the run> [helper <hz>] [window]`
    static func tone(_ args: [String]) {
        guard let hz = args.first.flatMap(Double.init), let pid = args.dropFirst().first.flatMap({ pid_t($0) }) else { exit(2) }
        endsWith(pid)
        if let i = args.firstIndex(of: "helper"), args.count > i + 1 {
            let p = Process()
            p.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Frameworks/Tone Helper.app/Contents/MacOS/Tone Helper")
            p.arguments = ["tone", args[i + 1], "\(ProcessInfo.processInfo.processIdentifier)"]
            try? p.run()
        }
        if args.contains("window") {
            let w = NSWindow(contentRect: NSRect(x: 300, y: 200, width: 200, height: 120), styleMask: [.titled], backing: .buffered, defer: false)
            w.orderFrontRegardless()
            shown = w
        }
        let e = AVAudioEngine(), format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!
        var at = 0.0
        e.attach({
            let n = AVAudioSourceNode(format: format) { _, _, frames, list in
                let buffers = UnsafeMutableAudioBufferListPointer(list)
                for i in 0..<Int(frames) {
                    let v = Float(sin(at * 2 * .pi) * 0.1)
                    at = (at + hz / 48_000).truncatingRemainder(dividingBy: 1)
                    for b in buffers { b.mData!.assumingMemoryBound(to: Float.self)[i] = v }
                }
                return noErr
            }
            source = n
            return n
        }())
        e.connect(source!, to: e.mainMixerNode, format: format)
        do { try e.start() } catch { print("tone: \(error)") }
        engine = e
    }
    private static var source: AVAudioSourceNode?

    /// `web-tone <hz> <pid>`: a page of WebKit's that plays, as Safari's do; the sound is WebKit's own program's.
    static func webTone(_ args: [String]) {
        guard let hz = args.first.flatMap(Double.init), let pid = args.dropFirst().first.flatMap({ pid_t($0) }) else { exit(2) }
        endsWith(pid)
        let c = WKWebViewConfiguration()
        c.mediaTypesRequiringUserActionForPlayback = []
        let w = NSWindow(contentRect: NSRect(x: 520, y: 200, width: 200, height: 120), styleMask: [.titled], backing: .buffered, defer: false)
        let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 200, height: 120), configuration: c)
        w.contentView = v
        w.orderFrontRegardless()
        v.loadHTMLString(page(hz), baseURL: nil)
        web = v; shown = w
    }

    /// A page with one second of the tone, over and over.
    static func page(_ hz: Double) -> String {
        var wav = Data("RIFF".utf8)
        func u32(_ n: Int) { withUnsafeBytes(of: UInt32(n).littleEndian) { wav.append(contentsOf: $0) } }
        func u16(_ n: Int) { withUnsafeBytes(of: UInt16(n).littleEndian) { wav.append(contentsOf: $0) } }
        let n = 48_000
        u32(36 + n * 2); wav.append(Data("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(n); u32(n * 2); u16(2); u16(16); wav.append(Data("data".utf8)); u32(n * 2)
        for i in 0..<n { withUnsafeBytes(of: Int16(sin(Double(i) / Double(n) * hz * 2 * .pi) * 3276).littleEndian) { wav.append(contentsOf: $0) } }
        return "<!doctype html><title>tone</title><audio autoplay loop src=\"data:audio/wav;base64,\(wav.base64EncodedString())\"></audio>"
    }
}
