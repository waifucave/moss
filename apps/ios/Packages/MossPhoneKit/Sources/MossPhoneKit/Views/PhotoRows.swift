import SwiftUI

/// The button underneath gets the original. Its preview can already be on the phone.
struct DownloadSign: View {
    var body: some View {
        MossGlyph(.downCircle, size: 23).padding(5).background(.regularMaterial, in: Circle())
            .padding(8).allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// The pictures of one message stand in one row, however they came: a message sent with files is an event for its words and one for every ten files
/// (`withMessage`; the first of a message without words is the message itself), and until 2026-12-27 a bot could name its pictures in a `photos` block of its words. Only how they are drawn: old conversations
/// show it too. The desktop's `photoRows.ts` holds the same rules.
enum PhotoRows {
    /// The `photos` blocks of a reply, in order.
    static func blocks(_ text: String) -> [[BasicPart.Item]] {
        guard text.contains("moss-bot") else { return [] }
        return Markdown.pieces(Markdown.cachedBlocks(text)).compactMap { if case .part(.photos(let items)) = $0 { items } else { nil } }
    }
    /// The pictures that are a row of their own: two or more a bot sent. One stands as it is, and so do those of a coding session.
    static func row(_ m: ChatMessage) -> [ChatReplyFile] {
        guard m.role == .bot, !m.markdownOnly else { return [] }
        let pictures = m.files.filter(\.picture)
        return pictures.count > 1 ? pictures : []
    }
    /// A block's pictures under its titles, and after those of the last block the message's other ones: they are one row. One that isn't there keeps its place.
    static func row(_ blocks: [[BasicPart.Item]], at: Int, _ files: [ChatReplyFile]) -> [ChatReplyFile] {
        guard blocks.indices.contains(at) else { return [] }
        let pictures = files.filter(\.picture), named = Set(blocks.joined().compactMap(\.file))
        let row = blocks[at].map { item in
            var file = pictures.first { $0.n == item.file } ?? ChatReplyFile(n: 0, name: "", picture: true, state: "missing")
            file.title = item.title ?? file.title; file.caption = item.caption ?? file.caption
            return file
        }
        return at == blocks.count - 1 ? row + pictures.filter { !named.contains($0.n) } : row
    }
    /// A message's files as they stand on the page, which the swipe between open pictures goes by: those of its rows first, then the others.
    static func standing(_ m: ChatMessage) -> [ChatReplyFile] {
        guard m.files.count > 1, m.role == .bot, !m.markdownOnly else { return m.files }
        let blocks = blocks(m.text), first = blocks.isEmpty ? row(m) : blocks.indices.flatMap { row(blocks, at: $0, m.files) }.filter { $0.state != "missing" }
        var seen = Set<String>()
        return (first + m.files).filter { seen.insert("\($0.of ?? "")/\($0.n)").inserted }
    }

    /// The conversation with each message's pictures in the first of its files' events, under the titles its words give them. Other files stay where they came.
    static func joined(_ all: [ChatMessage]) -> [ChatMessage] {
        var sent: [String: [Int]] = [:]
        for (i, m) in all.enumerated() where (m.withMessage || m.text.isEmpty) && m.role == .bot && !m.takenBack && m.files.contains(where: \.picture) {
            if let id = m.message { sent[id, default: []].append(i) }
        }
        if sent.isEmpty { return all }
        var titles: [String: [BasicPart.Item]] = [:]
        for m in all where m.role == .bot && !m.withMessage && m.text.contains("moss-bot") && !m.files.contains(where: \.picture) {
            if let id = m.message, sent[id] != nil { titles[id] = blocks(m.text).flatMap { $0 } }
        }
        return all.enumerated().compactMap { i, m in
            guard let id = m.message, let events = sent[id] else { return m }
            var m = m
            guard let place = events.firstIndex(of: i) else {
                if !m.withMessage, titles[id]?.isEmpty == false { m.photosBelow = true }
                return m
            }
            let others = m.files.filter { !$0.picture }
            if place > 0 { m.files = others; return others.isEmpty ? nil : m }
            var seen = Set<String>(), pictures: [ChatReplyFile] = []
            for e in events {
                for var f in all[e].files where f.picture {
                    let of = f.of ?? all[e].id
                    guard seen.insert("\(of)/\(f.n)").inserted else { continue }
                    f.of = of == m.id ? nil : of
                    pictures.append(f)
                }
            }
            // Its numbers count the message's pictures.
            for item in titles[id] ?? [] {
                guard let n = item.file, pictures.indices.contains(n - 1), pictures[n - 1].title == nil, pictures[n - 1].caption == nil else { continue }
                pictures[n - 1].title = item.title; pictures[n - 1].caption = item.caption
            }
            m.files = pictures + others
            return m
        }
    }
    /// The row on the page a file's place is in: a picture may stand in another event's row than its own.
    static func holder(of row: String, in blocks: [RowBlocks.Block]) -> (block: String, row: String)? {
        for b in blocks { for m in b.rows where m.rowID == row || m.files.contains(where: { $0.of == row }) { return (b.id, m.rowID) } }
        return nil
    }
}

/// Photos side by side to swipe through, each a card on a bubble's ground: the photo in its own shape, and its words, where it has any, right under it.
/// The row runs on past the conversation's column, so a card is only cut where the page ends.
struct PhotoRow: View {
    let message: ChatMessage
    let files: [ChatReplyFile]
    var onOpen: ((ChatReplyFile) -> Void)? = nil
    @Environment(\.keptFiles) private var library
    private static let high: CGFloat = 214, gap: CGFloat = 8
    private nonisolated static func width(_ shape: CGFloat, in room: CGFloat) -> CGFloat { max(min(140, room), min(high * shape, room * 0.88)) }

    var body: some View {
        let kept = library ?? KeptFiles(client: NoEngineClient())
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: Self.gap) { ForEach(files.indices, id: \.self) { i in card(files[i], i, kept) } }
                .fixedSize(horizontal: false, vertical: true)
                .scrollTargetLayout()
                .background { KeepsItsSwipes() }
        }
        .scrollTargetBehavior(.viewAligned(limitBehavior: .never))
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("photo-row")
        .task(id: files.compactMap(\.file)) { await library?.follow(files.compactMap(\.file)) }
        // (Again when the environment it lies on is back.)
        .task(id: files.map { $0.file.flatMap { kept.states[$0] }?.state == .away }) { for f in files { await library?.look(f) } }
    }

