import SwiftUI

struct ProjectMembers: View {
    @Environment(SessionsListModel.self) private var sessions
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
                Text("No sessions yet. Ask for some work and it shows here.")
                    .font(.subheadline).foregroundStyle(Theme.subtle).padding(.vertical, 8)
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
