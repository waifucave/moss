import AppKit
import CoreAudio
import Darwin

/// Whose sound a viewer hears: everything this Mac plays, the app in front (whichever it is), or one app by its bundle identifier.
public enum SoundSource: Hashable, Sendable {
    case all, front, app(String)
}

/// One sound the engine wants: its number, which every packet of it carries, its bitrate and whose it is.
public struct SoundWish: Equatable, Sendable {
    public let n: UInt8
    public let kbps: Int
    public let from: SoundSource

    public init(n: UInt8, kbps: Int, from: SoundSource) { self.n = n; self.kbps = max(16, min(192, kbps)); self.from = from }

    /// `{"list":[{"n":1,"kbps":96,"from":"all"|"front"|"app","app":"…"}]}`. One that isn't understood is left out: silent, never all of it.
    public static func list(_ m: [String: Any]) -> [SoundWish] {
        (m["list"] as? [[String: Any]] ?? []).compactMap { w in
            guard let n = JSONWire.number(w["n"]), n >= 0, n <= 255, n == n.rounded() else { return nil }
            let from: SoundSource
            switch w["from"] as? String {
            case "all": from = .all
            case "front": from = .front
            case "app": guard let id = w["app"] as? String, !id.isEmpty else { return nil }; from = .app(id)
            default: return nil
            }
            return SoundWish(n: UInt8(n), kbps: Int(JSONWire.number(w["kbps"]) ?? 96), from: from)
        }
    }
}

/// A program that runs, as macOS lists it, and as it is looked up here.
public struct RunningProgram: Equatable, Sendable {
    public var pid: pid_t
    public var id: String?
    public var name: String
    /// Its bundle's folder.
    public var path: String?
    /// It has a place in the Dock: an app a person knows, and no helper of one.
    public var regular: Bool

    public init(pid: pid_t, id: String?, name: String, path: String?, regular: Bool) { self.pid = pid; self.id = id; self.name = name; self.path = path; self.regular = regular }
}

/// What a helper program counts as: the app it works for. Chrome's sound comes from a helper inside its bundle, Safari's from WebKit's own program.
public struct AppsHere: Sendable {
    public let running: [RunningProgram]
    /// A process's program file, and the process that started it.
    private let file: @Sendable (pid_t) -> String?
    private let parent: @Sendable (pid_t) -> pid_t?

    public init(running: [RunningProgram], file: @escaping @Sendable (pid_t) -> String?, parent: @escaping @Sendable (pid_t) -> pid_t?) { self.running = running; self.file = file; self.parent = parent }

    public static func now() -> AppsHere {
        AppsHere(running: NSWorkspace.shared.runningApplications.map {
            RunningProgram(pid: $0.processIdentifier, id: $0.bundleIdentifier, name: $0.localizedName ?? "", path: $0.bundleURL?.path, regular: $0.activationPolicy == .regular)
        }, file: { pid in
            var buf = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
            return proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 ? String(cString: buf) : nil
        }, parent: { pid in
            var info = proc_bsdinfo()
            let size = Int32(MemoryLayout<proc_bsdinfo>.size)
            return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size ? pid_t(info.pbi_ppid) : nil
        })
    }

    /// The app process `pid` counts as: itself, the app whose bundle it lies in, the app its name says it works for, or the one of the process that started it.
    public func app(of pid: pid_t) -> RunningProgram? {
        var at = pid
        for _ in 0..<8 {
            if let a = direct(at) { return a }
            guard let up = parent(at), up > 1, up != at else { return nil }
            at = up
        }
        return nil
    }

    private func direct(_ pid: pid_t) -> RunningProgram? {
        let own = running.first { $0.pid == pid }
        if let own, own.regular, own.id != nil { return own }
        // From the innermost bundle outwards, an app with a place in the Dock; with none of these, the outermost one that runs (an app in the menu bar).
        let around = AppsHere.bundles(around: file(pid) ?? own?.path ?? "").compactMap { path in running.first { $0.path == path && $0.id != nil } }
        if let a = around.first(where: \.regular) { return a }
        // WebKit's programs are macOS's own and lie in no app: macOS calls each after the app it draws and plays for.
        if let own, own.id?.hasPrefix("com.apple.WebKit.") == true {
            return running.filter { $0.regular && $0.id != nil && !$0.name.isEmpty && own.name.contains($0.name) }.max { $0.name.count < $1.name.count }
        }
        return around.last
    }

    /// The `.app` folders a file lies in, the innermost first.
    static func bundles(around file: String) -> [String] {
        var out: [String] = [], at = file
        while at.count > 1, at.hasPrefix("/") {
            if at.hasSuffix(".app") { out.append(at) }
            at = (at as NSString).deletingLastPathComponent
        }
        return out
    }

    /// Everything macOS lists that counts as the app `id`: the app and its helpers. Empty: it isn't open.
    public func programs(of id: String) -> Set<pid_t> { Set(running.filter { app(of: $0.pid)?.id == id }.map(\.pid)) }

    /// The app in front, by its identifier.
    public static func front() -> pid_t? { NSWorkspace.shared.frontmostApplication?.processIdentifier }

    /// The apps the processes `pids` count as, each once, by their names.
    public func apps(of pids: [pid_t], most: Int = 12) -> [(id: String, name: String)] {
        var seen: [String: String] = [:]
        for p in pids { if let a = app(of: p), let id = a.id, !a.name.isEmpty { seen[id] = a.name } }
        return seen.map { (id: $0.key, name: $0.value) }
            .sorted { let c = $0.name.localizedCaseInsensitiveCompare($1.name); return c == .orderedSame ? $0.id < $1.id : c == .orderedAscending }
            .prefix(most).map { $0 }
    }
}

/// The processes that play something now, as macOS's sound system lists them (macOS 14.2 on; none before). Names and states only: nothing is listened to, and
/// no permission is needed.
public enum SoundingNow {
    public static func pids() -> [pid_t] { objects().filter { number($0, kAudioProcessPropertyIsRunningOutput) ?? 0 != 0 }.compactMap(pid) }

    /// Every process that has to do with sound, silent or not: a browser's helper is one from the moment it starts.
    public static func clients() -> [pid_t] { objects().compactMap(pid) }

    private static func pid(_ o: AudioObjectID) -> pid_t? { number(o, kAudioProcessPropertyPID).map { pid_t(bitPattern: $0) } }

    /// Hears when such a process comes or goes.
    public static func onChange(_ queue: DispatchQueue, _ fn: @escaping () -> Void) {
        var a = address(kAudioHardwarePropertyProcessObjectList)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &a, queue) { _, _ in fn() }
    }

    private static func address(_ s: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: s, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }

    private static func objects() -> [AudioObjectID] {
        var a = address(kAudioHardwarePropertyProcessObjectList), size = UInt32(0)
        let system = AudioObjectID(kAudioObjectSystemObject)
        guard AudioObjectGetPropertyDataSize(system, &a, 0, nil, &size) == noErr, size > 0 else { return [] }
        var out = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &a, 0, nil, &size, &out) == noErr else { return [] }
        return Array(out.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
    }

    private static func number(_ o: AudioObjectID, _ s: AudioObjectPropertySelector) -> UInt32? {
        var a = address(s), v = UInt32(0), size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(o, &a, 0, nil, &size, &v) == noErr ? v : nil
    }
}
