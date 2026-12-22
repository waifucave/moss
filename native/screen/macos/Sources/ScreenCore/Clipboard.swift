import AppKit

/// This Mac's clipboard for a person who controls it from elsewhere: what he pastes is put on it, and what he copies is read from it, when the engine asks.
/// Between the two only macOS's counter of changes is looked at, which says nothing of the content.
public final class Clipboard: @unchecked Sendable {
    public enum Content: Equatable {
        case text(String)
        case png(Data)
        /// Nothing that goes: `files`, `large`, `denied` (macOS doesn't let this program read it), `empty`.
        case none(String)
    }

    public static let most = 8 * 1024 * 1024
    private let board: NSPasteboard
    private let lock = NSLock()
    private var seen: Int

    public init(_ board: NSPasteboard = .general) {
        self.board = board
        seen = board.changeCount
    }

    /// Whether someone else changed it since the last look.
    public func changed() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard board.changeCount != seen else { return false }
        seen = board.changeCount
        return true
    }

    /// What is there from now on is not a change (a watch begins).
    public func look() { _ = changed() }

    @discardableResult public func write(_ c: Content) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let ok: Bool
        switch c {
        case .text(let t): board.clearContents(); ok = board.setString(t, forType: .string)
        case .png(let d): board.clearContents(); ok = board.setData(d, forType: .png)
        case .none: return false
        }
        seen = board.changeCount
        return ok
    }

    /// One reading at a time: while one waits, a further copy starts no second one. `slow` is called when a reading takes longer than it should, which it does
    /// while macOS asks the person first; the answer is of what is there when it comes back.
    public func readOnce(after seconds: Double = 0.7, slow: @escaping @Sendable () -> Void) -> Content? {
        lock.lock()
        let busy = reading
        reading = true
        lock.unlock()
        if busy { return nil }
        defer { lock.lock(); reading = false; lock.unlock() }
        let waits = DispatchWorkItem(block: slow)
        DispatchQueue.global().asyncAfter(deadline: .now() + seconds, execute: waits)
        defer { waits.cancel() }
        return read()
    }
    private var reading = false

    /// Reads it. macOS may ask the person first, on this Mac's screen, where he who controls it sees and answers it; the call waits.
    public func read() -> Content {
        if #available(macOS 15.4, *), board.accessBehavior == .alwaysDeny { return .none("denied") }
        let types = board.types ?? []
        if types.contains(.fileURL) { return .none("files") }
        if types.contains(.string), let t = board.string(forType: .string), !t.isEmpty { return t.utf8.count > Clipboard.most ? .none("large") : .text(t) }
        if types.contains(.png) || types.contains(.tiff) {
            guard let d = board.data(forType: .png) ?? board.data(forType: .tiff).flatMap({ NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) }) else { return .none("denied") }
            return d.count > Clipboard.most ? .none("large") : .png(d)
        }
        return .none("empty")
    }

    /// What the wire says of it (`clipboard`), and the other way round.
    public static func event(_ c: Content) -> [String: Any] {
        switch c {
        case .text(let t): return ["ev": "clipboard", "type": "text", "data": Data(t.utf8).base64EncodedString()]
        case .png(let d): return ["ev": "clipboard", "type": "png", "data": d.base64EncodedString()]
        case .none(let why): return ["ev": "clipboard", "none": why]
        }
    }

    public static func content(type: String?, data: Data) -> Content? {
        guard data.count <= most else { return nil }
        switch type {
        case "text": return .text(String(decoding: data, as: UTF8.self))
        case "png": return .png(data)
        default: return nil
        }
    }

    /// `moss-screen --copy text|png`: what comes on the input goes on the clipboard, and the process ends.
    public static func copyInput(_ type: String?) -> Never {
        guard let c = content(type: type, data: FileHandle.standardInput.readDataToEndOfFile()) else { exit(1) }
        exit(Clipboard().write(c) ? 0 : 1)
    }
}
