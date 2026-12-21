import SwiftUI

struct CodeSessionHeader: View {
    @Environment(SessionsListModel.self) private var sessions
    @State private var panel: CodePanel?
    @State private var renaming = false
    @State private var title = ""
    @State private var failed = false
    @State private var finish = false
    @State private var finishing = false
    @State private var finishFailed = false
    let session: SessionControls

    private func change(_ edit: SessionEdit) {
        let id = session.row.id
        Task {
            do { try await sessions.organize(id, edit) }
            catch { failed = true }
        }
    }

    let onBrowser: (() -> Void)?
    let siteIcon: String?

    var body: some View {
        let row = session.row
        // At 3× the leading disc starts at 60 px and spans 132 px. The title
        // starts at 228 px, leaving 12 pt after the disc on every phone width.
        HStack(spacing: 12) {
            RoundButton(symbol: "chevron.backward", label: "Sessions", action: session.open)
                .accessibilityIdentifier("sidebar-open")
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title ?? "Session").font(.subheadline.weight(.semibold))
                    .fadesWhenLong(alwaysFade: true)
                Text([row.computer, row.project].filter { !$0.isEmpty }.joined(separator: " • "))
                    .font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            // The unfaded label has its full intrinsic width. Keep its accessibility
            // bounds inside the same column as the visible text.
            .contentShape(.accessibility, Rectangle())
            .accessibilityLabel(row.title ?? "Session")
            .accessibilityValue([row.computer, row.project].filter { !$0.isEmpty }.joined(separator: ", "))
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("session-title")
            if let onBrowser {
                Button(action: onBrowser) { SiteMark(icon: siteIcon).frame(width: 44, height: 44) }
                    .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel("Browser").accessibilityIdentifier("browser-button")
            }
            Menu {
                Section {
                    Button("New thread", systemImage: "square.and.pencil", action: session.create)
                }
                Section(row.title ?? "Session") {
                    Button(row.pinned == true ? "Unpin" : "Pin", systemImage: row.pinned == true ? "pin.slash" : "pin") {
                        change(.pinned(row.pinned != true))
                    }
                    Button("Rename", systemImage: "pencil") {
                        title = row.title ?? ""
                        renaming = true
                    }
                    Button("Copy session ID", systemImage: "doc.on.doc") { UIPasteboard.general.string = row.id }
                    if row.isProjectLead {
                        Button("Finish project", systemImage: "checkmark.circle") { finish = true }
                            .disabled(finishing)
                    }
                    Button("Archive", systemImage: "archivebox", role: .destructive) { change(.archived(true)) }
                }
                Section {
                    Button("Changes", systemImage: "arrow.triangle.branch") { panel = .changes }
                    Button("Files", systemImage: "folder") { panel = .files }
                }
            } label: {
                Image(systemName: "ellipsis").font(.body.bold()).frame(width: 44, height: 44)
                    .glassEffect(.regular.interactive(), in: .circle)
            }
            .menuOrder(.fixed).buttonStyle(.plain).accessibilityLabel("Session actions").accessibilityIdentifier("session-more")
        }
        .sheet(item: $panel) { item in
            CodePanelSheet(panel: item, session: row.id).environment(sessions)
        }
        .confirmationDialog("Finish project?", isPresented: $finish, titleVisibility: .visible) {
            Button("Finish and keep sessions") {
                finishing = true
                Task {
                    defer { finishing = false }
                    do { try await sessions.finishProject(row.id) }
                    catch { finishFailed = true }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Stop the main agent and keep every conversation. Members continue independently.")
        }
        .alert("Couldn’t finish the project", isPresented: $finishFailed) { Button("OK") {} } message: {
            Text("Wait for the main agent to finish or stop it, then check the connection to its environment.")
        }
        .alert("Rename session", isPresented: $renaming) {
            TextField("Title", text: $title)
            Button("Cancel", role: .cancel) {}
            Button("Save") { change(.title(title.trimmingCharacters(in: .whitespacesAndNewlines))) }
                .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || title.utf16.count > 200)
        }
        .alert("Couldn’t update the session", isPresented: $failed) { Button("OK") {} }
        .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 12)
        .accessibilityElement(children: .contain).accessibilityIdentifier("session-top")
    }
}

struct CodeAnswerActions: View {
    let message: ChatMessage

    var body: some View {
        // 16 pt symbols on the same baseline as the 12 pt time. Keep the
        // targets 44 pt high even though the visible symbols are much smaller.
        HStack(spacing: 0) {
            Button { UIPasteboard.general.string = message.text } label: {
                Image(systemName: "doc.on.doc").frame(width: 44, height: 44)
            }.accessibilityLabel("Copy answer")
            ShareLink(item: message.text) {
                Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
            }.accessibilityLabel("Share answer")
            Text(Date(timeIntervalSince1970: Double(message.at) / 1000),
                 format: .dateTime.weekday(.wide).hour().minute())
                .font(.caption).padding(.leading, 6)
        }
        .font(.callout).foregroundStyle(Theme.subtle).buttonStyle(.plain)
        .padding(.leading, -12)
    }
}
