import Observation
import SwiftUI

/// The library's list as the phone shows it, and what is done with a file of it.
@MainActor @Observable
final class LibraryModel {
    @ObservationIgnored private let client: any EngineClient
    let kept: KeptFiles
    /// What of the library is asked for.
    var ask = LibraryAsk()
    var query: String { get { ask.words } set { ask.words = newValue } }
    private(set) var computers: Set<String> = []
    private(set) var items: [LibraryItem] = []
    private(set) var space: LibrarySpace?
    private(set) var loaded = false
    private(set) var failed = false
    private(set) var errorText: String?
    /// The one the person is asked about before it is deleted.
    var deleting: LibraryItem?
    private var next: String?
    /// The list goes on further back.
    var hasMore: Bool { next != nil }
    /// The list whose next page is on its way: another list's doesn't wait for it.
    @ObservationIgnored private var paging: LibraryAsk?
    /// The next page was asked for and didn't come. Nothing on the page asks for it again, so the next reading of the list does.
    @ObservationIgnored private var missed = false
    init(client: any EngineClient, session: String? = nil) {
        self.client = client; kept = KeptFiles(client: client)
        ask.session = session
    }
    private(set) var canDesign = false
    func canCreate() async -> Bool {
        let features = (try? await client.phoneControls())?.features ?? []
        canDesign = features.contains("designFile")
        return features.contains("libraryCreate")
    }
    func create(_ name: String, format: String) async throws -> CreatedFile {
        let result = try await client.createFile(name: name, format: format)
        ask = LibraryAsk()
        await load()
        return result
    }

    /// How soon it asks again: while the environment is still looking, and otherwise for what is made while the page is open.
    @ObservationIgnored var again: (asking: Duration, open: Duration) = (.seconds(1), .seconds(10))
    /// What the list shown was asked for.
    @ObservationIgnored private var of: LibraryAsk?
    /// Deleted here: out of the list at once, also while the environment's still has it.
    @ObservationIgnored private var gone: Set<String> = []
    private static let page = 60

    /// Reads the list, and again as long as the page is open.
    func follow() async {
        while !Task.isCancelled {
            let asking = await load()
            if client is DemoEngineClient { return }
            guard (try? await Task.sleep(for: asking ? again.asking : again.open)) != nil else { return }
        }
    }
    /// Whether the environment is still looking.
    @discardableResult
    func load() async -> Bool {
        let asked = ask
        do {
            let page = try await client.library(asked, cursor: nil)
            guard asked == ask, !Task.isCancelled else { return false }
            // Refresh only the loaded pages, keeping the previous list intact until the last reply.
            let before = items
            let depth = of == asked ? max(1, (before.count + Self.page - 1) / Self.page) : 1
            var fresh = page.items, last = page
            if depth > 1 && last.asking { return true }
            for _ in 1..<depth {
                guard let cursor = last.next else { break }
                last = try await client.library(asked, cursor: cursor)
                guard asked == ask, !Task.isCancelled, items == before else { return false }
                if last.asking || last.next == cursor { return true }
                fresh += last.items
            }
            met(fresh)
            var seen = gone
            let all = fresh.filter { seen.insert($0.id).inserted }
            if of != asked { missed = false }
            if items != all { items = all }
            if next != last.next { next = last.next }
            of = asked
            if failed { failed = false }
            let here = !(items.isEmpty && page.asking)
            if loaded != here { loaded = here }
            if let said = try? await client.librarySpace(), said != space { space = said }
            let unknown = items.compactMap(\.kept.first).filter { kept.states[$0] == nil }
            if !unknown.isEmpty { await kept.ask(unknown) }
            if missed { await more() }
            return page.asking
        } catch {
            guard asked == ask, !Task.isCancelled else { return false }
            if of != asked { items = []; next = nil; of = asked }
            failed = true; loaded = true
            return false
        }
    }
    /// The environments the files lie on. Told only when there is a new one: the list is read again every few seconds, and what the page is told of then
    /// draws its open menu anew, which goes back to its first entry under the finger.
    private func met(_ items: [LibraryItem]) {
        let on = Set(items.map(\.on))
        if !on.isSubset(of: computers) { computers.formUnion(on) }
    }
    /// The last one shown came into view.
    func more(after item: LibraryItem) async { if item.id == items.last?.id { await more() } }
    func more() async {
        let asked = ask
        guard let from = next, paging != asked, of == asked else { return }
        paging = asked; missed = false
        defer { if paging == asked { paging = nil } }
        let page = try? await client.library(asked, cursor: from)
        guard asked == ask, of == asked else { return }
        guard let page, next == from, !Task.isCancelled else { missed = true; return }
        met(page.items)
        let have = gone.union(items.map(\.id)), new = page.items.filter { !have.contains($0.id) }
        items += new; next = page.next
        await kept.ask(new.compactMap(\.kept.first))
    }
    /// The person stopped it (`KeptFiles.stop`): nothing went wrong.
    @ObservationIgnored private var halted: Set<String> = []
    func stopped(_ item: LibraryItem) -> Bool { halted.remove(Self.key(item)) != nil }
    func stop(_ item: LibraryItem) { halted.insert(Self.key(item)); kept.stop(Self.key(item)) }
    func open(_ item: LibraryItem) async -> URL? { await kept.fetch(Self.key(item), kept: !item.kept.isEmpty, name: item.name, at: .library(id: item.id)) }
    /// What it is told by, as on a message's card: the library's id for one it keeps.
    static func key(_ item: LibraryItem) -> String { item.kept.first ?? item.id }
    func delete(_ item: LibraryItem) async {
        errorText = nil
        do {
            try await client.removeFromLibrary(item.kept)
            for id in item.kept { kept.stop(id); FetchedFiles.drop(id) }
            gone.insert(item.id)
            items.removeAll { $0.id == item.id }
            if let said = try? await client.librarySpace() { space = said }
        } catch { errorText = (error as? EnvironmentRefused)?.words ?? phoneText("It wasn't deleted. Try again.") }
    }

