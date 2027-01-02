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
        .modifier(LeavesForCard())
    }
}

struct SessionChangesList: View {
    @Environment(\.demoExamples) private var examples
    let session: String
    @Environment(SessionsListModel.self) private var model
    @State private var response: SessionChanges?
    @State private var failed = false
    @State private var base: String?
    @State private var target: String?
    @State private var revision = 0

    var body: some View {
        List {
            if let response {
                if let bases = response.bases, !bases.isEmpty {
                    Picker("Base", selection: Binding(get: { base ?? response.base ?? bases[0] }, set: { base = $0; revision += 1 })) {
                        ForEach(bases, id: \.self) { Text(Sealed.visible($0)).tag($0) }
                    }
                }
                if let targets = response.targets, !targets.isEmpty {
                    Picker("Compare with", selection: Binding(get: { target ?? response.target ?? targets[0] }, set: { target = $0; revision += 1 })) {
                        ForEach(targets, id: \.self) { Text(Sealed.visible($0).capitalized).tag($0) }
                    }
                }
                if examples == nil { RepositorySection(session: session, revision: $revision) }
                if let notice = response.notice { Text(Sealed.visible(notice)).foregroundStyle(Theme.subtle) }
                if response.files.isEmpty && response.notice == nil { Text("No changes").foregroundStyle(Theme.subtle) }
                ForEach(response.files) { file in
                    NavigationLink {
                        SessionPatch(file: file, session: session, base: base, target: target) { revision += 1 }
                    } label: {
                        Label {
                            VStack(alignment: .leading) {
                                Text(Sealed.visible(file.path)).fadesWhenLong(wrapLines: 2)
                                Text("\(phoneText(file.status.capitalized))   +\(file.added)  −\(file.removed)" + (file.seen == true ? phoneText(" · Seen") : ""))
                                    .font(.caption.monospacedDigit()).foregroundStyle(Theme.subtle)
                            }
                        } icon: { MossGlyph(AttachmentSymbol.forName(file.path)) }
                    }
                    .accessibilityLabel(Sealed.visible(file.path))
                    .accessibilityValue(phoneText("{0}, {1} added, {2} removed", file.status, file.added, file.removed) + (file.seen == true ? phoneText(", seen") : ""))
                    .accessibilityIdentifier("changed-file")
                }
            } else if failed {
                Button("Couldn’t load changes. Try again.") { revision += 1 }
            } else { ProgressView("Loading changes") }
        }
        .refreshable { revision += 1 }
        .task(id: revision) {
            failed = false
            do {
                let read: SessionChanges
                if base == nil && target == nil { read = try await model.changes(session: session) }
                else { read = try await model.repository.compare(session, base: base, target: target) }
                if !Task.isCancelled { response = read }
            } catch { if !Task.isCancelled { response = nil; base = nil; target = nil; failed = true } }
        }
    }
}

/// The session's own switches. What the environment says after a press is what shows.
struct SessionOptionsList: View {
    @Environment(\.demoExamples) private var examples
    let session: String
    @Environment(SessionsListModel.self) private var model
    @Environment(\.sessionControls) private var controls
    @Environment(\.dismiss) private var dismiss
    @State private var label = ""
    @State private var organizing = false
    @State private var options: SessionOptions?

    private func organize(_ edit: SessionEdit) {
        guard !organizing else { return }
        organizing = true
        Task {
            defer { organizing = false }
            do {
                try await model.organize(session, edit)
                await model.load()
                if case .unread = edit { dismiss(); controls?.open() }
            } catch { refusal = (error as? EnvironmentRefused)?.words; refused = true }
        }
    }
    @State private var failed = false
    @State private var refused = false
    @State private var refusal: String?

    @State private var optionsRead = 0

