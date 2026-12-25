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
    var strip = false
    /// It has the window: the picture runs from edge to edge, and what it shows is told in the strip's head.
    var full = false
    var onNow: ((BotScreenNow?) -> Void)?
    @State private var now: BotScreenNow?
    @State private var read = false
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
                            .clipShape(.rect(cornerRadius: strip ? 18 : 24, style: .continuous)).cardRim(strip ? 18 : 24)
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(verbatim: now.title).font(strip ? .subheadline : .body).fadesWhenLong(wrapLines: 2).frame(maxWidth: .infinity, alignment: .leading)
                            HStack(spacing: 6) { Circle().fill(.green).frame(width: 7, height: 7); Text("Live").font(.footnote) }.fixedSize()
                        }
                        .padding(.top, 12).padding(.horizontal, 4)
                        Text(verbatim: "Browser · \(now.address)").font(.footnote).foregroundStyle(Theme.subtle).padding(.top, 2).padding(.horizontal, 4)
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
        .task(id: bot.id) { now = (try? await client.screenNow(bot: bot.id)) ?? nil; read = true; onNow?(now) }
    }
}
