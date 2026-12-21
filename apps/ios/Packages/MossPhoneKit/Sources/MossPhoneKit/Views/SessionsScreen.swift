import SwiftUI

struct SessionListRow: View {
    @Environment(\.personalShard) private var design
    let session: SessionRow
    let waiting: Bool
    let grouped: Bool

    var body: some View {
        let state: SessionBadge = waiting ? .needsYou : session.badge
        let title = session.isProjectLead && grouped ? "Main agent" : (session.title ?? "Untitled")
        HStack(spacing: 8) {
            Text(title).font(.body).fadesWhenLong(alwaysFade: true)
            Spacer(minLength: 0)
            Group {
                switch state {
                case .needsYou:
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
                case .running, .waiting:
                    Circle().fill(ShardLibrary.shared.accent(for: design))
                        .frame(width: 10, height: 10)
                case .failed: Image(systemName: "xmark.circle").foregroundStyle(Theme.subtle)
                case .stopped: Image(systemName: "stop.circle").foregroundStyle(Theme.subtle)
                case .none: EmptyView()
                }
            }.frame(width: 30)
        }
        // 180 px to the title, 156 px between baselines at 3×.
        .padding(.leading, grouped ? 36 : 0).frame(minHeight: 52).contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([title, state.rawValue, session.computer,
                             AgentLook.of(session.backend).name, session.model ?? ""]
            .filter { !$0.isEmpty }.joined(separator: ", "))
    }
}

struct Badge: View {
    let kind: SessionBadge
    init(_ kind: SessionBadge) { self.kind = kind }
    var body: some View {
        Text(kind.rawValue)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 7).padding(.vertical, 2)
            .foregroundStyle(kind == .needsYou ? Color(uiColor: .systemBackground) : Color.primary)
            .background(kind == .needsYou ? Color.primary : Color.primary.opacity(0.12), in: Capsule())
    }
}
