import SwiftUI

struct FindInSession: View {
    let session: String
    @Environment(SessionsListModel.self) private var model
    @Environment(\.scenePhase) private var scene
    @State private var words = ""
    @State private var mode = "both"
    @State private var hits: [FolderMatches.Hit] = []
    @State private var next: String?
    @State private var more: String?
    @State private var failed = false
    @State private var busy = false
    @State private var cut = false
    private var query: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
    var body: some View {
        List {
            Picker("Search", selection: $mode) {
                Text("All").tag("both")
                Text("Names").tag("name")
                Text("Contents").tag("content")
            }.pickerStyle(.segmented)
            ForEach(hits) { hit in
                NavigationLink {
                    let target = hit.target
                    SessionFolder(session: session, path: target.folder, openOnLoad: target.file)
                        .navigationTitle(Sealed.visible(target.file ?? target.folder))
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(verbatim: Sealed.visible(hit.path)).font(.body.weight(.medium)).fadesWhenLong()
                        if let line = hit.line, let snippet = hit.text {
                            Text(verbatim: "\(line)  " + Sealed.visible(snippet)).font(.footnote.monospaced())
                                .foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 5)
                        }
                    }.frame(minHeight: 44)
                }
            }
            if busy { ProgressView("Searching folder") }
            else if failed { Text("Couldn’t finish the search. Search again to read the current folder.") }
            else if query.utf16.count > 200 { Text("Use a shorter search.") }
            else if let next { Button("Keep searching") { more = next } }
            else if !query.isEmpty && hits.isEmpty { Text("No matches") }
            if cut { Text("Some files were too large to search or couldn’t be read.").font(.footnote) }
        }
        .navigationTitle("Find in all files").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $words, prompt: phoneText("File name or text"))
        .task(id: [query, mode, scene == .active ? session : ""]) {
            hits = []; next = nil; more = nil; failed = false; cut = false; busy = false
            guard scene == .active, !query.isEmpty, query.utf16.count <= 200 else { return }
            busy = true
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            await read(nil)
        }
        .task(id: more) { if let more { await read(more) } }
    }

    private func read(_ cursor: String?) async {
        let term = query, kind = mode
        busy = true
        do {
            let result = try await model.findFiles(in: session, words: term, mode: kind, cursor: cursor)
            guard !Task.isCancelled, term == query, kind == mode else { return }
            var seen = Set(hits.map(\.id))
            hits += result.hits.filter { seen.insert($0.id).inserted }
            next = result.next
            cut = cut || result.cut
        } catch { if !Task.isCancelled { failed = true } }
        if !Task.isCancelled { busy = false }
    }
}

struct NewLibraryDocument: View {
    let model: LibraryModel
    let finish: (CreatedFile) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var format = "docx"
    @State private var failure: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("File name", text: $name).autocorrectionDisabled().accessibilityIdentifier("library-new-name")
                    Picker("Format", selection: $format) {
                        Text("Document · DOCX").tag("docx")
                        Text("Spreadsheet · XLSX").tag("xlsx")
                        Text("Presentation · PPTX").tag("pptx")
                        Text("Whiteboard").tag("whiteboard")
                        Text("Data page").tag("datapage")
                        Text("Vector drawing · SVG").tag("svg")
                        if model.canDesign { Text("Design · FigCraft").tag("figcraft") }
                    }.pickerStyle(.inline)
                } footer: {
                    Text("The new file is saved in the linked environment’s Library. An existing file keeps its name and contents.")
                }
                if let failure { Text(verbatim: failure) }
            }
            .disabled(busy)
            .navigationTitle("New file").navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy || !name.isEmpty)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        busy = true
                        Task {
                            defer { busy = false }
                            do { finish(try await model.create(name, format: format)) }
                            catch { failure = (error as? EnvironmentRefused)?.words ?? phoneText("The environment didn’t confirm the new file. Check the Library before trying again.") }
                        }
                    }.disabled(busy || name.utf16.count > 255)
                }
            }
        }.tint(.primary)
    }
}