    private func set(_ change: SessionOption) {
        Task {
            do {
                try await model.setOption(session: session, change)
                // The change was acknowledged. A failed refresh must not put the old switch back.
                switch change {
                case .awake(let on): options?.awake = on
                case .connector(let id, let on):
                    if let index = options?.connectors.firstIndex(where: { $0.id == id }) { options?.connectors[index].on = on }
                }
            } catch {
                refusal = (error as? EnvironmentRefused)?.words
                refused = true
            }
            optionsRead += 1
            let read = optionsRead
            if let now = try? await model.options(session: session), read == optionsRead { options = now }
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
                    if let chat = model.sessions.first(where: { $0.id == session && $0.chat && $0.sideOf == nil }) {
                        SessionOrganization(row: chat, labels: model.availableLabels, label: $label, edit: organize) {
                            organize(.unread)
                        }
                        .disabled(organizing)
                        Section {
                            NavigationLink("Export session") {
                                SessionExport(client: model.pageClient, row: chat)
                            }
                        }
                    } else if examples != nil, let row = model.sessions.first(where: { $0.id == session }) {
                        // (The demo has none of the panels a session's own menu has it under.)
                        Section { NavigationLink("Export session") { SessionExport(client: model.pageClient, row: row) } }
                    }
                    if !options.connectors.isEmpty {
                        Section("Connectors") {
                            ForEach(options.connectors) { item in
                                Toggle(item.name, isOn: Binding(get: { item.on }, set: { set(.connector(item.id, $0)) }))
                                    .tint(Theme.switchTint)
                                    .accessibilityIdentifier("connector-" + item.id)
                                SessionPageLinks(item: item, session: session, client: model.pageClient)
                            }
                        }
                    }
                }
            } else if failed {
                ContentUnavailableView { Label(phoneText("Couldn’t load the options"), moss: .warning, size: 48) }
            } else { ProgressView("Loading options") }
        }
        .task {
            label = model.sessions.first { $0.id == session }?.label ?? ""
            do { options = try await model.options(session: session) }
            catch { failed = !Task.isCancelled }
        }
        .alert("Couldn’t change this", isPresented: $refused) { Button("OK") {} } message: {
            if let refusal { Text(verbatim: refusal) }
        }
    }
}

private struct SessionPatch: View {
    let file: SessionChanges.File
    let session: String
    let base, target: String?
    let changed: () -> Void
    @Environment(SessionsListModel.self) private var model
    @State private var seen: Bool?
    @State private var split = false
    @Environment(\.codeAppearance) private var codeAppearance
    @State private var updating = false
    @State private var failed = false
    @State private var why: String?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                if let from = file.from { Text(phoneText("From {0}", from)).foregroundStyle(Theme.subtle) }
                if let hunks = file.hunks, !hunks.isEmpty {
                    Picker("Compare lines", selection: $split) {
                        Text("Unified").tag(false)
                        Text("Side by side").tag(true)
                    }.pickerStyle(.segmented).padding(.bottom, 8)
                    ForEach(hunks.indices, id: \.self) { i in
                        let hunk = hunks[i]
                        if let first = hunk.lines.compactMap(\.new).first, first > 1 {
                            let last = i > 0 ? hunks[i - 1].lines.compactMap(\.new).last ?? 0 : 0
                            if first > last + 1 {
                                PatchGap(session: session, path: file.path, base: base, target: target, start: last + 1, end: first - 1)
                            }
                        }
                        Text(hunk.header).foregroundStyle(Theme.subtle).padding(.vertical, 8)
                        if split {
                            SideBySide(hunk: hunk)
                        } else {
                            ForEach(hunk.lines.indices, id: \.self) { n in
                                let line = hunk.lines[n]
                                let mark = line.kind == "add" ? "+" : line.kind == "del" ? "−" : " "
                                Text(verbatim: mark + " " + Sealed.visible(line.text))
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(line.kind == "add" ? Color.green.opacity(0.13) : line.kind == "del" ? Color.red.opacity(0.13) : .clear)
                            }
                        }
                    }
                } else {
                    Text(file.binary == true ? phoneText("Binary file") : file.tooLarge == true ? phoneText("Too large to compare") : phoneText("No line changes"))
                }
            }.font(codeAppearance?.font(.callout) ?? .callout.monospaced()).textSelection(.enabled).padding()
        }
        .navigationTitle((file.path as NSString).lastPathComponent)
        .toolbar {
            if let mark = file.mark {
                let was = seen ?? file.seen ?? false
                Button(was ? phoneText("Mark unseen") : phoneText("Mark seen")) {
                    updating = true
                    Task {
                        defer { updating = false }
                        do {
                            try await model.repository.repositoryAction(session, .seen(path: file.path, mark: mark, seen: !was))
                            seen = !was; changed()
                        } catch { why = (error as? EnvironmentRefused)?.words; failed = true }
                    }
                }.disabled(updating)
            }
            if file.status != "deleted" {
                NavigationLink {
                    let parts = file.path.split(separator: "/")
                    SessionFolder(session: session, path: parts.dropLast().joined(separator: "/"), openOnLoad: parts.last.map(String.init))
                } label: { Label(phoneText("Open file"), moss: .file) }
            }
        }
        .alert("Couldn’t mark these changes", isPresented: $failed) { Button("OK") {} } message: { if let why { Text(why) } }
    }
}

