import SwiftUI

/// A bare web address of a site everybody knows is shown as the site's sign and a short name in its place: YouTube, or a GitHub repository by
/// its own name (the desktop's `knownSites.ts` holds the same rules). A link that has words of its own keeps them; what is copied is the address.
struct KnownSite {
    enum Site: String { case youtube, github }
    let site: Site
    let name: String

    init?(_ url: URL) {
        guard ["https", "http"].contains(url.scheme?.lowercased() ?? ""), var host = url.host()?.lowercased() else { return nil }
        for ahead in ["www.", "m.", "music."] where host.hasPrefix(ahead) { host.removeFirst(ahead.count); break }
        if host == "youtube.com" || host == "youtu.be" { site = .youtube; name = "YouTube"; return }
        guard host == "github.com" else { return nil }
        let path = url.pathComponents.filter { $0 != "/" }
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
    /// YouTube's sign is red on a bot's grey; on the person's own bubble both wear the words' colour.
    func ink(own: Bool) -> Color? { site == .youtube && !own ? Color(red: 1, green: 0, blue: 0.2) : nil }

    /// Words with their links, the bare addresses of known sites as signs and names.
    static func text(_ words: AttributedString, own: Bool = false) -> Text {
        guard words.runs.contains(where: { $0.link.flatMap(KnownSite.init) != nil }) else { return Text(words) }
        var all = Text(verbatim: "")
        for run in words.runs {
            let piece = AttributedString(words[run.range])
            if let url = run.link, let known = KnownSite(url), bare(String(piece.characters), url) {
                var name = piece
                name.characters.replaceSubrange(name.startIndex..<name.endIndex, with: Array(known.name))
                let sign = Text("\(known.mark)").baselineOffset(-2.5)
                all = Text("\(all)\(known.ink(own: own).map { sign.foregroundStyle($0) } ?? sign)\u{00A0}\(Text(name))")
            } else { all = Text("\(all)\(Text(piece))") }
        }
        return all
    }
}
