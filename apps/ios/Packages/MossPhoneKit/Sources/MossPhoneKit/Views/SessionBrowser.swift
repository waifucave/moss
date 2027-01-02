import SwiftUI

public struct ServedPages: Decodable, Sendable {
    struct Server: Decodable, Sendable { let url, computer, title: String; let inside: Bool? }
    let servers: [Server]
    let notice: String?
}

struct SessionBrowser: View {
    let board: WorkBoard
    let row: SessionRow
    @State private var address = ""
    /// The keyboard goes once the page is asked for.
    @FocusState private var writing: Bool
    @State private var page: TabWatchModel?
    @State private var servers: ServedPages?
    @State private var tabs: [ViewableTab] = []
    @State private var failed = false
    @State private var why: String?
    @State private var busy = false
    @State private var there: String?

    static func webAddress(_ raw: String) -> String? {
        let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !line.isEmpty, line.utf16.count <= 8192, Sealed.visible(line) == line,
              let url = URL(string: line), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              url.host?.isEmpty == false else { return nil }
        return line
    }

    var body: some View {
        List {
            Section(phoneText("On {0}", row.computer)) {
                TextField("https://", text: $address).keyboardType(.URL).autocorrectionDisabled().textInputAutocapitalization(.never)
                    .submitLabel(.go).onSubmit { go(address) }.accessibilityIdentifier("browser-address").focused($writing)
                Button("Open in session") { go(address) }.disabled(Self.webAddress(address) == nil || busy)
                if busy { ProgressView() }
            }
            if !tabs.isEmpty {
                Section("Open tabs") {
                    ForEach(tabs) { tab in
                        Button { watch(tab) } label: { Label(Sealed.visible(tab.name), moss: .globe).fadesWhenLong().frame(minHeight: 44) }
                    }
                }
            }
            if let servers {
                if let notice = servers.notice { Text(Sealed.visible(notice)).font(.footnote) }
                if !servers.servers.isEmpty {
                    Section("Development servers") {
                        ForEach(servers.servers.indices, id: \.self) { i in
                            let server = servers.servers[i]
                            Button { go(server.url) } label: {
                                VStack(alignment: .leading) {
                                    Text(Sealed.visible(server.title)).fadesWhenLong()
                                    Text(Sealed.visible(server.url)).font(.footnote.monospaced()).foregroundStyle(Theme.subtle)
                                    if server.inside == true { Text("Only the session can reach this address.").font(.footnote) }
                                }.frame(minHeight: 44)
                            }.disabled(busy || server.inside == true || Self.webAddress(server.url) == nil)
                        }
                    }
                }
            }
        }
        .task {
            if let page = board.suggestedPage { address = page; board.suggestedPage = nil }
            await load()
        }.refreshable { await load() }
        .navigationTitle("Browser").navigationBarTitleDisplayMode(.inline)
        .sheet(item: $page, onDismiss: { Task { await load() } }) { tab in
            // What was pointed at is in the message: the panel over it goes too.
            NavigationStack { TabWatchScreen(model: tab, added: { page = nil; board.showing = nil }) }
        }
        .alert("Couldn’t open this page", isPresented: $failed) { Button("OK") {} } message: { if let why { Text(verbatim: Sealed.visible(why)) } }
    }

    private func load() async {
        let linked = await board.client.hosts().first(where: \.isActive)?.name
        there = linked == row.computer ? nil : row.computer
        tabs = (try? await board.client.watchableTabs(on: there))?.filter { $0.owner == .session(row.id) } ?? []
        servers = try? await board.client.servers(row.id)
    }
    private func watch(_ tab: ViewableTab) { page = board.conversation?.watchModel(of: tab, on: there) ?? TabWatchModel(tab: tab, client: board.client, on: there) }
    private func go(_ address: String) {
        guard !busy, let url = Self.webAddress(address) else { return }
        busy = true; writing = false
        Task {
            defer { busy = false }
            do {
                let tab = try await board.client.openPage(row.id, url: url)
                let linked = await board.client.hosts().first(where: \.isActive)?.name
                there = linked == row.computer ? nil : row.computer
                watch(tab)
                await board.conversation?.refreshBrowser()
            } catch { why = (error as? EnvironmentRefused)?.words; failed = true }
        }
    }
}
