// Messages: sending by its own scripting; reading the history from its store on this Mac, which macOS opens only to a program the person gave Full
// Disk Access. The store is opened for reading alone.
import Foundation
import SQLite3

private let messages = Script("""
on sendTo(who, txt, kind)
  tell application "Messages"
    with timeout of 60 seconds
      if kind is "sms" then
        send txt to participant who of (1st account whose service type = SMS)
      else
        send txt to participant who of (1st account whose service type = iMessage)
      end if
    end timeout
  end tell
  return true
end sendTo

on sendChat(chatId, txt)
  tell application "Messages" to send txt to chat id chatId
  return true
end sendChat
""")

let messageCalls: [String: Call] = [
    "messages.send": { a in
        let text = try a.must("text")
        if let chat = a.text("chat") { _ = try messages.run("sendChat", [chat, text]) }
        else { _ = try messages.run("sendTo", [try a.must("to"), text, a.flag("sms") == true ? "sms" : "imessage"]) }
        return ["handedToMessages": true]
    },
    "history.chats": { try fresh("chats", $0) },
    "history.messages": { try fresh("messages", $0) },
]

func historyAllowed() -> Bool { ((try? fresh("status", [:])) as? [String: Any])?["allowed"] as? Bool == true }

/// Asks a second, short process of this app: macOS judges Full Disk Access when a program starts.
private func fresh(_ call: String, _ args: Args) throws -> Any {
    let p = Process(), said = Pipe(), heard = Pipe()
    p.executableURL = Bundle.main.executableURL
    p.arguments = ["--history"]
    p.standardInput = said; p.standardOutput = heard; p.standardError = FileHandle.nullDevice
    try p.run()
    said.fileHandleForWriting.write(try JSONSerialization.data(withJSONObject: ["call": call, "args": args]))
    try? said.fileHandleForWriting.close()
    let out = (try? JSONSerialization.jsonObject(with: heard.fileHandleForReading.readDataToEndOfFile())) as? [String: Any]
    p.waitUntilExit()
    guard let out else { throw Refused("The message history couldn't be read.") }
    if let e = out["error"] as? String { throw Refused(e, why: out["why"] as? String ?? "failed") }
    return out
}

/// The second process: one question on its input, one answer on its output.
func history() {
    let said = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String: Any] ?? [:]
    var out: [String: Any]
    do { out = try History().answer(said["call"] as? String ?? "", said["args"] as? Args ?? [:]) }
    catch let r as Refused { out = ["error": r.words, "why": r.why] } catch { out = ["error": "The message history couldn't be read."] }
    FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: out, options: [.withoutEscapingSlashes])) ?? Data())
}

struct History {
    var file = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Messages/chat.db").path

