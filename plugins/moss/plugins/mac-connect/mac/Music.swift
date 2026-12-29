import Foundation

private let music = Script("""
on findMusic(q, most)
  tell application "Music"
    with timeout of 100 seconds
      set found to (search library playlist 1 for q)
      set out to {}
      repeat with t in found
        if (count of out) is greater than or equal to most then exit repeat
        set end of out to {persistent ID of t, name of t, artist of t, album of t}
      end repeat
      return {count of found, out}
    end timeout
  end tell
end findMusic

on findPlaylists(q, most)
  tell application "Music"
    with timeout of 100 seconds
      if q is "" then
        set found to user playlists
      else
        set found to (user playlists whose name contains q)
      end if
      set out to {}
      repeat with p in found
        if (count of out) is greater than or equal to most then exit repeat
        set end of out to {persistent ID of p, name of p, count of tracks of p}
      end repeat
      return {count of found, out}
    end timeout
  end tell
end findPlaylists

on readPlaylist(pid, most)
  tell application "Music"
    with timeout of 100 seconds
      set p to (first user playlist whose persistent ID is pid)
      set out to {}
      repeat with t in tracks of p
        if (count of out) is greater than or equal to most then exit repeat
        set end of out to {persistent ID of t, name of t, artist of t, album of t}
      end repeat
      return {count of tracks of p, out}
    end timeout
  end tell
end readPlaylist

on nowPlaying()
  tell application "Music"
    set how to "stopped"
    if player state is playing then set how to "playing"
    if player state is paused then set how to "paused"
    set t to {"", "", "", ""}
    try
      set t to {persistent ID of current track, name of current track, artist of current track, album of current track}
    end try
    return {how, t, sound volume}
  end tell
end nowPlaying

on playMusic(tid, pid, mix)
  tell application "Music"
    if mix is not "" then set shuffle enabled to (mix is "yes")
    if pid is not "" then
      play (first user playlist whose persistent ID is pid)
    else if tid is not "" then
      play (first track of library playlist 1 whose persistent ID is tid)
    else
      play
    end if
    return true
  end tell
end playMusic

on controlMusic(what, level)
  tell application "Music"
    if what is "pause" then pause
    if what is "next" then next track
    if what is "previous" then previous track
    if level is greater than -1 then set sound volume to level
    return true
  end tell
end controlMusic

on makePlaylist(n)
  tell application "Music"
    return persistent ID of (make new user playlist with properties {name:n})
  end tell
end makePlaylist

on addToPlaylist(pid, ids)
  tell application "Music"
    with timeout of 100 seconds
      set p to (first user playlist whose persistent ID is pid)
      repeat with i in ids
        duplicate (first track of library playlist 1 whose persistent ID is (contents of i)) to p
      end repeat
      return true
    end timeout
  end tell
end addToPlaylist
""")
private func track(_ t: NSAppleEventDescriptor) -> [String: Any] { let p = t.items; return p.count < 4 ? [:] : ["id": p[0].word, "title": p[1].word, "artist": p[2].word, "album": p[3].word] }
private func listed(_ out: [NSAppleEventDescriptor], _ name: String, _ each: (NSAppleEventDescriptor) -> [String: Any]) throws -> [String: Any] {
    guard out.count == 2 else { throw Refused("Music's answer couldn't be read.") }
    let found = out[1].items.map(each)
    return [name: found, "more": max(0, Int(out[0].int32Value) - found.count)]
}

/// Only what is in the person's library: nothing of the store, no address and nothing that is bought.
let musicCalls: [String: Call] = [
    "music.find": { a in try listed(try music.run("findMusic", [try a.must("words"), a.number("most", 20, most: 100)]).items, "songs", track) },
    "music.playlists": { a in
        try listed(try music.run("findPlaylists", [a.text("words") ?? "", a.number("most", 50, most: 200)]).items, "playlists") { p in
            let i = p.items; return i.count < 3 ? [:] : ["id": i[0].word, "name": i[1].word, "songs": Int(i[2].int32Value)]
        }
    },
    "music.playlist": { a in try listed(try music.run("readPlaylist", [try a.must("id"), a.number("most", 50, most: 200)]).items, "songs", track) },
    "music.now": { _ in
        let p = try music.run("nowPlaying", []).items
        guard p.count == 3 else { throw Refused("Music's answer couldn't be read.") }
        let song = track(p[1])
        return ["state": p[0].word, "volume": Int(p[2].int32Value)].merging((song["id"] as? String ?? "").isEmpty ? [:] : ["song": song]) { a, _ in a }
    },
    "music.play": { a in
        _ = try music.run("playMusic", [a.text("id") ?? "", a.text("playlist") ?? "", a.flag("shuffle").map { $0 ? "yes" : "no" } ?? ""])
        return ["done": true]
    },
    "music.control": { a in
        let what = a.text("do") ?? ""
        guard ["", "pause", "next", "previous"].contains(what) else { throw Refused("`do` is pause, next or previous.") }
        let level = (a["volume"] as? NSNumber).map { min(100, max(0, $0.intValue)) } ?? -1
        guard what != "" || level >= 0 else { throw Refused("Say what to do, or a volume.") }
        _ = try music.run("controlMusic", [what, level])
        return ["done": true]
    },
    "music.make": { a in
        let id = try music.run("makePlaylist", [try a.must("name")]).word
        if !a.texts("songs").isEmpty {
            // The playlist is there by now: a plain failure would have the bot make a second one.
            do { _ = try music.run("addToPlaylist", [id, a.texts("songs")]) }
            catch let r as Refused { throw Refused("The playlist was made (id \(id)), but not all the songs went in. \(r.words) Add the rest with add_to_playlist instead of making it again.", why: r.why) }
        }
        return ["id": id]
    },
    "music.fill": { a in
        guard !a.texts("songs").isEmpty else { throw Refused("`songs` is missing.") }
        _ = try music.run("addToPlaylist", [try a.must("id"), a.texts("songs")])
        return ["done": true]
    },
]
