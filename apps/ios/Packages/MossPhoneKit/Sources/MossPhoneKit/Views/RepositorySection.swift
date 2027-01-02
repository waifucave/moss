import SwiftUI

struct RepositorySection: View {
    let session: String
    @Binding var revision: Int
    @Environment(SessionsListModel.self) private var sessions
    @State private var summary: RepositoryChanges?
    @State private var branches: BranchList?
    @State private var points: FilePoints?
    @State private var failed = false
    @State private var why: String?
    @State private var unlink: RepositoryChanges.Pull?
    @State private var creating = false
    @State private var loadedRevision: Int?

    var body: some View {
        Group {
            if loadedRevision != revision {
                ProgressView("Checking branch").task(id: revision) {
                    let requested = revision
                    async let work = try? sessions.repository.repositoryChanges(session)
                    async let refs = try? sessions.repository.branches(session)
                    async let restore = try? sessions.repository.filePoints(session)
                    let result = await (work, refs, restore)
                    guard !Task.isCancelled, revision == requested else { return }
                    (summary, branches, points) = result
                    loadedRevision = requested
                }
            }
            if let summary {
                Section {
                    if let repo = summary.repository { Text(verbatim: Sealed.visible(repo)).textSelection(.enabled) }
                    if let branches, !branches.branches.isEmpty {
                        NavigationLink {
                            BranchPicker(session: session, list: branches, revision: $revision)
                        } label: { LabeledContent("Branch", value: Sealed.visible(branches.current ?? summary.label)) }
                    } else { Text(verbatim: Sealed.visible(summary.label)) }
                    LabeledContent(phoneText("{0} files", summary.files), value: "+\(summary.added)  −\(summary.removed)")
                        .monospacedDigit()
                }
                if !summary.prs.isEmpty || summary.canCreatePr {
                    Section("Pull requests") {
                        ForEach(summary.prs) { pull in
                            VStack(alignment: .leading, spacing: 5) {
                                if let url = Self.pullLink(pull.url) {
                                    Link("#\(pull.number)  \(Sealed.visible(pull.title))", destination: url).buttonStyle(.borderless)
                                    Button("Copy link") { UIPasteboard.general.string = url.absoluteString }
                                        .buttonStyle(.borderless).accessibilityValue("#\(pull.number)")
                                } else { Text(Sealed.visible(pull.title)) }
                                Text([Self.stateWords(pull.state), pull.checks.map { phoneText("Checks ") + $0 }].compactMap { $0 }.joined(separator: " · "))
                                    .font(.subheadline).foregroundStyle(Theme.subtle)
                                if let counts = pull.counts {
                                    Text(phoneText("{0} of {1} checks finished · {2} failed", counts.done, counts.total, counts.failed)).font(.footnote)
                                }
                                if let added = pull.added, let removed = pull.removed { Text("+\(added)  −\(removed)").font(.caption.monospacedDigit()) }
                                if pull.linked == true { Button("Unlink") { unlink = pull }.buttonStyle(.borderless).accessibilityIdentifier("unlink-pull") }
                            }
                        }
                        if summary.canCreatePr {
                            Button("Create pull request") { creating = true }
                                .sheet(isPresented: $creating) {
                                    CreatePull(session: session, summary: summary, revision: $revision)
                                }
                        }
                    }
                }
            }
            if let points, !points.points.isEmpty {
                NavigationLink("Restore files from an earlier message") {
                    List(points.points) { point in
                        NavigationLink {
                            RestoreFiles(session: session, point: point, revision: $revision)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(Sealed.visible(point.text)).fadesWhenLong()
                                Text(Date(timeIntervalSince1970: Double(point.at) / 1000), format: .dateTime.month().day().hour().minute()).font(.caption)
                            }
                        }
                    }.navigationTitle("Restore files")
                }
            }
        }
        .confirmationDialog("Unlink pull request?", isPresented: Binding(get: { unlink != nil }, set: { if !$0 { unlink = nil } }), presenting: unlink) { pull in
            Button("Unlink", role: .destructive) {
                Task {
                    do { try await sessions.repository.repositoryAction(session, .unlinkPR(pull.url)); revision += 1 }
                    catch { why = (error as? EnvironmentRefused)?.words; failed = true }
                }
            }
        } message: { _ in Text("The pull request stays open on GitHub.") }
        .alert("Couldn’t remove the link", isPresented: $failed) { Button("OK") {} } message: { if let why { Text(why) } }
    }

    static func pullLink(_ address: String) -> URL? {
        guard let url = URL(string: address), url.scheme?.lowercased() == "https",
              url.host?.isEmpty == false, url.user == nil, url.password == nil else { return nil }
        return url
    }

    /// A pull request's state. "Open" has words of its own: the shared table's "Open" is the verb of a button.
    static func stateWords(_ state: String) -> String { state == "open" ? phoneText("Still open") : phoneText(state.capitalized) }
}

private struct BranchPicker: View {
    let session: String
    let list: BranchList
    @Binding var revision: Int
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var busy = false
    @State private var failed = false
    /// The environment's own sentence for why it didn't switch; an older one sends none.
    @State private var why: String?
    var body: some View {
        List {
            if let current = list.current {
                Section("Current branch") { Text(Sealed.visible(current)).textSelection(.enabled) }
            }
            Section("New branch") {
                TextField("Branch name", text: $name).autocorrectionDisabled().textInputAutocapitalization(.never)
                Button("Create and switch") { choose(name, create: true) }.disabled(name.isEmpty || name.utf16.count > 256)
            }
            Section("Switch to") {
                ForEach(list.branches, id: \.name) { b in
                    Button { choose(b.name, create: false) } label: {
                        HStack {
                            Text(verbatim: Sealed.visible(b.name)).fadesWhenLong()
                            if b.elsewhere == true { Text("In use").font(.caption) }
                            if b.name == list.current { MossGlyph(.check) }
                        }.frame(minHeight: 44)
                    }.disabled(b.name == list.current || b.elsewhere == true)
                }
            }
        }
        .disabled(busy).navigationTitle("Branches")
        .alert("Couldn’t switch branches", isPresented: $failed) { Button("OK") {} } message: { Text(why ?? phoneText("Check your changes and wait for work in this folder to finish.")) }
    }
    private func choose(_ branch: String, create: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await sessions.repository.repositoryAction(session, .branch(branch, create: create))
                revision += 1; dismiss()
            } catch { why = (error as? EnvironmentRefused)?.words; failed = true }
        }
    }
}

