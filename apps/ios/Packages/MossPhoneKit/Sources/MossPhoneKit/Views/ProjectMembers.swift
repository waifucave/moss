import SwiftUI

struct ProjectMembers: View {
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.workBoard) private var board
    let project: CodingProject
    let controls: SessionControls
    let cards: CardsModel

    private var members: [SessionRow] {
        sessions.sessions.filter {
            $0.codingProject?.id == project.id && !$0.isProjectLead && $0.archived != true && $0.kind == "coding"
        }.sorted { a, b in
            let aNeeds = a.badge == .needsYou
            let bNeeds = b.badge == .needsYou
            if aNeeds != bNeeds { return aNeeds }
            return (a.startedAt, a.id) < (b.startedAt, b.id)
        }
    }

    var body: some View {
        if controls.row.isProjectLead {
            let rows = members
            if rows.isEmpty {
                ProjectOpening(project: project, board: board)
            } else {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 8) {
                        ForEach(rows) { row in
                            let hasCard = cards.cards.contains { $0.session == row.id && cards.note(for: $0) == nil }
                            ProjectMemberButton(row: row, hasCard: hasCard) { controls.openSession(row) }
                        }
                    }
                    .padding(.horizontal, 20).padding(.vertical, 6)
                }
                // The transcript anchors to its bottom centre. Start the strip at its first member instead.
                .defaultScrollAnchor(.topLeading, for: .initialOffset)
                .defaultScrollAnchor(.topLeading, for: .sizeChanges)
                .defaultScrollAnchor(.topLeading, for: .alignment)
                .fixedSize(horizontal: false, vertical: true)
                .scrollIndicators(.hidden)
                .accessibilityIdentifier("project-members")
            }
        } else if let lead = sessions.sessions.first(where: { $0.id == project.id && $0.isProjectLead && $0.archived != true }) {
            Button { controls.openSession(lead) } label: {
                Label(project.name, moss: .people).font(.subheadline.weight(.medium))
                    .fadesWhenLong(alwaysFade: true).frame(minHeight: 44)
            }.buttonStyle(.plain).accessibilityLabel("Back to " + project.name)
        }
    }
}

/// A suggestion goes into the lead's composer just like a typed message. It never sends.
private struct ProjectOpening: View {
    let project: CodingProject
    let board: WorkBoard?
    @State private var choices: [ProjectPage.Suggestion] = []
    @State private var looking = false
    @State private var showing = false
    private var ready: Bool {
        guard let board, board.id == project.id, !board.features.isEmpty, let chat = board.conversation else { return false }
        return chat.draft.isEmpty && !chat.messages.contains { $0.role == .user }
    }

    var body: some View {
        Group {
            if ready && !choices.isEmpty {
                Button(phoneText("Suggestions for this project"), moss: .chat) { showing = true }
                    .frame(minHeight: 44).buttonStyle(.plain)
            } else if ready && looking {
                ProgressView("Looking for suggestions").font(.footnote)
            } else {
                Text("No sessions yet. Ask for some work and it shows here.")
                    .font(.subheadline).foregroundStyle(Theme.subtle).padding(.vertical, 8)
            }
        }
        .task(id: ready ? project.id : nil) {
            guard ready, let board, choices.isEmpty else { return }
            do {
                repeat {
                    let page = try await board.client.codeProject(project.id)
                    try Task.checkCancellation()
                    guard page.project.id == project.id, page.project.finishedAt == nil else { return }
                    choices = page.suggestions
                    looking = page.looking == true
                    if !looking { break }
                    try await Task.sleep(for: .seconds(3))
                } while !Task.isCancelled
            } catch { if !Task.isCancelled { looking = false } }
        }
        .sheet(isPresented: $showing) {
            NavigationStack {
                List(choices.indices, id: \.self) { i in
                    let choice = choices[i]
                    Button {
                        guard ready else { return }
                        board?.conversation?.draft = choice.text
                        showing = false
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(verbatim: Sealed.visible(choice.title)).font(.headline)
                            Text(verbatim: Sealed.visible(choice.text)).font(.subheadline).foregroundStyle(Theme.subtle)
                        }.frame(minHeight: 44)
                    }.disabled(!ready)
                }
                .navigationTitle("Suggestions").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { showing = false } } }
            }.tint(.primary)
        }
    }
}

private struct ProjectMemberButton: View {
    @Environment(SessionsListModel.self) private var sessions
    let row: SessionRow
    let hasCard: Bool
    let open: () -> Void
    @State private var line: String?

    var body: some View {
        let name = row.title ?? AgentLook.of(row.backend).name
        let state = row.projectState(hasCard: hasCard)
        Button(action: open) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(name).font(.subheadline.weight(.semibold)).fadesWhenLong(alwaysFade: true)
                    Spacer(minLength: 0)
                    Text(state).font(.caption).foregroundStyle(hasCard || row.badge == .needsYou ? Theme.waiting : Theme.subtle)
                        .fadesWhenLong(alwaysFade: true).layoutPriority(1)
                }
                Text(line ?? row.computer).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(alwaysFade: true)
            }
            .frame(width: 188, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 9)
            .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .accessibilityLabel([name, state, line ?? row.computer].joined(separator: ", "))
        .accessibilityIdentifier("project-member-" + row.id)
        .task(id: row.updatedAt) {
            if line != nil {
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            }
            let latest = await sessions.memberActivity(session: row.id)
            if !Task.isCancelled { line = latest }
        }
    }
}
