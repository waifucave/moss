import SwiftUI

/// The "Notices" row at the top of a list: with "{n} unseen" when some are unseen. Only drawn while the list is not empty.
struct NoticesRow: View {
    let model: NoticesModel
    let onOpen: () -> Void
    var body: some View {
        let unseen = model.unseen
        Button(action: onOpen) {
            HStack(spacing: 13) {
                MossGlyph(.info, size: 22).foregroundStyle(.secondary).frame(width: 48)
                Text(phoneText(NoticeWords.row)).font(.body.weight(.semibold))
                Spacer(minLength: 8)
                if unseen > 0 { Text(NoticeWords.unseen(unseen)).font(.subheadline).foregroundStyle(Theme.waitingText) }
                MossGlyph(.chevronRight, size: 15).foregroundStyle(.tertiary)
            }
            .padding(.vertical, 13)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phoneText(NoticeWords.row) + (unseen > 0 ? ", " + NoticeWords.unseen(unseen) : ""))
        .accessibilityAddTraits(.isButton)
    }
}

/// "From MOSS": what the engine has to tell the person. Opening it marks every notice seen, as the desktop does.
struct NoticesSheet: View {
    let model: NoticesModel
    let onDone: () -> Void
    @Environment(\.dynamicTypeSize) private var letters

    private var dismissAll: some View {
        Button(phoneText(NoticeWords.dismissAll)) { Task { await model.dismissAll() } }
    }

    var body: some View {
        NavigationStack {
            PhoneList {
                if let why = model.dismissalError, !model.notices.isEmpty { Text(verbatim: why).font(.footnote) }
                if letters.isAccessibilitySize, !model.notices.isEmpty { dismissAll }
                ForEach(model.notices) { n in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(n.text).font(.body).fixedSize(horizontal: false, vertical: true)
                        if let said = n.said { Text(said).fixedSize(horizontal: false, vertical: true) }
                        if let detail = n.detail { Text(detail).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
                        // A visible button as well as the swipe: a swipe alone is not found by everyone.
                        Button(phoneText(NoticeWords.dismiss)) { Task { await model.dismiss(n.id) } }
                            .font(.subheadline).buttonStyle(.borderless).frame(maxWidth: .infinity, minHeight: 44, alignment: .trailing)
                            .accessibilityValue(n.text)
                    }
                    .padding(.vertical, 4)
                    .swipeActions(edge: .trailing) {
                        Button(phoneText(NoticeWords.dismiss), role: .destructive) { Task { await model.dismiss(n.id) } }
                    }
                }
            }
            .overlay { if model.notices.isEmpty { ContentUnavailableView { Label(phoneText(NoticeWords.title), moss: .info, size: 48) } } }
            .navigationTitle(phoneText(NoticeWords.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !letters.isAccessibilitySize, !model.notices.isEmpty {
                    ToolbarItem(placement: .cancellationAction) { dismissAll }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) }
            }
        }
        .task { await model.openedList() }
        // A notice that arrives while the list is open is seen at once too.
        .onChange(of: model.unseen) { _, now in if now > 0 { Task { await model.openedList() } } }
    }
}