private struct CreatePull: View {
    let session: String
    let summary: RepositoryChanges
    @Binding var revision: Int
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var words = ""
    @State private var base = ""
    @State private var draft = false
    @State private var busy = false
    @State private var failed = false
    @State private var why: String?
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(Sealed.visible(summary.repository ?? summary.label))
                    TextField("Title from commits", text: $title)
                    TextField("Description from commits", text: $words, axis: .vertical).lineLimit(4...12)
                    TextField("Base branch", text: $base).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Toggle("Draft", isOn: $draft).tint(Theme.switchTint)
                } footer: {
                    Text("This pushes the branch to GitHub. Uncommitted changes stay in your folder.")
                }
                Button("Push and create pull request") {
                    busy = true
                    Task {
                        defer { busy = false }
                        do {
                            try await sessions.repository.repositoryAction(session, .createPR(title: title.isEmpty ? nil : title, body: words, base: base.isEmpty ? nil : base, draft: draft))
                            revision += 1; dismiss()
                        } catch { why = (error as? EnvironmentRefused)?.words; failed = true }
                    }
                }.disabled(title.utf16.count > 300 || words.utf16.count > 20000 || base.utf16.count > 256)
            }
            .disabled(busy).navigationTitle("New pull request").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) } }
            // A swipe over words already written keeps the page; Cancel lets them go.
            .interactiveDismissDisabled(busy || !title.isEmpty || !words.isEmpty || !base.isEmpty)
            .alert("Couldn’t confirm creation", isPresented: $failed) { Button("OK") {} } message: { Text(why ?? phoneText("Check GitHub before trying again.")) }
        }.tint(.primary)
    }
}

private struct RestoreFiles: View {
    let session: String
    let point: FilePoints.Point
    @Binding var revision: Int
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.dismiss) private var dismiss
    @State private var preview: RestorePreview?
    @State private var failed = false
    @State private var confirm = false
    @State private var busy = false
    @State private var count: Int?
    @State private var why: String?
    var body: some View {
        List {
            if let count { Text(phoneText("Restored {0} files", count)) }
            else if let preview {
                Text(Sealed.visible(point.text)).font(.headline)
                if preview.after > 0 { Text(phoneText("{0} files also changed outside an agent turn.", preview.after)) }
                if preview.largeTotal > 0 { Text(phoneText("{0} large files will stay as they are.", preview.largeTotal)) }
                ForEach(preview.files, id: \.path) { file in
                    VStack(alignment: .leading) {
                        Text(verbatim: Sealed.visible(file.path))
                        Text(file.what == "goes" ? phoneText("Remove") : file.what == "comes-back" ? phoneText("Bring back") : phoneText("Change"))
                            .foregroundStyle(Theme.subtle).font(.footnote)
                    }
                }
                if preview.total > preview.files.count { Text(phoneText("{0} more files", preview.total - preview.files.count)) }
                Button(phoneText("Restore {0} files", preview.total), role: .destructive) { confirm = true }.disabled(busy || preview.total == 0)
                    .confirmationDialog("Restore files to before this message?", isPresented: $confirm, titleVisibility: .visible) {
                        Button("Restore files", role: .destructive) {
                            busy = true
                            Task {
                                defer { busy = false }
                                do {
                                    try await sessions.repository.repositoryAction(session, .restore(point: point.id, now: preview.now))
                                    count = preview.total; revision += 1
                                } catch { why = (error as? EnvironmentRefused)?.words; self.preview = nil; failed = true }
                            }
                        }
                    } message: { Text("This replaces the listed files and removes new ones. The conversation and commits stay.") }
            } else if failed { Text(why ?? phoneText("Couldn’t restore. Open the preview again to check the latest changes.")) }
            else { ProgressView() }
        }
        .navigationTitle("Before this message")
        .task {
            do { preview = try await sessions.repository.restorePreview(session, point: point.id) }
            catch { why = (error as? EnvironmentRefused)?.words; failed = !Task.isCancelled }
        }
    }
}

struct PatchGap: View {
    let session, path: String
    let base, target: String?
    let start, end: Int
    @Environment(SessionsListModel.self) private var sessions
    @State private var lines: [String] = []
    @State private var loading = false
    @State private var failed = false
    var body: some View {
        ForEach(lines.indices, id: \.self) { i in Text(verbatim: "  " + Sealed.visible(lines[i])) }
        let from = start + lines.count
        if from <= end {
            Button(failed ? phoneText("Try again") : phoneText("Show {0} unchanged lines", min(100, end - from + 1))) {
                loading = true
                Task {
                    defer { loading = false }
                    do {
                        let got = try await sessions.repository.unchanged(session, path: path, base: base, target: target, from: from, to: from + min(99, end - from))
                        guard !got.isEmpty else { throw SessionPanelUnavailable() }
                        lines += got; failed = false
                    } catch { failed = true }
                }
            }.font(.subheadline).frame(minHeight: 44).disabled(loading)
        }
    }
}