/// Pair the two runs of a replacement in order. Never pair edits across a context line.
struct PatchPair {
    let before, after: SessionChanges.Line?
    static func rows(_ lines: [SessionChanges.Line]) -> [Self] {
        var old = [SessionChanges.Line](), new = [SessionChanges.Line](), result = [Self]()
        func flush() {
            for i in 0..<max(old.count, new.count) {
                result.append(Self(before: i < old.count ? old[i] : nil, after: i < new.count ? new[i] : nil))
            }
            old.removeAll(keepingCapacity: true)
            new.removeAll(keepingCapacity: true)
        }
        for line in lines {
            switch line.kind {
            case "del": old.append(line)
            case "add": new.append(line)
            default: flush(); result.append(Self(before: line, after: line))
            }
        }
        flush()
        return result
    }
}

private struct SideBySide: View {
    let hunk: SessionChanges.Hunk
    var body: some View {
        let rows = PatchPair.rows(hunk.lines)
        ForEach(rows.indices, id: \.self) { i in
            let pair = rows[i]
            HStack(alignment: .top, spacing: 5) {
                cell(pair.before, old: true)
                Divider()
                cell(pair.after, old: false)
            }.font(.footnote.monospaced())
        }
    }
    private func cell(_ line: SessionChanges.Line?, old: Bool) -> some View {
        let mark = line?.kind == "del" ? "−" : line?.kind == "add" ? "+" : ""
        let number = old ? line?.old : line?.new
        let words = Sealed.visible(line?.text ?? "")
        return HStack(alignment: .top, spacing: 5) {
            Text(verbatim: mark + (number.map(String.init) ?? "")).foregroundStyle(Theme.subtle)
            Text(verbatim: words).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, minHeight: 18, alignment: .leading)
        .background(mark.isEmpty ? Color.clear : (old ? Color.red : Color.green).opacity(0.13))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel((old ? phoneText("Before ") : phoneText("After ")) + (number.map(String.init) ?? "") + " " + words)
        .accessibilityHidden(line == nil)
    }
}

/// Quick Look needs a file URL. Drop the protected copy even if the whole host is dismissed.
private final class PreviewDirectory {
    let url: URL
    init(_ url: URL) { self.url = url }
    deinit { try? FileManager.default.removeItem(at: url) }
}

struct SessionFolder: View {
    let session: String
    let path: String
    var openOnLoad: String?
    @Environment(SessionsListModel.self) private var model
    @State private var entries: [SessionFilePage.Entry]?
    @State private var next: Int?
    @State private var loading = false
    @State private var failed = false
    @State private var preview: URL?
    @State private var sourcePreview = false
    @State private var failureMessage = phoneText("Couldn’t open this item")
    @State private var directory: PreviewDirectory?
    @State private var selection: String?
    @State private var edit: FileEdit?
    @State private var showSearch = false
    @State private var recent: [String] = []