    private func card(_ f: ChatReplyFile, _ i: Int, _ kept: KeptFiles) -> some View {
        let there = f.n > 0 && f.state != "missing", key = KeptFiles.key(f, message), coming = there ? kept.coming[key] : nil
        let image = f.file.flatMap { library?.small[$0] } ?? f.still, shape = image.map { $0.size.width / max(1, $0.size.height) } ?? 1
        // How it stands, only where a press can't bring it.
        let word = there ? kept.word(f) ?? kept.refused[key].map { phoneText($0) } : nil, shut = !there || kept.shut(f)
        // Its small picture may still come: until then its place is empty.
        let waits = there && library != nil && f.preview == nil && word == nil && f.file.map { !kept.without.contains($0) } == true
        let name = f.title ?? (f.name.isEmpty ? phoneText("Photo") : phoneText("Picture: ") + f.name)
        let said = [phoneText("{0}, {1} of {2}", coming == nil ? name : phoneText("Stop getting ") + (f.title ?? f.name), i + 1, files.count), f.caption, word]
        return Button { if coming != nil { kept.stop(key) } else { onOpen?(f) } } label: {
            VStack(alignment: .leading, spacing: 0) {
                Group {
                    ReplyGIF(file: f, message: message, needsPoster: image == nil) { frame in
                        if let picture = frame ?? image { Color.clear.overlay { Image(uiImage: picture).resizable().scaledToFill() }.clipped() }
                        else if waits { Color.clear }
                        else { Text("Photo unavailable").foregroundStyle(BasicReplyView.detailColor).frame(maxWidth: .infinity, maxHeight: .infinity) }
                    }
                }
                .frame(height: Self.high)
                .overlay(alignment: .topTrailing) { if !shut, coming == nil, !kept.here.contains(key), onOpen != nil { DownloadSign() } }
                .overlay { if let coming { FetchRing(coming: coming).padding(12).background(.regularMaterial, in: Circle()) } }
                if f.title != nil || f.caption != nil || word != nil {
                    VStack(alignment: .leading, spacing: 2) {
                        if let title = f.title { Text(verbatim: title).font(.body) }
                        if let caption = f.caption { Text(verbatim: caption).font(.footnote).foregroundStyle(Theme.subtle) }
                        if let word { Text(verbatim: word).font(.footnote).foregroundStyle(Theme.subtle) }
                    }
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, ChatRhythm.horizontal).padding(.top, 10).padding(.bottom, ChatRhythm.vertical)
                }
            }
            .containerRelativeFrame(.horizontal, alignment: .leading) { room, _ in Self.width(shape, in: room) }
            // The cards are of one height; a row without words has none for them.
            .frame(maxHeight: .infinity, alignment: .top)
            .background(Theme.botBubble)
            .clipShape(.rect(cornerRadius: ChatRhythm.radius, style: .continuous))
            .cardRim(ChatRhythm.radius)
            .contentShape(.rect(cornerRadius: ChatRhythm.radius))
            .zoomSource(there ? ZoomedFile.place(f, in: message) : "\(message.rowID)/none\(i)", radius: ChatRhythm.radius)
        }
        .buttonStyle(.plain).disabled(shut && coming == nil)
        .accessibilityLabel(said.compactMap { $0 }.joined(separator: ", "))
    }
}
