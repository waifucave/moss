import SwiftUI
import QuickLook
import UniformTypeIdentifiers

enum CodePanel: String, Identifiable {
    case changes = "Changes", files = "Files", options = "Options"
    var id: String { rawValue }
}

struct CodePanelSheet: View {
    let panel: CodePanel
    let session: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                switch panel {
                case .changes: SessionChangesList(session: session)
                case .files: SessionFolder(session: session, path: "")
                case .options: SessionOptionsList(session: session)
                }
            }
            .navigationTitle(phoneText(panel.rawValue))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(.primary)
    }
}

private struct SessionChangesList: View {
    let session: String
    @Environment(SessionsListModel.self) private var model
    @State private var response: SessionChanges?
    @State private var failed = false

    var body: some View {
        Group {
            if let response {
                if response.files.isEmpty {
                    ContentUnavailableView { Label(response.notice ?? phoneText("No changes"), moss: .copy, size: 48) }
                } else {
                    List {
                        if let notice = response.notice { Text(phoneText(notice)).foregroundStyle(Theme.subtle) }
                        ForEach(response.files) { file in
                            NavigationLink {
                                SessionPatch(file: file)
                            } label: {
                                Label {
                                    VStack(alignment: .leading) {
                                        Text(file.path).fadesWhenLong(wrapLines: 2)
                                        Text("\(phoneText(file.status.capitalized))   +\(file.added)  −\(file.removed)")
                                            .font(.caption.monospacedDigit()).foregroundStyle(Theme.subtle)
                                    }
                                } icon: { MossGlyph(AttachmentSymbol.forName(file.path)) }
                            }
                            .accessibilityLabel(file.path)
                            .accessibilityValue(phoneText("{0}, {1} added, {2} removed", file.status, file.added, file.removed))
                            .accessibilityIdentifier("changed-file")
                        }
                    }
                }
            } else if failed {
                ContentUnavailableView { Label(phoneText("Couldn’t load changes"), moss: .warning, size: 48) }
            } else { ProgressView("Loading changes") }
        }
        .task {
            guard response == nil else { return }
            do { response = try await model.changes(session: session) }
            catch { failed = !Task.isCancelled }
        }
    }
}

/// The session's own switches. What the environment says after a press is what shows.
private struct SessionOptionsList: View {
    let session: String
    @Environment(SessionsListModel.self) private var model
    @State private var options: SessionOptions?
    @State private var failed = false
    @State private var refused = false

    private func set(_ change: SessionOption) {
        Task {
            do { try await model.setOption(session: session, change) } catch { refused = true }
            if let now = try? await model.options(session: session) { options = now }
        }
    }

    var body: some View {
        Group {
            if let options {
                List {
                    Section {
                        Toggle("Keep awake", isOn: Binding(get: { options.awake }, set: { set(.awake($0)) }))
                            .tint(Theme.switchTint)
                            .accessibilityIdentifier("session-awake")
                    } footer: {
                        Text("The environment doesn’t go to sleep until you archive this session or turn this off.")
                    }
                    if !options.connectors.isEmpty {
                        Section("Connectors") {
                            ForEach(options.connectors) { item in
                                Toggle(item.name, isOn: Binding(get: { item.on }, set: { set(.connector(item.id, $0)) }))
                                    .tint(Theme.switchTint)
                                    .accessibilityIdentifier("connector-" + item.id)
                            }
                        }
                    }
                }
            } else if failed {
                ContentUnavailableView { Label(phoneText("Couldn’t load the options"), moss: .warning, size: 48) }
            } else { ProgressView("Loading options") }
        }
        .task {
            do { options = try await model.options(session: session) }
            catch { failed = !Task.isCancelled }
        }
        .alert("Couldn’t change this", isPresented: $refused) { Button("OK") {} }
    }
}

private struct SessionPatch: View {
    let file: SessionChanges.File

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                if let from = file.from { Text(phoneText("From {0}", from)).foregroundStyle(Theme.subtle) }
                if let hunks = file.hunks, !hunks.isEmpty {
                    ForEach(hunks.indices, id: \.self) { i in
                        let hunk = hunks[i]
                        Text(hunk.header).foregroundStyle(Theme.subtle).padding(.vertical, 8)
                        ForEach(hunk.lines.indices, id: \.self) { n in
                            let line = hunk.lines[n]
                            let mark = line.kind == "add" ? "+" : line.kind == "del" ? "−" : " "
                            Text(verbatim: mark + " " + line.text)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(line.kind == "add" ? Color.green.opacity(0.13) : line.kind == "del" ? Color.red.opacity(0.13) : .clear)
                        }
                    }
                } else {
                    Text(file.binary == true ? phoneText("Binary file") : file.tooLarge == true ? phoneText("Too large to compare") : phoneText("No line changes"))
                }
            }.font(.callout.monospaced()).textSelection(.enabled).padding()
        }
        .navigationTitle((file.path as NSString).lastPathComponent)
    }
}

