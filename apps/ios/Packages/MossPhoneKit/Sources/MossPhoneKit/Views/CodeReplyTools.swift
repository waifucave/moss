import SwiftUI
import UniformTypeIdentifiers

public struct ToolPictures: Decodable, Sendable {
    struct Picture: Identifiable, Decodable, Sendable {
        let n: Int
        let name: String
        let preview: Data
        var id: Int { n }
    }
    let items: [Picture]
}

struct LookedAt: View {
    let board: WorkBoard
    let call: String
    let after: Int64
    @Environment(\.scenePhase) private var scene
    @State private var found: ToolPictures?
    @State private var selected: ToolPictures.Picture?
    var body: some View {
        VStack(spacing: 0) {
            if let found, !found.items.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(found.items) { item in
                            if let image = checked(item) {
                                Button { selected = item } label: {
                                    Image(uiImage: image).resizable().scaledToFit().frame(width: 92, height: 72)
                                        .clipShape(.rect(cornerRadius: 10))
                                }.buttonStyle(.plain).accessibilityLabel(Sealed.visible(item.name))
                            }
                        }
                    }
                }
            } else { Color.clear.frame(height: 0) }
        }
        .task(id: scene == .active ? call : nil) {
            guard scene == .active else { found = nil; return }
            let got = try? await board.client.toolPictures(board.id, call: call, after: after)
            if !Task.isCancelled { found = got }
        }
        .sheet(item: $selected) { item in
            NavigationStack {
                if let image = checked(item) {
                    Image(uiImage: image).resizable().scaledToFit()
                        .navigationTitle(Sealed.visible(item.name)).navigationBarTitleDisplayMode(.inline)
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { selected = nil } } }
                }
            }.tint(.primary)
        }
    }
    private func checked(_ item: ToolPictures.Picture) -> UIImage? {
        guard item.preview.starts(with: [0xff, 0xd8]), let image = UIImage(data: item.preview),
              image.size.width <= 2048, image.size.height <= 2048 else { return nil }
        return image
    }
}

struct NextMessageChoices: View {
    let model: ConversationModel
    let board: WorkBoard
    let row: SessionRow
    let choose: (String) -> Void
    @State private var choices: [String] = []
    private struct Key: Hashable { let id: String; let at: Int64; let settings: Int }
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(choices.indices, id: \.self) { i in
                    Button { if model.draft.isEmpty { choose(choices[i]) } } label: {
                        Text(verbatim: choices[i]).font(.subheadline).padding(.horizontal, 14)
                            .frame(minHeight: 44).background(.quaternary, in: .capsule)
                    }.buttonStyle(.plain)
                }
            }
        }
        .scrollIndicators(.hidden)
        .frame(height: choices.isEmpty ? 0 : nil)
        .task(id: Key(id: row.id, at: row.updatedAt, settings: model.settingsRevision)) {
            choices = []
            let got = try? await board.client.nextMessages(row.id)
            guard !Task.isCancelled else { return }
            choices = (got ?? []).prefix(3).filter { !$0.isEmpty && $0.utf16.count <= 80 && Sealed.visible($0) == $0 }
        }
    }
}

