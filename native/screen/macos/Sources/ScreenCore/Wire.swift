import Foundation

/// The local wire between the engine and the helper (see native/screen/README.md): a big-endian
/// u32 length, then that many bytes, the first of which is the type.
public enum Wire {
    public static let typeControl: UInt8 = 0
    public static let typeVideo: UInt8 = 1
    /// A video frame is at most 16 MiB plus its 16-byte header; the type byte makes it one more.
    public static let maxPayload = 16 * 1024 * 1024 + 16

    public static func encode(type: UInt8, payload: [UInt8]) -> [UInt8] {
        let n = UInt32(payload.count + 1)
        return [UInt8(n >> 24), UInt8((n >> 16) & 0xff), UInt8((n >> 8) & 0xff), UInt8(n & 0xff), type] + payload
    }

    public static func control(_ object: [String: Any]) -> [UInt8] {
        encode(type: typeControl, payload: JSONWire.bytes(object))
    }

    public static func video(_ streamFrame: [UInt8]) -> [UInt8] {
        encode(type: typeVideo, payload: streamFrame)
    }
}

public struct WireMessage {
    public let type: UInt8
    public let payload: [UInt8]
}

/// Cuts a byte stream into messages; bytes may arrive in any pieces.
public final class WireReader {
    private var buf: [UInt8] = []
    /// Set when a length is zero or above the limit; the stream is broken and nothing more is read.
    public private(set) var failed = false

    public init() {}

    public func feed(_ bytes: [UInt8]) -> [WireMessage] {
        if failed { return [] }
        buf += bytes
        var out: [WireMessage] = []
        var pos = 0
        while buf.count - pos >= 4 {
            let n = (Int(buf[pos]) << 24) | (Int(buf[pos + 1]) << 16) | (Int(buf[pos + 2]) << 8) | Int(buf[pos + 3])
            if n == 0 || n > Wire.maxPayload + 1 { failed = true; break }
            if buf.count - pos - 4 < n { break }
            let type = buf[pos + 4]
            out.append(WireMessage(type: type, payload: Array(buf[(pos + 5)..<(pos + 4 + n)])))
            pos += 4 + n
        }
        buf.removeFirst(pos)
        return out
    }
}

public enum JSONWire {
    public static func bytes(_ object: [String: Any]) -> [UInt8] {
        guard let d = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return [] }
        return [UInt8](d)
    }

    public static func parse(_ b: [UInt8]) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: Data(b))) as? [String: Any]
    }

    public static func number(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue }
}

/// The browser stream's frame (packages/core/src/browser/stream.ts): a 16-byte header, then the payload.
/// Version, kind (1 config, 2 frame, 3 ended, 4 ack), flags (bit 0 = keyframe), a reserved byte, the
/// timestamp in microseconds (signed 64-bit), the payload length (u32), all big-endian.
public enum StreamFrame {
    public static let headerBytes = 16
    public static let version: UInt8 = 1
    public static let kindConfig: UInt8 = 1
    public static let kindFrame: UInt8 = 2
    public static let kindEnded: UInt8 = 3
    public static let kindAck: UInt8 = 4
    /// One Opus packet of the sound, 20 ms; never acknowledged (5 and 6 are the app view's own).
    public static let kindSound: UInt8 = 7

    public static func encode(kind: UInt8, key: Bool = false, timestampUs: Int64 = 0, payload: [UInt8]) -> [UInt8] {
        var out: [UInt8] = [version, kind, key ? 1 : 0, 0]
        let t = UInt64(bitPattern: timestampUs)
        for i in stride(from: 56, through: 0, by: -8) { out.append(UInt8((t >> UInt64(i)) & 0xff)) }
        let n = UInt32(payload.count)
        out += [UInt8(n >> 24), UInt8((n >> 16) & 0xff), UInt8((n >> 8) & 0xff), UInt8(n & 0xff)]
        return out + payload
    }

    public static func config(width: Int, height: Int, codecString: String, codec: String = "h264") -> [UInt8] {
        let json = "{\"codec\":\"\(codec)\",\"width\":\(width),\"height\":\(height),\"codecString\":\"\(codecString)\"}"
        return encode(kind: kindConfig, payload: Array(json.utf8))
    }

    public static func frame(timestampUs: Int64, key: Bool, annexB: [UInt8]) -> [UInt8] {
        encode(kind: kindFrame, key: key, timestampUs: timestampUs, payload: annexB)
    }

    /// `n`: which of the sounds asked for it is (`SoundWish`), in the flags' place. The engine reads it, and takes it out for the viewers.
    public static func sound(timestampUs: Int64, n: UInt8 = 0, opus: [UInt8]) -> [UInt8] {
        var f = encode(kind: kindSound, timestampUs: timestampUs, payload: opus)
        f[2] = n
        return f
    }

    public static func ended(reason: String, message: String? = nil) -> [UInt8] {
        var o: [String: Any] = ["reason": reason]
        if let m = message { o["message"] = m }
        return encode(kind: kindEnded, payload: JSONWire.bytes(o))
    }

    public struct Parsed {
        public let kind: UInt8
        public let key: Bool
        public let timestampUs: Int64
        public let payload: [UInt8]
    }

    /// One whole frame; nil when the version, the flags or the length are not right.
    public static func parse(_ b: [UInt8]) -> Parsed? {
        guard b.count >= headerBytes, b[0] == version, b[3] == 0 else { return nil }
        var t: UInt64 = 0
        for i in 4..<12 { t = (t << 8) | UInt64(b[i]) }
        let n = (Int(b[12]) << 24) | (Int(b[13]) << 16) | (Int(b[14]) << 8) | Int(b[15])
        guard b.count == headerBytes + n else { return nil }
        return Parsed(kind: b[1], key: b[2] & 1 == 1, timestampUs: Int64(bitPattern: t), payload: Array(b[headerBytes...]))
    }
}

public enum Blocking {
    public struct TookTooLong: Error, LocalizedError { public var errorDescription: String? { "macOS didn't answer in time" } }

    /// Runs an async body to its end from a plain thread. With `seconds`, a body that takes longer is left to itself and `TookTooLong` thrown.
    public static func run<T>(seconds: Double? = nil, _ body: @escaping @Sendable () async throws -> T) throws -> T {
        let box = ResultBox<T>()
        let sem = DispatchSemaphore(value: 0)
        Task.detached {
            do { box.r = .success(try await body()) } catch { box.r = .failure(error) }
            sem.signal()
        }
        if let s = seconds { guard sem.wait(timeout: .now() + s) == .success else { throw TookTooLong() } } else { sem.wait() }
        return try box.r!.get()
    }
}

final class ResultBox<T>: @unchecked Sendable { var r: Result<T, Error>? }
