import Foundation

/// What a call answers when it can't be done: a sentence the bot can pass on, and why in one word.
struct Refused: Error {
    let why: String, words: String
    init(_ words: String, why: String = "failed") { self.words = words; self.why = why }
}

typealias Args = [String: Any]
typealias Call = (Args) throws -> Any

/// The socket MOSS names, in a folder only this user can open. One question and one answer for each connection.
final class Listener {
    static let most = 1_048_576
    private let path: String
    private var fd: Int32 = -1
    private let calls = DispatchQueue(label: "calls", attributes: .concurrent)
    init(path: String) { self.path = path }

    func start() throws {
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Refused("no socket") }
        var at = sockaddr_un()
        at.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: at.sun_path) else { throw Refused("the socket's path is too long") }
        withUnsafeMutableBytes(of: &at.sun_path) { $0.copyBytes(from: bytes) }
        unlink(path)
        let size = socklen_t(MemoryLayout<sockaddr_un>.size)
        let bound = withUnsafePointer(to: &at) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) } }
        guard bound == 0, chmod(path, 0o600) == 0, listen(fd, 16) == 0 else { throw Refused("can't listen there (\(errno))") }
        Thread.detachNewThread { [self] in
            while true {
                let c = accept(fd, nil, nil)
                if c < 0 { if errno == EINTR || errno == ECONNABORTED { continue }; return }
                calls.async { Self.serve(c) }
            }
        }
    }

    private static func serve(_ c: Int32) {
        defer { close(c) }
        var line = Data(), piece = [UInt8](repeating: 0, count: 65_536)
        while !line.contains(10) {
            let n = read(c, &piece, piece.count)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 || line.count + n > most { return }
            line.append(contentsOf: piece[0..<n])
        }
        let said = (try? JSONSerialization.jsonObject(with: line.prefix { $0 != 10 })) as? [String: Any] ?? [:]
        var answer: [String: Any]
        do { answer = ["ok": true, "result": try answerTo(said)] }
        catch let r as Refused { answer = ["ok": false, "why": r.why, "error": r.words] }
        catch { answer = ["ok": false, "why": "failed", "error": error.localizedDescription] }
        if !JSONSerialization.isValidJSONObject(answer) { answer = ["ok": false, "why": "failed", "error": "The answer couldn't be written."] }
        var out = (try? JSONSerialization.data(withJSONObject: answer, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{\"ok\":false}".utf8)
        out.append(10)
        out.withUnsafeBytes { raw in
            var at = 0
            while at < raw.count {
                let n = write(c, raw.baseAddress! + at, raw.count - at)
                if n > 0 { at += n } else if errno != EINTR { return }
            }
        }
    }

    private static func answerTo(_ said: [String: Any]) throws -> Any {
        switch said["op"] as? String {
        case "status":
            guard let s = Service(rawValue: said["service"] as? String ?? "") else { throw Refused("There is no such app here.") }
            return ["state": s.state().rawValue]
        case "ask":
            guard let s = Service(rawValue: said["service"] as? String ?? "") else { throw Refused("There is no such app here.") }
            return ["state": s.ask().rawValue]
        case "call":
            guard let name = said["call"] as? String, let call = calls[name], let s = Service(rawValue: String(name.prefix { $0 != "." })) else { throw Refused("There is no such call here.") }
            try s.mustBeAllowed()
            return try call(said["args"] as? Args ?? [:])
        default: throw Refused("There is no such call here.")
        }
    }
    private static let calls: [String: Call] = calendarCalls.merging(reminderCalls) { a, _ in a }.merging(contactCalls) { a, _ in a }
        .merging(mailCalls) { a, _ in a }.merging(noteCalls) { a, _ in a }.merging(messageCalls) { a, _ in a }.merging(musicCalls) { a, _ in a }
}

extension Dictionary where Key == String, Value == Any {
    func text(_ key: String) -> String? { let t = (self[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines); return t?.isEmpty == false ? t : nil }
    func must(_ key: String) throws -> String { guard let t = text(key) else { throw Refused("`\(key)` is missing.") }; return t }
    func number(_ key: String, _ otherwise: Int, most: Int) -> Int { Swift.min(most, Swift.max(1, (self[key] as? NSNumber)?.intValue ?? otherwise)) }
    func flag(_ key: String) -> Bool? { self[key] as? Bool }
    func texts(_ key: String) -> [String] { (self[key] as? [Any])?.compactMap { $0 as? String }.filter { !$0.isEmpty } ?? text(key).map { [$0] } ?? [] }
    func date(_ key: String) throws -> Date? { guard let t = text(key) else { return nil }; guard let d = When.read(t) else { throw Refused("`\(key)` isn't a time like 2026-12-24T18:00 or 2026-12-24.") }; return d }
}

/// Times as they are said: in this Mac's own time zone where none is named.
enum When {
    private static func format(_ f: String) -> DateFormatter { let d = DateFormatter(); d.locale = Locale(identifier: "en_US_POSIX"); d.dateFormat = f; return d }
    static func read(_ t: String) -> Date? {
        let iso = ISO8601DateFormatter()
        for o: ISO8601DateFormatter.Options in [[.withInternetDateTime], [.withInternetDateTime, .withFractionalSeconds]] { iso.formatOptions = o; if let d = iso.date(from: t) { return d } }
        for f in ["yyyy-MM-dd'T'HH:mmXXXXX", "yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm", "yyyy-MM-dd"] { let d = format(f); d.isLenient = false; if let at = d.date(from: t) { return at } }
        return nil
    }
    static func isDay(_ t: String?) -> Bool { t.map { $0.count == 10 } ?? false }
    static func say(_ d: Date?) -> String? { d.map { format("yyyy-MM-dd'T'HH:mm:ssXXXXX").string(from: $0) } }
    static func day(_ d: Date?) -> String? { d.map { format("yyyy-MM-dd").string(from: $0) } }
}

func cut(_ t: String, _ most: Int) -> String { t.count > most ? "\(t.prefix(most))… [cut at \(most) of \(t.count) characters]" : t }