/// A text-only export. It is built in memory and leaves the app through a system action chosen by the person.
struct SessionDocument: FileDocument, Transferable {
    let text: String
    static var kind: UTType { UTType(filenameExtension: "md") ?? .plainText }
    static var readableContentTypes: [UTType] { [kind] }
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: kind) { (item: SessionDocument) in Data(item.text.utf8) }
            .suggestedFileName("Session.md")
    }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: Data(text.utf8)) }

    init(row: SessionRow, messages: [ChatMessage]) {
        func label(_ raw: String) -> String {
            Sealed.visible(raw).split(whereSeparator: \.isWhitespace).joined(separator: " ")
                .replacingOccurrences(of: #"([\\\x60*_\[\]<>])"#, with: #"\\$1"#, options: .regularExpression)
        }
        let date = ISO8601DateFormatter()
        var lines = ["# " + label(row.title ?? row.untitled), "- Environment: " + label(row.computer)]
        if let branch = row.branch { lines.append("- Branch: " + label(branch)) }
        if let root = row.root?.split(separator: "/").last { lines.append("- Folder: " + label(String(root))) }
        if let model = row.model { lines.append("- Model: " + label(model)) }
        for m in workRows(messages, style: "all") where !m.takenBack && m.delivery != .takenBack && !m.forBot && !m.coming {
            if let step = m.step {
                lines.append("- " + label(step.words) + (step.failed == true && !step.command ? " (failed)" : ""))
                continue
            }
            guard [.user, .bot, .agent].contains(m.role), m.thinking == nil, m.proposal == nil, m.approval == nil else { continue }
            let speaker = m.role == .user ? phoneText("You") : label(m.title ?? row.backend ?? phoneText("Agent"))
            lines.append("\n## " + speaker + " · " + date.string(from: Date(timeIntervalSince1970: Double(m.at) / 1000)))
            if !m.text.isEmpty { lines.append("\n" + Sealed.visible(m.text)) }
            let files = m.files.map(\.name) + [m.file?.name].compactMap { $0 }
            if !files.isEmpty {
                let names = files.compactMap { $0.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last }.map { label(String($0)) }
                lines.append("\nAttached: " + names.joined(separator: ", "))
            }
            if case .notDelivered = m.delivery { lines.append("\nThis message wasn’t delivered.") }
        }
        text = lines.joined(separator: "\n") + "\n"
    }
}

struct SessionExport: View {
    let board: WorkBoard
    let row: SessionRow
    @State private var document: SessionDocument?
    @State private var saving = false
    @State private var failed = false
    var body: some View {
        List {
            Section {
                if let document {
                    Button(phoneText("Save to Files"), moss: .save) { saving = true }
                    ShareLink(item: document, preview: SharePreview("Session.md")) { Label(phoneText("Share"), moss: .share) }
                } else if !failed { ProgressView("Reading the conversation") }
                if failed { Text("Couldn’t export the session.") }
            } footer: {
                Text("The Markdown file includes messages, step titles and attachment names. It leaves out reasoning, command output and the files themselves.")
            }
        }.navigationTitle("Export session").navigationBarTitleDisplayMode(.inline)
        .fileExporter(isPresented: $saving, document: document, contentType: SessionDocument.kind, defaultFilename: "Session.md") { result in
            if case .failure = result { failed = true }
        }
        .task {
            do {
                let messages = try await board.client.exportMessages(row.id)
                try Task.checkCancellation()
                document = SessionDocument(row: row, messages: messages)
            } catch { failed = !Task.isCancelled }
        }
    }
}

struct CodeCommandEntry: View {
    let model: ConversationModel
    let form: CodeCommandForm
    @State private var words = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(form.hint, text: $words, axis: .vertical)
                        .lineLimit(1...8).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Text(verbatim: form.hint) }
                if let problem = model.commandProblem { Text(verbatim: problem) }
            }
            .navigationTitle("/" + form.id).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Run") { Task { await model.runPlugin(form.id, words: words) } }
                }
            }
            .disabled(model.runningPlugin)
        }.tint(.primary).presentationDetents([.medium, .large]).interactiveDismissDisabled(model.runningPlugin || !words.isEmpty)
    }
}

struct CodeCommandResponse: View {
    let model: ConversationModel
    var body: some View {
        HStack {
            if model.runningPlugin { ProgressView("Running command") }
            else if let result = model.commandResult {
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(verbatim: result).font(.footnote).textSelection(.enabled)
                }
                Button { model.commandResult = nil } label: { MossGlyph(.close).frame(width: 44, height: 44) }
                    .accessibilityLabel("Dismiss")
            }
        }.padding(.horizontal, 20)
    }
}

struct CodeCommands: View {
    let board: WorkBoard
    @State private var search = ""
    var body: some View {
        List {
            if let model = board.conversation {
                ForEach(model.commands.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.about.localizedCaseInsensitiveContains(search) }) { row in
                    Button {
                        guard model.draft.isEmpty else { return }
                        model.draft = "/\(row.name) "
                        board.showing = nil
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: "/" + row.name).font(.body.monospaced())
                            Text(row.off ?? row.about).font(.footnote).foregroundStyle(Theme.subtle)
                        }.frame(minHeight: 44)
                    }.disabled(row.off != nil || !model.draft.isEmpty)
                }
                if !model.draft.isEmpty { Text("Finish your draft to put a command in the message box.") }
            }
        }
        .navigationTitle("Commands").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: phoneText("Find a command"))
    }
}
