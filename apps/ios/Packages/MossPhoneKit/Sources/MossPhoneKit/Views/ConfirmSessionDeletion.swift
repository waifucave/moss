import SwiftUI

extension SessionRow {
    var canDeleteFromCode: Bool { kind == "coding" && isListed && sideOf == nil }

    var deletionDescription: String {
        let name = Sealed.visible((title?.isEmpty == false ? title : nil) ?? phoneText(untitled))
        let identity = name + "\n" + Sealed.visible(computer) + " · " + id
        var sentences = [
            phoneText("Work will stop."),
            phoneText("Messages, attachments, outputs, side chats and the agents it started will be deleted for good.")
        ]
        if isProjectLead { sentences.append(phoneText("This also deletes the project.")) }
        sentences.append(chat ? phoneText("All versions of this chat and its chat folder will be deleted.") :
                             phoneText("Files in your working folders will stay."))
        sentences.append(phoneText("This can’t be undone."))
        return identity + "\n\n" + sentences.joined(separator: PhoneWords.current.language == "ja" ? "" : " ")
    }

    func deletionRefusal(_ reason: String) -> String {
        if reason == computer + " is offline, so this session can’t be deleted now." {
            return phoneText("{0} is offline, so this session can’t be deleted now.", Sealed.visible(computer))
        }
        return Sealed.visible(phoneText(reason))
    }
}

struct ConfirmSessionDeletion: ViewModifier {
    let model: SessionsListModel
    @Binding var target: SessionRow?
    @State private var refusal: String?

    func body(content: Content) -> some View {
        content.alert(phoneText("Delete?"), isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }), presenting: target) { row in
            Button(phoneText("Delete"), role: .destructive) {
                Task {
                    do { _ = try await model.delete(row, confirmed: true) }
                    catch let error as EnvironmentRefused { refusal = row.deletionRefusal(error.words) }
                    catch {
                        refusal = [phoneText("The environment didn’t confirm deletion."), phoneText("Check your session list.")]
                            .joined(separator: PhoneWords.current.language == "ja" ? "" : " ")
                    }
                }
            }
            Button(phoneText("Cancel"), role: .cancel) {}
        } message: { row in Text(verbatim: row.deletionDescription) }
        .alert(phoneText("Couldn’t delete the session"), isPresented: Binding(get: { refusal != nil }, set: { if !$0 { refusal = nil } })) {
            Button(phoneText("OK")) { refusal = nil }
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
        Button(row.archived == true ? phoneText("Restore") : phoneText("Archive"), moss: row.archived == true ? .restore : .archive) {
            position = 0; archive()
        }
        Button(phoneText("Delete"), moss: .trash, role: .destructive) { position = 0; remove() }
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
