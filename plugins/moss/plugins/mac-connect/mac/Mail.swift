import Foundation

/// A mail's id as a call says it: its number, its account and its mailbox.
private func id(_ n: String, _ account: String, _ box: String) -> String { "\(n):\(account.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""):\(box)" }
private func place(_ a: Args, _ key: String = "id") throws -> [Any] {
    let p = try a.must(key).split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
    guard p.count == 3, let n = Int(p[0]) else { throw Refused("`\(key)` isn't one mail_find gave.") }
    return [n, p[1].removingPercentEncoding ?? "", p[2]]
}

private let mail = Script("""
on theBox(acc, box)
  tell application "Mail"
    if box is "inbox" and acc is "" then return inbox
    if box is "sent" and acc is "" then return sent mailbox
    if box is "drafts" and acc is "" then return drafts mailbox
    if acc is "" then return mailbox box
    return mailbox box of account acc
  end tell
end theBox

on theMail(n, acc, box)
  tell application "Mail"
    with timeout of 60 seconds
      set found to (messages of (my theBox(acc, box)) whose id is n)
      if found is {} then error "that mail isn't there any more"
      return item 1 of found
    end timeout
  end tell
end theMail

on places()
  tell application "Mail"
    with timeout of 60 seconds
      set out to {}
      repeat with a in accounts
        set end of out to {name of a, email addresses of a, name of mailboxes of a, enabled of a}
      end repeat
      return out
    end timeout
  end tell
end places

on findMail(acc, box, q, days, most, unreadOnly)
  tell application "Mail"
    with timeout of 100 seconds
      set b to my theBox(acc, box)
      set earliest to (current date) - (days * 86400)
      if q is "" and unreadOnly then
        set found to (messages of b whose date received > earliest and read status is false)
      else if q is "" then
        set found to (messages of b whose date received > earliest)
      else if unreadOnly then
        set found to (messages of b whose date received > earliest and read status is false and (subject contains q or sender contains q))
      else
        set found to (messages of b whose date received > earliest and (subject contains q or sender contains q))
      end if
      set out to {}
      repeat with m in found
        if (count of out) is greater than or equal to most then exit repeat
        set accName to ""
        try
          set accName to name of account of mailbox of m
        end try
        set end of out to {id of m, accName, name of mailbox of m, subject of m, sender of m, date received of m, read status of m, flagged status of m}
      end repeat
      return {count of found, out}
    end timeout
  end tell
end findMail

on readMail(n, acc, box)
  set m to my theMail(n, acc, box)
  tell application "Mail"
    with timeout of 60 seconds
      set files to {}
      try
        set files to name of mail attachments of m
      end try
      return {subject of m, sender of m, date received of m, address of to recipients of m, address of cc recipients of m, content of m, files}
    end timeout
  end tell
end readMail

on writeMail(subj, txt, toList, ccList, bccList, fromWho, sendIt)
  tell application "Mail"
    with timeout of 60 seconds
      set m to make new outgoing message with properties {subject:subj, content:txt, visible:false}
      if fromWho is not "" then set sender of m to fromWho
      tell m
        repeat with t in toList
          make new to recipient at end of to recipients with properties {address:(contents of t)}
        end repeat
        repeat with t in ccList
          make new cc recipient at end of cc recipients with properties {address:(contents of t)}
        end repeat
        repeat with t in bccList
          make new bcc recipient at end of bcc recipients with properties {address:(contents of t)}
        end repeat
      end tell
      if sendIt then
        return send m
      else
        save m
        return true
      end if
    end timeout
  end tell
end writeMail

on answerMail(n, acc, box, txt, everyone, sendIt)
  set old to my theMail(n, acc, box)
  tell application "Mail"
    with timeout of 60 seconds
      if everyone then
        set m to reply old opening window false with reply to all
      else
        set m to reply old opening window false without reply to all
      end if
      set content of m to txt
      if sendIt then
        return send m
      else
        save m
        return true
      end if
    end timeout
  end tell
end answerMail

on markMail(n, acc, box, isRead, isFlagged)
  set m to my theMail(n, acc, box)
  tell application "Mail"
    if isRead is not "" then set read status of m to (isRead is "yes")
    if isFlagged is not "" then set flagged status of m to (isFlagged is "yes")
  end tell
  return true
end markMail

on dropMail(n, acc, box)
  set m to my theMail(n, acc, box)
  tell application "Mail" to delete m
  return true
end dropMail
""")

private func write(_ a: Args, send: Bool) throws -> Any {
    let text = try a.must("text")
    if a.text("answerTo") != nil {
        let done = try mail.run("answerMail", try place(a, "answerTo") + [text, a.flag("everyone") ?? false, send])
        if send && !done.booleanValue { throw Refused("Mail didn't send it.") }
    } else {
        let to = a.texts("to")
        if to.isEmpty { throw Refused("`to` is missing.") }
        let done = try mail.run("writeMail", [try a.must("subject"), text, to, a.texts("cc"), a.texts("bcc"), a.text("from") ?? "", send])
        if send && !done.booleanValue { throw Refused("Mail didn't send it.") }
    }
    return [send ? "sent" : "draft": true]
}

let mailCalls: [String: Call] = [
    "mail.accounts": { _ in
        ["accounts": try mail.run("places", []).items.map { a -> [String: Any] in
            let p = a.items
            return ["name": p[0].word, "addresses": p[1].numberOfItems > 0 ? p[1].items.map(\.word) : [p[1].word], "mailboxes": p[2].numberOfItems > 0 ? p[2].items.map(\.word) : [p[2].word], "on": p[3].booleanValue]
        }]
    },
    "mail.find": { a in
        let most = a.number("most", 20, most: 100)
        let out = try mail.run("findMail", [a.text("account") ?? "", a.text("mailbox") ?? "inbox", a.text("words") ?? "", a.number("days", 14, most: 3_650), most, a.flag("unread") ?? false]).items
        guard out.count == 2 else { throw Refused("Mail's answer couldn't be read.") }
        let found = out[1].items.map { m -> [String: Any] in
            let p = m.items
            return ["id": id(p[0].word, p[1].word, p[2].word), "account": p[1].word, "mailbox": p[2].word, "subject": p[3].word, "from": p[4].word, "at": When.say(p[5].dateValue) ?? "", "read": p[6].booleanValue, "flagged": p[7].booleanValue]
        }
        return ["mails": found, "more": max(0, Int(out[0].int32Value) - found.count)]
    },
    "mail.read": { a in
        let p = try mail.run("readMail", try place(a)).items
        guard p.count == 7 else { throw Refused("Mail's answer couldn't be read.") }
        let list = { (d: NSAppleEventDescriptor) in d.numberOfItems > 0 ? d.items.map(\.word) : [d.word].filter { !$0.isEmpty } }
        return ["subject": p[0].word, "from": p[1].word, "at": When.say(p[2].dateValue) ?? "", "to": list(p[3]), "cc": list(p[4]), "text": cut(p[5].word, 60_000), "attachments": list(p[6])]
    },
    "mail.draft": { try write($0, send: false) },
    "mail.send": { try write($0, send: true) },
    "mail.mark": { a in
        let say = { (k: String) in a.flag(k).map { $0 ? "yes" : "no" } ?? "" }
        _ = try mail.run("markMail", try place(a) + [say("read"), say("flagged")])
        return ["done": true]
    },
    "mail.delete": { a in _ = try mail.run("dropMail", try place(a)); return ["inTrash": true] },
]
