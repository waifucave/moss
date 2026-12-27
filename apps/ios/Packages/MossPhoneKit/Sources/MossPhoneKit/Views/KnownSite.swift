import SwiftUI

/// Where a link in a text goes, on the letters themselves.
struct HeldLink: TextAttribute { let url: URL }
/// Where the links of a bubble stand in it.
@MainActor final class LinkPlaces {
    private var all: [(url: URL, place: CGRect)] = []
    /// The bubble is held: the finger that lets go opens nothing.
    var holding = false
    func read(_ texts: Text.LayoutKey.Value, in room: GeometryProxy) {
        all = texts.flatMap { text in
            let at = room[text.origin]
            return text.layout.flatMap { line in line.compactMap { run in run[HeldLink.self].map { ($0.url, run.typographicBounds.rect.offsetBy(dx: at.x, dy: at.y)) } } }
        }
    }
    /// The one under a finger, with a little room round it.
    func at(_ point: CGPoint) -> URL? { all.first { $0.place.insetBy(dx: -4, dy: -5).contains(point) }?.url }
}

/// A bare web address of a site everybody knows is shown as the site's sign and a short name in its place: YouTube, a GitHub repository by
/// its own name, an account on X, a community on Reddit, an article of Wikipedia (the desktop's `knownSites.ts` holds the same rules). A link that has words of its own keeps them; what is copied is the address.
struct KnownSite {
    enum Site: String { case youtube, github, x, reddit, spotify, wikipedia, wechat }
    /// What stands first in an address on X and is no account.
    private static let noAccount: Set<String> = ["home", "i", "search", "explore", "settings", "notifications", "messages", "intent", "share", "hashtag", "compose", "login", "signup", "tos", "privacy"]
    let site: Site
    let name: String

    init?(_ url: URL) {
        guard ["https", "http"].contains(url.scheme?.lowercased() ?? ""), var host = url.host()?.lowercased() else { return nil }
        for ahead in ["www.", "m.", "music."] where host.hasPrefix(ahead) { host.removeFirst(ahead.count); break }
        if host == "youtube.com" || host == "youtu.be" { site = .youtube; name = "YouTube"; return }
        let path = url.pathComponents.filter { $0 != "/" }
        func on(_ site: String) -> Bool { host == site || host.hasSuffix("." + site) }
        if ["x.com", "twitter.com", "mobile.twitter.com"].contains(host) {
            site = .x
            name = path.first.flatMap { $0.wholeMatch(of: #/[A-Za-z0-9_]{1,15}/#) != nil && !Self.noAccount.contains($0.lowercased()) ? "@" + $0 : nil } ?? "X"
            return
        }
        if on("reddit.com") || host == "redd.it" { site = .reddit; name = path.count > 1 && ["r", "u", "user"].contains(path[0]) ? (path[0] == "r" ? "r/" : "u/") + path[1] : "Reddit"; return }
        if on("spotify.com") || host == "spotify.link" { site = .spotify; name = "Spotify"; return }
        if on("wikipedia.org") { site = .wikipedia; name = path.count > 1 && path[0] == "wiki" ? path.dropFirst().joined(separator: "/").replacing("_", with: " ") : "Wikipedia"; return }
        if on("wechat.com") || on("weixin.qq.com") { site = .wechat; name = "WeChat"; return }
        guard host == "github.com" else { return nil }
        site = .github
        guard path.count > 1 else { name = path.first ?? "GitHub"; return }
        let repo = path[1].hasSuffix(".git") ? String(path[1].dropLast(4)) : path[1]
        guard path.count > 3 else { name = repo; return }
        // A commit by the seven letters GitHub itself shortens it to, an issue or a pull request by its number.
        let commit = path[2] == "commit" ? path[3] : path[2] == "pull" && path.count > 5 && path[4] == "commits" ? path[5] : ""
        if (7...40).contains(commit.count), commit.allSatisfy({ $0.isASCII && $0.isHexDigit }) { name = "\(repo)\u{00A0}\(commit.prefix(7))" }
        else { name = ["pull", "issues"].contains(path[2]) && Int(path[3]) != nil ? "\(repo)\u{00A0}#\(path[3])" : repo }
    }

    /// Whether a link's words are its own address, with or without what stands before the host.
    static func bare(_ words: String, _ url: URL) -> Bool {
        func plain(_ s: String) -> String {
            var s = s.trimmingCharacters(in: .whitespacesAndNewlines)
            for ahead in ["https://", "http://"] where s.lowercased().hasPrefix(ahead) { s.removeFirst(ahead.count); break }
            return s.hasSuffix("/") ? String(s.dropLast()) : s
        }
        return plain(words) == plain(url.absoluteString)
    }

    var mark: Image { Image("site-" + site.rawValue, bundle: .module).renderingMode(.template) }
    /// A sign that has a colour wears it on a bot's grey; on the person's own bubble all wear the words' colour.
    func ink(own: Bool) -> Color? {
        guard !own else { return nil }
        return switch site {
        case .youtube: Color(red: 1, green: 0, blue: 0.2)
        case .reddit: Color(red: 1, green: 0.27, blue: 0)
        case .spotify: Color(red: 0.11, green: 0.73, blue: 0.33)
        case .wechat: Color(red: 0.03, green: 0.76, blue: 0.38)
        case .github, .x, .wikipedia: nil
        }
    }

    /// Words with their links, the bare addresses of known sites as signs and names. Each link carries where it goes, so a hold on it finds it.
    static func text(_ words: AttributedString, own: Bool = false) -> Text {
        guard words.runs.contains(where: { $0.link != nil }) else { return Text(words) }
        var all = Text(verbatim: "")
        for run in words.runs {
            let piece = AttributedString(words[run.range])
            if let url = run.link, let known = KnownSite(url), bare(String(piece.characters), url) {
                var name = piece
                name.characters.replaceSubrange(name.startIndex..<name.endIndex, with: Array(known.name))
                let sign = Text("\(known.mark)").baselineOffset(-2.5)
                let inked = known.ink(own: own).map { sign.foregroundStyle($0) } ?? sign
                all = Text("\(all)\(inked.customAttribute(HeldLink(url: url)))\u{00A0}\(Text(name).customAttribute(HeldLink(url: url)))")
            } else if let url = run.link { all = Text("\(all)\(Text(piece).customAttribute(HeldLink(url: url)))") }
            else { all = Text("\(all)\(Text(piece))") }
        }
        return all
    }
}
