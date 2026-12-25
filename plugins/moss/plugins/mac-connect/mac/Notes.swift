import Foundation

private let notes = Script("""
on findNotes(q, folderName, most)
  tell application "Notes"
    with timeout of 100 seconds
      if folderName is "" then
        if q is "" then
          set found to notes
        else
          set found to (notes whose name contains q or plaintext contains q)
        end if
      else
        if q is "" then
          set found to notes of folder folderName
        else
          set found to (notes of folder folderName whose name contains q or plaintext contains q)
        end if
      end if
      set out to {}
      repeat with n in found
        if (count of out) is greater than or equal to most then exit repeat
        set f to ""
        try
          set f to name of container of n
        end try
        set end of out to {id of n, name of n, f, modification date of n}
      end repeat
      return {count of found, out}
    end timeout
  end tell
end findNotes

on readNote(n)
  tell application "Notes"
    if password protected of note id n then error "this note is locked"
    return {name of note id n, plaintext of note id n, modification date of note id n}
  end tell
end readNote

on addNote(html, folderName)
  tell application "Notes"
    if folderName is "" then
      return id of (make new note with properties {body:html})
    end if
    return id of (make new note at folder folderName with properties {body:html})
  end tell
end addNote

on addTo(n, html)
  tell application "Notes"
    if password protected of note id n then error "this note is locked"
    set body of note id n to (body of note id n) & html
    return true
  end tell
end addTo
""")
private func html(_ t: String) -> String {
    t.components(separatedBy: "\n").map { l in "<div>\(l.isEmpty ? "<br>" : l.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;"))</div>" }.joined()
}

let noteCalls: [String: Call] = [
    "notes.find": { a in
        let out = try notes.run("findNotes", [a.text("words") ?? "", a.text("folder") ?? "", a.number("most", 20, most: 100)]).items
        guard out.count == 2 else { throw Refused("Notes' answer couldn't be read.") }
        let found = out[1].items.map { n -> [String: Any] in let p = n.items; return ["id": p[0].word, "title": p[1].word, "folder": p[2].word, "changed": When.say(p[3].dateValue) ?? ""] }
        return ["notes": found, "more": max(0, Int(out[0].int32Value) - found.count)]
    },
    "notes.read": { a in
        let p = try notes.run("readNote", [try a.must("id")]).items
        guard p.count == 3 else { throw Refused("Notes' answer couldn't be read.") }
        return ["title": p[0].word, "text": cut(p[1].word, 60_000), "changed": When.say(p[2].dateValue) ?? ""]
    },
    "notes.add": { a in ["id": try notes.run("addNote", [html([a.text("title"), a.text("text")].compactMap { $0 }.joined(separator: "\n")), a.text("folder") ?? ""]).word] },
    "notes.append": { a in _ = try notes.run("addTo", [try a.must("id"), html(try a.must("text"))]); return ["done": true] },
]