    /// It can't be had now: only on an environment that is off, and not on this phone.
    func away(_ item: LibraryItem) -> Bool { item.off && item.kept.first.map(kept.here.contains) != true }
    /// The line under its name.
    func line(_ item: LibraryItem) -> String {
        let key = Self.key(item)
        if kept.coming[key] != nil || kept.refused[key] != nil, let said = kept.line(key, kept: !item.kept.isEmpty, size: item.size) { return said }
        // The main environment's name stands once, under the list.
        let main = space.map { $0.on.lowercased() == item.on.lowercased() } == true
        let place = item.kept.first.map(kept.here.contains) == true ? phoneText("On this phone") : item.off ? phoneText("On {0}, which is off", item.on) : main ? nil : phoneText("On {0}", item.on)
        return [item.attached ? phoneText("Sent by you") : item.own ? phoneText("Yours") : item.of, place, item.size.map(KeptFiles.words)].compactMap { $0 }.joined(separator: " · ")
    }
    var foot: String? {
        space.map { s in
            phoneText("{0} kept on {1}.", KeptFiles.words(s.bytes), s.on) + (s.waiting == 0 ? "" : s.waiting == 1 ? phoneText(" 1 file is still being copied there.") : phoneText(" {0} files are still being copied there.", s.waiting))
        }
    }
    static func icon(_ kind: String) -> MossIcon {
        switch kind {
        case "page": .globe
        case "sheet": .table
        case "slides": .slides
        case "picture": .image
        case "video": .video
        case "sound": .music
        default: .file
        }
    }
}

/// How far a file is that is on its way, with the mark that stops it.
struct FetchRing: View {
    let coming: Fetches.Coming
    private var part: Double { coming.size.map { $0 == 0 ? 1 : Double(coming.got) / Double($0) } ?? 0 }
    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.15), lineWidth: 2)
            Circle().trim(from: 0, to: max(0.03, part)).stroke(Color.primary, style: StrokeStyle(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
            RoundedRectangle(cornerRadius: 1.5).fill(Color.primary).frame(width: 8, height: 8)
        }
        .frame(width: 23, height: 23).accessibilityHidden(true)
    }
}

/// Before a very large file comes over mobile data, the person is asked once.
struct AsksBeforeLarge: ViewModifier {
    let kept: KeptFiles?
    /// Not while something of its own covers the page and asks there.
    var here = true
    var onNo: () -> Void = {}
    func body(content: Content) -> some View {
        content.alert("Get it on mobile data?", isPresented: Binding(get: { here && kept?.asks != nil }, set: { _ in }), presenting: kept?.asks) { _ in
            Button("Get it") { kept?.decide(true) }
            Button("Not now", role: .cancel) { onNo(); kept?.decide(false) }
        } message: { Text(phoneText("{0} is {1}.", $0.name, KeptFiles.words($0.size))) }
    }
}
