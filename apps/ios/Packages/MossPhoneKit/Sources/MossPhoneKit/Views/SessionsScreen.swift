import SwiftUI

struct SessionListRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let session: SessionRow
    let now: Int64
    let waiting: Bool
    var body: some View {
        HStack(spacing: 13) {
            ShardFrame(size: 28, time: nil)
                .frame(width: 40, height: 44)
                .overlay(alignment: .bottomTrailing) { StateDot(state: waiting ? "Needs you" : session.badge.rawValue) }
            VStack(alignment: .leading, spacing: 2) {
                (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline))) {
                    Text(session.title ?? "Untitled").font(.body.weight(.semibold)).fadesWhenLong()
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
                    Text(TimeText.stamp(at: session.updatedAt, now: now)).font(.subheadline).foregroundStyle(Theme.subtle)
                }
                HStack(spacing: 6) {
                    if waiting || session.badge == .needsYou { NeedsYouTag() }
                    else if session.badge != .none { Text(session.badge.rawValue).font(.subheadline.weight(.medium)).foregroundStyle(.primary) }
                    Text(detail).font(.subheadline).foregroundStyle(Theme.subtle).fadesWhenLong()
                }
            }
        }
        .padding(.vertical, 15)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(session.title ?? "Untitled"). \(AgentLook.of(session.backend).name), \(session.computer)\(session.model.map { ", " + $0 } ?? ""). \(waiting || session.badge == .needsYou ? "Needs you" : (session.badge == .none ? "" : session.badge.rawValue))")
    }
    private var detail: String {
        [AgentLook.of(session.backend).name, session.computer, session.model, session.branch].compactMap { $0 }.joined(separator: " · ")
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