    var body: some View {
        Group {
            if let entries {
                List {
                    if path.isEmpty {
                        if showSearch {
                            NavigationLink {
                                FindInSession(session: session)
                            } label: { Label(phoneText("Find in all files"), moss: .search).frame(minHeight: 44) }
                        }
                        if !recent.isEmpty {
                            DisclosureGroup("Recent files") {
                                ForEach(recent, id: \.self) { name in
                                    let target = FolderMatches.Hit(path: name, folder: false, line: nil, text: nil).target
                                    NavigationLink {
                                        SessionFolder(session: session, path: target.folder, openOnLoad: target.file)
                                            .navigationTitle(Sealed.visible(target.file ?? name))
                                    } label: { Text(Sealed.visible(name)).fadesWhenLong() }
                                }
                            }
                        }
                    }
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
                    else if entries.isEmpty && !showSearch && recent.isEmpty { ContentUnavailableView { Label(phoneText("Empty folder"), moss: .folder, size: 48) } }
                }
                .disabled(loading)
            } else if failed {
                ContentUnavailableView { Label(phoneText("Couldn’t open folder"), moss: .folderHelp, size: 48) }
            } else { ProgressView("Loading files") }
        }
        .task {
            if path.isEmpty { recent = model.recent(in: session) }
            if entries == nil { await load(0); if !failed { selection = openOnLoad } }
        }
        .task { if path.isEmpty { showSearch = await model.canSearchFiles() } }
        .task(id: selection) {
            guard let selection else { return }
            await open(selection)
            self.selection = nil
        }
        .modifier(MadeFilePreview(file: $preview, textFile: sourcePreview, edit: edit))
        .onChange(of: preview) { _, value in if value == nil { clear() } }
        .onDisappear { if preview == nil { clear() } }
        .alert(failureMessage, isPresented: $failed) { Button("OK") {} }
    }

    private func clear() {
        directory = nil
        edit = nil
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
            let data: Data, stamp: FileStamp
            do { (data, stamp) = try await model.pageClient.wholeFile(session: session, path: child, most: 32 * 1024 * 1024) } catch let e as FileOverLimit {
                failureMessage = phoneText("Preview is limited to 32 MB")
                throw e
            }
            try Task.checkCancellation()
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
            directory = PreviewDirectory(dir)
            let ext = (name as NSString).pathExtension.lowercased()
            let type = UTType(filenameExtension: ext)
            let media = type?.conforms(to: .image) == true || type?.conforms(to: .pdf) == true
                || type?.conforms(to: .movie) == true || type?.conforms(to: .audio) == true || type?.conforms(to: .threeDContent) == true
                || ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pages", "numbers", "key", "rtf",
                    "fig", "figcraft", "vectorcraft", "photocraft", "psd", "ai", "eps", "usdz", "glb", "gltf"].contains(ext)
            let made = MadeFilePreview.customTypes.contains(ext)
            let plain = await Task.detached(priority: .userInitiated) { [data] in
                !media && !made && !data.contains(0) && String(data: data, encoding: .utf8) != nil
            }.value
            guard media || made || plain else {
                failureMessage = phoneText("This file can’t be previewed here.")
                throw SessionPanelUnavailable()
            }
            let url = dir.appendingPathComponent(name, isDirectory: false)
            try Task.checkCancellation()
            try await Task.detached(priority: .userInitiated) { [data] in
                try data.write(to: url, options: [.atomic, .completeFileProtection])
            }.value
            try Task.checkCancellation()
            sourcePreview = plain
            // One with words that aren't saved yet goes on where it was left.
            if let had = model.edit(child, in: session) { edit = had }
            else { edit = plain || ["html", "htm", "svg"].contains(ext) ? await model.beginEdit(child, in: session, data: data, stamp: stamp) : nil }
            try Task.checkCancellation()
            preview = url
            model.openedFile(child, in: session)
            if path.isEmpty { recent = model.recent(in: session) }
        } catch {
            clear()
            failed = !Task.isCancelled
        }
    }
}
