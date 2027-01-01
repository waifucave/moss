import SwiftUI

/// The two starting places are offered independently. The older engine keeps its recent folders and path field.
struct StartLocationLinks: View {
    @Bindable var model: NewSessionModel
    let client: EngineClient
    let close: () -> Void
    @State private var home: StartDirectory?
    @State private var repositories: StartRepositories?
    @State private var checkedHome = false
    private var computer: String { model.environment ?? model.hostName }

    var body: some View {
        // An empty Group has no child on which SwiftUI can start either discovery task.
        // Keep one stable parent while each result arrives independently.
        VStack(alignment: .leading, spacing: 12) {
            if model.creatingProject && home == nil {
                if checkedHome { Text("Couldn’t open this folder").foregroundStyle(Theme.subtle) }
                else { ProgressView("Loading files") }
            }
            if let home {
                NavigationLink {
                    StartFolderBrowser(model: model, client: client, computer: computer, first: home, close: close)
                } label: { Label(phoneText("Browse folders"), moss: .folderOpen).labelStyle(.titleAndIcon).frame(minHeight: 44) }
                    .accessibilityLabel("Browse folders").accessibilityIdentifier("browse-start-folders")
            }
            if let repositories {
                NavigationLink {
                    RepositoryPicker(model: model, client: client, computer: computer, list: repositories, close: close)
                } label: { Label(phoneText("GitHub repositories"), moss: .download).labelStyle(.titleAndIcon).frame(minHeight: 44) }
                    .accessibilityIdentifier("start-repositories")
            }
        }
        .task(id: computer) {
            home = nil; checkedHome = false
            let got = try? await client.startDirectory(on: computer, root: nil)
            if !Task.isCancelled { home = got; checkedHome = true }
        }
        .task(id: computer) {
            repositories = nil
            let got = try? await client.repositories(on: computer, refresh: false)
            if !Task.isCancelled { repositories = got }
        }
    }
}

private struct StartFolderBrowser: View {
    @Bindable var model: NewSessionModel
    let client: EngineClient
    let computer: String
    let first: StartDirectory
    let close: () -> Void
    @State private var current: StartDirectory?
    @State private var reading = false
    @State private var failed = false
    @State private var checkout = false
    @State private var base: String?
    @State private var search = ""
    var body: some View {
        let page = current ?? first
        List {
            if let parent = page.parent {
                Section {
                    Button { read(parent) } label: { Label(phoneText("Up one level"), moss: .arrowUp) }
                    Text(verbatim: Sealed.visible(page.root)).font(.footnote).foregroundStyle(Theme.subtle).textSelection(.enabled)
                    if let git = page.git, !model.creatingProject {
                        Toggle("New worktree", isOn: $checkout).tint(Theme.switchTint).accessibilityIdentifier("start-worktree")
                        if checkout {
                            Picker("Start from", selection: $base) {
                                Text("Current commit").tag(String?.none)
                                ForEach(git.branches, id: \.name) { b in Text(Sealed.visible(b.name)).tag(Optional(b.name)) }
                            }.accessibilityIdentifier("start-base")
                        } else if let branch = git.branch { LabeledContent("Branch", value: Sealed.visible(branch)) }
                    }
                    Button(checkout ? phoneText("Use new worktree") : phoneText("Use this folder")) {
                        model.choose(page, worktree: checkout, base: base)
                        close()
                    }.accessibilityIdentifier("start-use-folder")
                }
            }
            if let recent = page.recent, !recent.isEmpty, search.isEmpty {
                Section("Recent") { folders(recent) }
            }
            Section("Folders") {
                folders(page.folders.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) })
                if page.more { Text("More folders are available. You can enter the path directly.").font(.footnote).foregroundStyle(Theme.subtle) }
                if page.folders.isEmpty { Text("No folders").foregroundStyle(Theme.subtle) }
            }
        }
        .id(page.root)
        .searchable(text: $search, prompt: phoneText("Filter folders"))
        .navigationTitle(page.parent == nil ? computer : Sealed.visible(page.name))
        .disabled(reading).overlay { if reading { ProgressView() } }
        .alert("Couldn’t open this folder", isPresented: $failed) { Button("OK") {} }
        .onAppear {
            if first.root == model.folder && model.worktree { checkout = true; base = model.base }
        }
    }
    private func folders(_ rows: [StartDirectory.Folder]) -> some View {
        ForEach(rows) { folder in
            Button { read(folder.root) } label: {
                HStack {
                    MossGlyph(.folder, size: 19)
                    Text(verbatim: Sealed.visible(folder.name)).fadesWhenLong()
                    Spacer()
                    if let branch = folder.branch { Text(Sealed.visible(branch)).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong() }
                    MossGlyph(.chevronRight, size: 15).foregroundStyle(Theme.subtle)
                }.frame(minHeight: 44)
            }.accessibilityLabel(Sealed.visible(folder.name))
        }
    }
    private func read(_ path: String) {
        guard !reading else { return }
        reading = true
        Task {
            defer { reading = false }
            do {
                let next = try await client.startDirectory(on: computer, root: path)
                current = next; checkout = next.root == model.folder && model.worktree
                base = checkout ? model.base : nil; search = ""
            } catch { failed = true }
        }
    }
}

