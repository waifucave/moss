import SwiftUI

/// What a bot remembers, in its settings: its files as rows of a card, each opening to its text in place. Read only.
struct BotMemoryPage: View {
    let bot: String, name: String
    let client: any EngineClient
    @State private var files: [BotMemoryFile]?
    @State private var open: Set<String> = []
    @State private var texts: [String: String] = [:]
    @State private var failed = false
    var body: some View {
        Group {
            if let files, !files.isEmpty {
                CardList {
                    Section {
                        ForEach(files) { file in
                            let on = open.contains(file.id)
                            Button { press(file) } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 8) {
                                        Text(verbatim: file.name).frame(maxWidth: .infinity, alignment: .leading)
                                        Text(Date(timeIntervalSince1970: Double(file.at) / 1000).formatted(.dateTime.day().month(.abbreviated))).font(.subheadline).foregroundStyle(Theme.subtle)
                                        MossGlyph(.chevronDown, size: 16).foregroundStyle(Theme.subtle).rotationEffect(.degrees(on ? 180 : 0))
                                    }
                                    if on { Text(verbatim: texts[file.id] ?? "").font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.leading).padding(.bottom, 6) }
                                }
                                .foregroundStyle(Color.primary).contentShape(.rect)
                            }
                            .buttonStyle(.plain).accessibilityIdentifier("memory-file")
                        }
                    } footer: { Text(phoneText("{0} keeps this itself. Tell it in the chat what to forget or change.", name)).foregroundStyle(Theme.subtle).cardNote() }
                }
                .contentMargins(.top, 12, for: .scrollContent)
            } else if files != nil { EmptyLine(failed ? phoneText("Your environment can’t be reached right now.") : phoneText("What {0} remembers about you and your work shows up here.", name)).frame(maxHeight: .infinity) }
            else { Color.clear }
        }
        .task(id: bot) {
            do { files = try await client.memory(bot: bot); failed = false } catch { files = []; failed = true }
        }
    }
    /// Opened, its words are read; it opens once they are there.
    private func press(_ file: BotMemoryFile) {
        if open.contains(file.id) { withAnimation(.smooth(duration: 0.25)) { _ = open.remove(file.id) }; return }
        Task {
            let words = (try? await client.memoryText(bot: bot, path: file.path)) ?? phoneText("It can’t be read right now.")
            texts[file.id] = words
            withAnimation(.smooth(duration: 0.25)) { _ = open.insert(file.id) }
        }
    }
}

/// What a bot is looking at now: the tab it works in, live, as a phone may watch it (`browser.watchable`, `browser.stream`), or the line that says
/// when something will be here.
struct BotScreenPage: View {
    let bot: Bot
    let client: any EngineClient
    var strip = false
    /// It has the window: the picture runs from edge to edge, and what it shows is told in the strip's head.
    var full = false
    var onLooks: ((Looks?) -> Void)?
    /// What stands on it, in the head's words.
    struct Looks: Equatable { let title, address: String }
    @State private var now: BotScreenNow?
    @State private var read = false
    @State private var watched: TabWatchModel?
    var body: some View {
        Group {
            if let watched {
                ScrollView {
                    TabWatchScreen(model: watched, within: true, filled: full).id(ObjectIdentifier(watched))
                        .frame(maxWidth: strip ? .infinity : ReadingColumn.width).frame(maxWidth: .infinity).padding(.top, full ? 0 : 2)
                }
                .scrollIndicators(full ? .hidden : .automatic)
            } else if let now, let image = Data(base64Encoded: now.picture).flatMap(UIImage.init(data:)) {
                if full {
                    ScrollView { Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity) }
                        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize).ignoresSafeArea(edges: .bottom)
                        .accessibilityLabel(Text(verbatim: phoneText("{0}'s screen: {1}", bot.name, now.title)))
                } else { ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        Image(uiImage: image).resizable().scaledToFit()
                            .clipShape(.rect(cornerRadius: strip ? 18 : 24, style: .continuous)).cardRim(strip ? 18 : 24)
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(verbatim: now.title).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: 2).frame(maxWidth: .infinity, alignment: .leading)
                            HStack(spacing: 6) { Circle().fill(.green).frame(width: 7, height: 7); Text("Live").font(.footnote) }.fixedSize()
                        }
                        .padding(.top, 12).padding(.horizontal, 4)
                        Text(verbatim: phoneText("Browser · {0}", now.address)).font(.footnote).foregroundStyle(Theme.subtle).padding(.top, 2).padding(.horizontal, 4)
                    }
                    .frame(maxWidth: strip ? .infinity : ReadingColumn.width, alignment: .leading).frame(maxWidth: .infinity)
                    .padding(.leading, strip ? 0 : CardList<EmptyView>.margin).padding(.trailing, strip ? 8 : CardList<EmptyView>.margin).padding(.top, 10)
                } }
            } else if read {
                let line = phoneText("When {0} uses a tool that shows its work, like the browser, you can watch it here.", bot.name)
                if strip { SideNone(more: line) } else { EmptyLine(line).frame(maxHeight: .infinity) }
            } else { Color.clear }
        }
        .background(strip ? Color.clear : Color.cardsPage)
        .task(id: bot.id) {
            now = (try? await client.screenNow(bot: bot.id)) ?? nil
            // Looked at again while the page is open: the bot may begin or end with a tab.
            while !Task.isCancelled {
                let found = await ConversationModel.browserTab(of: .bot(bot), client: client)
                guard !Task.isCancelled else { return }
                if found?.tab.id != watched?.tab.id { watched = found.map { TabWatchModel(tab: $0.tab, client: client, on: $0.on) } }
                read = true
                onLooks?(found.map { Looks(title: $0.tab.name, address: URL(string: $0.tab.url)?.host ?? "") } ?? now.map { Looks(title: $0.title, address: $0.address) })
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }
}