    func answer(_ call: String, _ a: Args) throws -> [String: Any] {
        let fd = open(file, O_RDONLY)
        let refused = fd < 0 && (errno == EPERM || errno == EACCES)
        if fd >= 0 { close(fd) }
        if call == "status" { return ["allowed": !refused] }
        if refused { throw Refused("macOS doesn't let MOSS Connect read the messages yet: Full Disk Access is off for it.", why: "not-allowed") }
        if fd < 0 { throw Refused("There are no messages on this Mac: the person hasn't used Messages here.") }
        var db: OpaquePointer?
        guard sqlite3_open_v2(file, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { sqlite3_close(db); throw Refused("The message history couldn't be opened.") }
        defer { sqlite3_close(db) }
        sqlite3_busy_timeout(db, 5_000)
        return call == "chats" ? try chats(db!, a) : try found(db!, a)
    }

    private func rows(_ db: OpaquePointer, _ sql: String, _ values: [Any]) throws -> [[Any?]] {
        var s: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &s, nil) == SQLITE_OK else { throw Refused("This macOS keeps its messages in a way MOSS doesn't know.") }
        defer { sqlite3_finalize(s) }
        for (i, v) in values.enumerated() {
            if let n = v as? Int64 { sqlite3_bind_int64(s, Int32(i + 1), n) } else { sqlite3_bind_text(s, Int32(i + 1), "\(v)", -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self)) }
        }
        var out: [[Any?]] = []
        while sqlite3_step(s) == SQLITE_ROW {
            out.append((0..<sqlite3_column_count(s)).map { i in
                switch sqlite3_column_type(s, i) {
                case SQLITE_INTEGER: return sqlite3_column_int64(s, i)
                case SQLITE_TEXT: return String(cString: sqlite3_column_text(s, i))
                // (SQLite gives no pointer for an empty one, and `Data` ends the program on none.)
                case SQLITE_BLOB: return sqlite3_column_blob(s, i).map { Data(bytes: $0, count: Int(sqlite3_column_bytes(s, i))) } ?? Data()
                default: return nil
                }
            })
        }
        return out
    }
    private let people = "(SELECT group_concat(h.id, ', ') FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id WHERE j.chat_id = c.ROWID)"
    private func at(_ v: Any?) -> String { When.say(Date(timeIntervalSinceReferenceDate: Double(v as? Int64 ?? 0) / 1_000_000_000)) ?? "" }

    private func chats(_ db: OpaquePointer, _ a: Args) throws -> [String: Any] {
        let q = a.text("words")
        let all = try rows(db, """
            SELECT c.guid, c.display_name, \(people), c.service_name, MAX(m.date), SUM(m.is_read = 0 AND m.is_from_me = 0 AND m.associated_message_type = 0)
            FROM chat c JOIN chat_message_join j ON j.chat_id = c.ROWID JOIN message m ON m.ROWID = j.message_id GROUP BY c.ROWID ORDER BY MAX(m.date) DESC
            """, [])
        let found = all.filter { r in q == nil || [r[1], r[2]].contains { ($0 as? String)?.localizedCaseInsensitiveContains(q!) == true } }
        let most = a.number("most", 20, most: 100)
        return ["chats": found.prefix(most).map { r in
            ["chat": r[0] as? String ?? "", "name": r[1] as? String ?? "", "people": r[2] as? String ?? "", "kind": r[3] as? String ?? "", "last": at(r[4]), "unread": r[5] as? Int64 ?? 0] as [String: Any]
        }, "more": max(0, found.count - most)]
    }

    private func found(_ db: OpaquePointer, _ a: Args) throws -> [String: Any] {
        var whose: [String] = ["m.associated_message_type = 0"], values: [Any] = []
        if let c = a.text("chat") { whose.append("c.guid = ?"); values.append(c) }
        if let w = a.text("with") {
            whose.append("c.ROWID IN (SELECT j2.chat_id FROM chat_handle_join j2 JOIN handle h2 ON h2.ROWID = j2.handle_id WHERE replace(replace(h2.id, ' ', ''), '-', '') LIKE ? COLLATE NOCASE)")
            let plain = w.filter { !" -()".contains($0) }
            // (A number may be said with or without its country's code: its last nine digits are the same.)
            values.append("%" + (plain.allSatisfy { $0.isNumber || $0 == "+" } ? String(plain.suffix(9)) : plain))
        }
        if let d = try a.date("since") { whose.append("m.date >= ?"); values.append(Int64(d.timeIntervalSinceReferenceDate * 1_000_000_000)) }
        if let d = try a.date("until") { whose.append("m.date <= ?"); values.append(Int64(d.timeIntervalSinceReferenceDate * 1_000_000_000)) }
        if a.flag("unread") == true { whose.append("m.is_read = 0 AND m.is_from_me = 0") }
        let q = a.text("words"), most = a.number("most", 40, most: 200)
        // The words of a message may be only in its formatted copy, so they are looked for here, over the newest ones.
        let all = try rows(db, """
            SELECT m.text, m.attributedBody, m.is_from_me, h.id, m.date, c.guid, c.display_name, \(people), m.cache_has_attachments, m.is_read
            FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID JOIN chat c ON c.ROWID = j.chat_id LEFT JOIN handle h ON h.ROWID = m.handle_id
            WHERE \(whose.joined(separator: " AND ")) ORDER BY m.date DESC LIMIT \(q == nil ? most : 20_000)
            """, values)
        var out: [[String: Any]] = []
        for r in all where out.count < most {
            let text = (r[0] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (r[1] as? Data).flatMap(History.words) ?? ""
            if let q, !text.localizedCaseInsensitiveContains(q) { continue }
            let mine = r[2] as? Int64 == 1
            var o: [String: Any] = ["text": cut(text.replacingOccurrences(of: "\u{fffc}", with: ""), 4_000), "from": mine ? "me" : r[3] as? String ?? "", "at": at(r[4]), "chat": r[5] as? String ?? "", "with": (r[6] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? r[7] as? String ?? ""]
            if r[8] as? Int64 == 1 { o["hasFile"] = true }
            if !mine && r[9] as? Int64 == 0 { o["unread"] = true }
            out.append(o)
        }
        return ["messages": Array(out.reversed())]
    }

    /// The words in a message's formatted copy (Apple's old archive of an attributed string): the first string after its class name.
    static func words(_ d: Data) -> String? {
        guard let name = d.range(of: Data("NSString".utf8)), let mark = d[name.upperBound...].firstIndex(of: 0x2b) else { return nil }
        var i = mark + 1, n = 0
        guard i < d.endIndex else { return nil }
        let wide = d[i] == 0x81 ? 2 : d[i] == 0x82 ? 4 : 0
        if wide == 0 { n = Int(d[i]); i += 1 } else {
            guard i + wide < d.endIndex else { return nil }
            for k in 0..<wide { n |= Int(d[i + 1 + k]) << (8 * k) }
            i += 1 + wide
        }
        guard n > 0, i + n <= d.endIndex else { return nil }
        return String(data: d[i..<(i + n)], encoding: .utf8)
    }
}