/// Quick Look needs a file URL. Drop the protected copy even if the whole host is dismissed.
private final class PreviewDirectory {
    let url: URL
    init(_ url: URL) { self.url = url }
    deinit { try? FileManager.default.removeItem(at: url) }
}

private struct SessionFolder: View {
    let session: String
    let path: String
    @Environment(SessionsListModel.self) private var model
    @State private var entries: [SessionFilePage.Entry]?
    @State private var next: Int?
    @State private var loading = false
    @State private var failed = false
    @State private var preview: URL?
    @State private var failureMessage = phoneText("Couldn’t open this item")
    @State private var directory: PreviewDirectory?
    @State private var selection: String?

    var body: some View {
        Group {
            if let entries {
                List {
                    ForEach(entries) { item in
                        let child = path.isEmpty ? item.name : path + "/" + item.name
                        if item.folder {
                            NavigationLink {
                                SessionFolder(session: session, path: child).navigationTitle(item.name)
                            } label: { FadingLabel(item.name, moss: .folder, wrapLines: 1) }
                        } else {
                            Button { selection = item.name } label: {
                                FadingLabel(item.name, moss: AttachmentSymbol.forName(item.name), wrapLines: 1)
                            }
                        }
                    }
                    if let next { Button("Show more") { Task { await load(next) } }.disabled(loading) }
                }
                .overlay {
                    if loading { ProgressView() }
                    else if entries.isEmpty { ContentUnavailableView { Label(phoneText("Empty folder"), moss: .folder, size: 48) } }
                }
                .disabled(loading)
            } else if failed {
                ContentUnavailableView { Label(phoneText("Couldn’t open folder"), moss: .folderHelp, size: 48) }
            } else { ProgressView("Loading files") }
        }
        .task { if entries == nil { await load(0) } }
        .task(id: selection) {
            guard let selection else { return }
            await open(selection)
            self.selection = nil
        }
        .quickLookPreview($preview)
        .onChange(of: preview) { _, value in if value == nil { clear() } }
        .onDisappear { if preview == nil { clear() } }
        .alert(failureMessage, isPresented: $failed) { Button("OK") {} }
    }

    private func clear() {
        directory = nil
    }

    private func load(_ offset: Int) async {
        loading = true
        defer { loading = false }
        do {
            let page = try await model.files(session: session, path: path, offset: offset)
            guard let rows = page.entries else { throw SessionPanelUnavailable() }
            var seen = Set((entries ?? []).map(\.name))
            entries = (entries ?? []) + rows.filter { seen.insert($0.name).inserted }
            next = page.next
        } catch { failed = !Task.isCancelled }
    }

    private func open(_ name: String) async {
        loading = true
        failureMessage = phoneText("Couldn’t open this item")
        defer { loading = false }
        do {
            guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0") else { throw SessionPanelUnavailable() }
            let child = path.isEmpty ? name : path + "/" + name
            var data = Data()
            var modified: Int64?
            var size: Int?
            while true {
                try Task.checkCancellation()
                let page = try await model.files(session: session, path: child, offset: data.count)
                if let size = page.size, size > 32 * 1024 * 1024 {
                    failureMessage = phoneText("Preview is limited to 32 MB")
                    throw SessionPanelUnavailable()
                }
                guard let bytes = page.data, let total = page.size, total >= data.count,
                      let stamp = page.modified, size == nil || size == total, modified == nil || modified == stamp,
                      bytes.count <= total - data.count else { throw SessionPanelUnavailable() }
                size = total
                modified = stamp
                data.append(bytes)
                if page.next == nil { break }
                guard !bytes.isEmpty, page.next == data.count else { throw SessionPanelUnavailable() }
            }
            try Task.checkCancellation()
            guard data.count == size else { throw SessionPanelUnavailable() }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
            directory = PreviewDirectory(dir)
            let type = UTType(filenameExtension: (name as NSString).pathExtension)
            let media = type?.conforms(to: .image) == true || type?.conforms(to: .pdf) == true
            let supported = await Task.detached(priority: .userInitiated) { [data] in
                media || (!data.contains(0) && String(data: data, encoding: .utf8) != nil)
            }.value
            guard supported else {
                failureMessage = phoneText("Preview supports text, images and PDFs")
                throw SessionPanelUnavailable()
            }
            let displayName = media || name.lowercased().hasSuffix(".txt") ? name : String(name.prefix(56)) + ".txt"
            let url = dir.appendingPathComponent(displayName)
            try Task.checkCancellation()
            try await Task.detached(priority: .userInitiated) { [data] in
                try data.write(to: url, options: [.atomic, .completeFileProtection])
            }.value
            try Task.checkCancellation()
            preview = url
        } catch {
            clear()
            failed = !Task.isCancelled
        }
    }
}
