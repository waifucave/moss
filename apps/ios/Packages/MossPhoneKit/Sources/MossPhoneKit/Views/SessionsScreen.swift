import SwiftUI

struct SessionListRow: View {
    @ScaledMetric(relativeTo: .footnote) private var badgeDiameter: CGFloat = 18
    @Environment(\.personalShard) private var design
    let session: SessionRow
    let waiting: Bool
    let grouped: Bool
    /// How many steps under the session that started it.
    var depth = 0
    var offline = false
    /// It started sessions of its own: whether they show. Nil when it has none.
    var folds: Bool? = nil
    var onFold: () -> Void = {}

    var body: some View {
        let state: SessionBadge = waiting ? .needsYou : session.badge
        let title = session.isProjectLead && grouped ? phoneText("Main agent") : (session.title ?? phoneText(session.untitled))
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body).fadesWhenLong(alwaysFade: true)
                if let pull = session.pullSummary {
                    Text(verbatim: pull).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2)
                }
                if offline { Text("Offline").font(.caption).foregroundStyle(Theme.subtle) }
            }
            if let label = session.label { Text(label).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong() }
            if session.unread == true { Circle().frame(width: 8, height: 8) }
            if let folds {
                Button(action: onFold) {
                    MossGlyph(.chevronRight, size: 15).rotationEffect(.degrees(folds ? 90 : 0)).foregroundStyle(Theme.subtle)
                        .frame(width: 32, height: 44).contentShape(.rect)
                }
                .buttonStyle(.plain).padding(.leading, -8)
            }
            Spacer(minLength: 0)
            Group {
                switch state {
                case .needsYou:
                    // A whole red disc, its mark in the page's own colour.
                    Circle().fill(.red).frame(width: badgeDiameter, height: badgeDiameter)
                        .overlay { Text(verbatim: "!").font(.footnote.weight(.heavy)).foregroundStyle(Color(uiColor: .systemBackground)) }
                        // The row itself says "Needs you".
                        .accessibilityHidden(true)
                case .running, .waiting:
                    Circle().fill(ShardLibrary.shared.accent(for: design))
                        .frame(width: 10, height: 10)
                case .failed: MossGlyph(.dismiss, size: 20).foregroundStyle(Theme.subtle)
                case .stopped: MossGlyph(.stopCircle, size: 20).foregroundStyle(Theme.subtle)
                case .none: EmptyView()
                }
            }.frame(width: state == .needsYou ? max(30, badgeDiameter) : 30)
        }
        // 180 px to the title, 156 px between baselines at 3×.
        .padding(.leading, (grouped ? 36 : 0) + CGFloat(min(depth, 4)) * 24).frame(minHeight: 52).contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([title, session.pullSummary ?? "", offline ? phoneText("Offline") : "", session.label ?? "", session.unread == true ? phoneText("Unread") : "", phoneText(state.rawValue), session.computer,
                             AgentLook.of(session.backend).name, session.model ?? ""]
            .filter { !$0.isEmpty }.joined(separator: ", "))
        .modifier(Folding(folds: folds, onFold: onFold))
    }

    private struct Folding: ViewModifier {
        let folds: Bool?
        let onFold: () -> Void
        func body(content: Content) -> some View {
            if let folds { content.accessibilityAction(named: folds ? phoneText("Fold its sessions") : phoneText("Show its sessions"), onFold) } else { content }
        }
    }
}

struct Badge: View {
    let kind: SessionBadge
    init(_ kind: SessionBadge) { self.kind = kind }
    var body: some View {
        Text(phoneText(kind.rawValue))
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 7).padding(.vertical, 2)
            .foregroundStyle(kind == .needsYou ? Color(uiColor: .systemBackground) : Color.primary)
            .background(kind == .needsYou ? Color.primary : Color.primary.opacity(0.12), in: Capsule())
    }
}
