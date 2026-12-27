import SwiftUI

extension SessionRow {
    var canDeleteFromCode: Bool { kind == "coding" && isListed && sideOf == nil }

    var deletionDescription: String {
        let name = Sealed.visible((title?.isEmpty == false ? title : nil) ?? untitled)
        let identity = name + "\n" + Sealed.visible(computer) + " · " + id
        let scope = chat ? "All versions of this chat and its chat folder will be deleted." :
            (isProjectLead ? "This also deletes the project. " : "") + "Files in your working folders will stay."
        return identity + "\n\nWork will stop. Messages, attachments, outputs, side chats and the agents it started will be deleted for good. " + scope + " This can’t be undone."
    }
}

struct ConfirmSessionDeletion: ViewModifier {
    let model: SessionsListModel
    @Binding var target: SessionRow?
    @State private var refusal: String?

    func body(content: Content) -> some View {
        content.alert("Delete?", isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }), presenting: target) { row in
            Button("Delete", role: .destructive) {
                Task {
                    do { _ = try await model.delete(row, confirmed: true) }
                    catch let error as EnvironmentRefused { refusal = Sealed.visible(error.words) }
                    catch { refusal = "The environment didn’t confirm deletion. Check your session list." }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { row in Text(verbatim: row.deletionDescription) }
        .alert("Couldn’t delete the session", isPresented: Binding(get: { refusal != nil }, set: { if !$0 { refusal = nil } })) {
            Button("OK") { refusal = nil }
        } message: { Text(verbatim: refusal ?? "") }
    }
}

/// The sidebar is a scroll view. A horizontal row lets the drawer's pan yield while actions are in reach.
/// Swiping never issues a deletion. A button or its accessibility action always opens the same question.
struct SessionSwipeActions: ViewModifier {
    let row: SessionRow
    let enabled: Bool
    let archive: () -> Void
    let remove: () -> Void
    @State private var position: Int? = 0

    @ViewBuilder private var actions: some View {
        Button(row.archived == true ? "Restore" : "Archive", moss: row.archived == true ? .restore : .archive) {
            position = 0; archive()
        }
        Button("Delete", moss: .trash, role: .destructive) { position = 0; remove() }
            .accessibilityIdentifier("session-delete-action-" + row.id)
    }

    func body(content: Content) -> some View {
        if enabled {
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    content.containerRelativeFrame(.horizontal).id(0)
                        .contextMenu { actions }.accessibilityActions { actions }
                    HStack(spacing: 12) { actions }.buttonStyle(.bordered).labelStyle(.titleOnly)
                        .frame(minHeight: 44).padding(.trailing, 16).id(1)
                }.scrollTargetLayout()
            }
            .scrollIndicators(.hidden).scrollTargetBehavior(.viewAligned)
            .scrollPosition(id: $position).fixedSize(horizontal: false, vertical: true)
        } else { content }
    }
}
