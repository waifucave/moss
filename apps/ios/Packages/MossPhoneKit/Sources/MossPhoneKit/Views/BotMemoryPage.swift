import SwiftUI

/// What a bot remembers, in its settings: its files as rows of a card, each opening to its text in place. Read only.
struct BotMemoryPage: View {
    let bot: String, name: String
    let client: any EngineClient
    @State private var files: [BotMemoryFile]?
    @State private var open: Set<String> = []
    var body: some View {
        Group {
            if let files, !files.isEmpty {
                CardList {
                    Section {
                        ForEach(files) { file in
                            let on = open.contains(file.id)
                            Button { withAnimation(.smooth(duration: 0.25)) { if on { open.remove(file.id) } else { open.insert(file.id) } } } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 8) {
                                        Text(verbatim: file.name).frame(maxWidth: .infinity, alignment: .leading)
                                        Text(Date(timeIntervalSince1970: Double(file.at) / 1000).formatted(.dateTime.day().month(.abbreviated))).font(.subheadline).foregroundStyle(Theme.subtle)
                                        MossGlyph(.chevronDown, size: 16).foregroundStyle(Theme.subtle).rotationEffect(.degrees(on ? 180 : 0))
                                    }
                                    if on { Text(verbatim: file.text).font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.leading).padding(.bottom, 6) }
                                }
                                .foregroundStyle(Color.primary).contentShape(.rect)
                            }
                            .buttonStyle(.plain).accessibilityIdentifier("memory-file")
                        }
                    } footer: { Text("\(name) keeps this itself. Tell it in the chat what to forget or change.").foregroundStyle(Theme.subtle).cardNote() }
                }
                .contentMargins(.top, 12, for: .scrollContent)
            } else if files != nil { EmptyLine("What \(name) remembers about you and your work shows up here.").frame(maxHeight: .infinity) }
            else { Color.clear }
        }
        .task(id: bot) { files = (try? await client.memory(bot: bot)) ?? [] }
    }
}

/// What a bot is looking at now, or the line that says when something will be here.
struct BotScreenPage: View {
    let bot: Bot
    let client: any EngineClient
    /// It is a coding session's, in the bot's place.
    var session = false
    var strip = false
    /// It has the window: the picture runs from edge to edge, and what it shows is told in the strip's head.
    var full = false
    var onNow: ((BotScreenNow?) -> Void)?
    @State private var now: BotScreenNow?
    @State private var read = false
    @State private var taken: ScreenWatchModel?
    var body: some View {
        Group {
            if let now, let image = Data(base64Encoded: now.picture).flatMap(UIImage.init(data:)) {
                if full {
                    ScrollView { Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity) }
                        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize).ignoresSafeArea(edges: .bottom)
                        .accessibilityLabel(Text(verbatim: "\(bot.name)'s screen: \(now.title)"))
                } else { ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        Image(uiImage: image).resizable().scaledToFit()
                            .clipShape(.rect(cornerRadius: 12, style: .continuous)).cardRim(12)
                        HStack(spacing: 12) {
                            Text(verbatim: now.title).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: 2).frame(maxWidth: .infinity, alignment: .leading)
                            // What it works the screen with.
                            Image("opensky", bundle: .module).resizable().scaledToFit().frame(width: strip ? 24 : 28, height: strip ? 24 : 28).accessibilityLabel("OpenSky")
                        }
                        .padding(.top, 12).padding(.horizontal, 4)
                        // In the iPad's sidebar it stays under the picture.
                        if strip, let display = now.display { takeOver(display).padding(.top, 18) }
                    }
                    .frame(maxWidth: strip ? .infinity : ReadingColumn.width, alignment: .leading).frame(maxWidth: .infinity)
                    .padding(.leading, strip ? 0 : CardList<EmptyView>.margin).padding(.trailing, strip ? 8 : CardList<EmptyView>.margin).padding(.top, 10)
                } }
            } else if read {
                let line = "When \(bot.name) uses a tool that shows its work, like the browser, you can watch it here."
                if strip { SideNone(more: line) } else { EmptyLine(line).frame(maxHeight: .infinity) }
            } else { Color.clear }
        }
        .background(strip ? Color.clear : Color.cardsPage)
        // Where the message box stands on the chat's page, and as large.
        .safeAreaBar(edge: .bottom, spacing: 0) {
            if let display = now?.display, !strip { PhoneBar { takeOver(display).padding(.horizontal, 22).padding(.vertical, 8) } }
        }
        // Pictures one after the other while it is looked at; the stream begins once the person takes over.
        .task(id: bot.id) {
            repeat {
                now = (session ? try? await client.screenNow(session: bot.id) : try? await client.screenNow(bot: bot.id)) ?? nil; read = true; onNow?(now)
                try? await Task.sleep(for: .seconds(0.8))
            } while now != nil && !Task.isCancelled
        }
        .fullScreenCover(item: $taken) { m in
            NavigationStack { ScreenWatchScreen(model: m, computerName: bot.name, displays: [m.display], watch: { ScreenWatchModel(display: $0, client: client) }, done: "Give back") }
        }
    }

    private func takeOver(_ display: ComputerDisplay) -> some View {
        Button { taken = ScreenWatchModel(display: display, client: client) } label: {
            Text("Take over").foregroundStyle(Color(uiColor: .systemBackground)).frame(maxWidth: .infinity, minHeight: 46).contentShape(.capsule)
        }
        // White glass with black words; on a light page the other way round, where white would not be seen.
        .buttonStyle(.plain).glassEffect(.regular.tint(Color.primary.opacity(0.92)).interactive(), in: .capsule).accessibilityIdentifier("screen-take-over")
    }
}