private struct RepositoryPicker: View {
    @Bindable var model: NewSessionModel
    let client: EngineClient
    let computer: String
    let list: StartRepositories
    let close: () -> Void
    @Environment(\.scenePhase) private var scene
    @State private var fresh: StartRepositories?
    @State private var query = ""
    @State private var pending: String?
    @State private var progress: RepositoryClone?
    @State private var start: StartDirectory?
    @State private var cloning: String?
    @State private var errorText: String?
    @State private var retry = 0

    var body: some View {
        let all = fresh ?? list
        let name = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = all.repositories.filter { name.isEmpty || $0.repo.localizedCaseInsensitiveContains(name) }
        List {
            if let errorText {
                Text(errorText).foregroundStyle(Theme.subtle)
                if cloning != nil { Button("Check again") { retry += 1 } }
            }
            if let pending {
                Section(Sealed.visible(pending)) {
                    if let step = progress?.step { Text(Sealed.visible(step.capitalized)) }
                    if let percent = progress?.percent { ProgressView(value: Double(percent), total: 100) }
                    else { ProgressView() }
                    if let cloning {
                        Button("Stop clone", role: .destructive) {
                            Task {
                                do { try await client.stopClone(on: computer, id: cloning); retry += 1 }
                                catch { errorText = (error as? EnvironmentRefused).map { Sealed.visible($0.words) } ?? phoneText("Couldn’t stop the clone.") }
                            }
                        }
                    }
                }
            } else {
                if !all.signedIn { Text(phoneText("Enter a public repository or sign in to GitHub on {0}.", computer)).foregroundStyle(Theme.subtle) }
                if !matches.contains(where: { $0.repo == name }), name.range(of: #"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$"#, options: .regularExpression) != nil {
                    Button(phoneText("Clone {0}", name)) { choose(name, nil) }
                }
                ForEach(matches) { repo in
                    Button { choose(repo.repo, repo.root) } label: {
                        HStack {
                            Text(verbatim: Sealed.visible(repo.repo)).fadesWhenLong()
                            Spacer()
                            Text(repo.root == nil ? phoneText("Clone") : phoneText("Open")).foregroundStyle(Theme.subtle)
                        }.frame(minHeight: 44)
                    }
                }
                if all.more { Text("Enter owner/repository to find another one.").font(.footnote) }
            }
        }
        .navigationTitle("GitHub repositories")
        .searchable(text: $query, prompt: Text(phoneText("owner/repository")))
        .refreshable { if pending == nil { fresh = try? await client.repositories(on: computer, refresh: true) } }
        .navigationDestination(isPresented: Binding(get: { start != nil }, set: { if !$0 { start = nil } })) {
            if let start { StartFolderBrowser(model: model, client: client, computer: computer, first: start, close: close) }
        }
        .task(id: "\(cloning ?? "")-\(scene == .active)-\(retry)") {
            guard let id = cloning, scene == .active else { return }
            errorText = nil
            do {
                while !Task.isCancelled {
                    let state = try await client.cloneStatus(on: computer, id: id)
                    try Task.checkCancellation()
                    progress = state
                    if state.state == "running" { try await Task.sleep(for: .seconds(1)); continue }
                    if state.state == "done", let folder = state.folder {
                        start = try await client.startDirectory(on: computer, root: folder.root)
                    } else if state.state != "stopped" { errorText = state.why.map(Sealed.visible) ?? phoneText("Couldn’t clone this repository.") }
                    pending = nil; cloning = nil
                    return
                }
            } catch { if !Task.isCancelled { errorText = phoneText("Couldn’t check the clone.") } }
        }
    }
    private func choose(_ repo: String, _ path: String?) {
        guard pending == nil else { return }
        pending = repo; progress = nil; errorText = nil
        Task {
            do {
                if let path { start = try await client.startDirectory(on: computer, root: path); pending = nil }
                else { cloning = try await client.clone(on: computer, repo: repo) }
            } catch { pending = nil; errorText = (error as? EnvironmentRefused).map { Sealed.visible($0.words) } ?? phoneText("Couldn’t open this repository on {0}.", computer) }
        }
    }
}
