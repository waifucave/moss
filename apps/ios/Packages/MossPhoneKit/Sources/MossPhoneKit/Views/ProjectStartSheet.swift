import SwiftUI

/// A separate draft keeps Home's unsent message, folder and approval choice untouched.
struct ProjectStartSheet: View {
    private let client: any EngineClient
    private let host: PairedComputer
    private let sessions: SessionsListModel
    private let close: (SessionRow?) -> Void
    @State private var draft: NewSessionModel
    @State private var created: String?
    @State private var opening = false

    init(client: any EngineClient, host: PairedComputer, sessions: SessionsListModel,
         close: @escaping (SessionRow?) -> Void) {
        self.client = client
        self.host = host
        self.sessions = sessions
        self.close = close
        _draft = State(initialValue: NewSessionModel(client: client, computer: host.name, creatingProject: true))
    }

    var body: some View {
        Group {
            if let id = created {
                NavigationStack {
                    if opening {
                        ProgressView("Opening project")
                    } else {
                        ContentUnavailableView {
                            Label(phoneText("Project created"), moss: .people)
                        } description: {
                            Text("The session list hasn’t refreshed yet.")
                        } actions: {
                            Button("Open project") { open(id) }
                            Button("Done") { close(nil) }
                        }
                    }
                }
            } else {
                NewSessionScreen(model: draft, onStarted: open, onCancel: { close(nil) })
            }
        }
        // A swipe doesn't throw away what is written; Cancel closes it.
        .interactiveDismissDisabled(draft.starting || opening || written)
    }

    private var written: Bool { created == nil && !(draft.projectName + draft.firstMessage + draft.typedFolder).isEmpty }

    private func open(_ id: String) {
        guard !opening else { return }
        created = id
        opening = true
        Task {
            defer { opening = false }
            await sessions.load()
            guard await client.pairedComputer?.id == host.id, !Task.isCancelled,
                  let row = sessions.sessions.first(where: { $0.id == id && $0.isProjectLead }) else { return }
            close(row)
        }
    }
}
