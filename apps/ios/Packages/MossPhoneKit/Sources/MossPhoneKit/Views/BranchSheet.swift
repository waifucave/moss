import SwiftUI

/// Going on from an answer in a new session: where it works. The session itself stays as it is, whichever is chosen.
struct BranchSheet: View {
    let model: BranchModel
    /// Shows the new session.
    let open: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 260

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                Text(phoneText(Branches.title)).font(.headline).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader).padding(.bottom, 8)
                ForEach(model.places) { place in
                    Button {
                        Task {
                            guard let id = await model.go(place) else { return }
                            dismiss()
                            open(id)
                        }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 14) {
                            MossGlyph(place.icon, size: 22).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 6 }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(phoneText(place.name)).font(.body)
                                Text(phoneText(place.about)).font(.subheadline).foregroundStyle(Theme.subtle)
                            }
                            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            if model.going == place { ProgressView() }
                        }
                        .padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading).contentShape(.rect)
                    }
                    .buttonStyle(.plain).disabled(model.going != nil)
                    .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
                    .accessibilityLabel(phoneText(place.name)).accessibilityValue(phoneText(place.about))
                    .accessibilityIdentifier("branch-" + place.rawValue)
                }
                if let note = model.note {
                    Text(phoneText(note)).font(.subheadline).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 4).accessibilityIdentifier("branch-refused")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24).padding(.top, 28).padding(.bottom, 16)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .tint(.primary)
        .presentationDetents([.height(height)]).presentationDragIndicator(.visible)
        // Its words stand over a conversation: a bright bubble doesn't shine through them.
        .presentationBackground(Color(uiColor: .systemBackground))
        .accessibilityElement(children: .contain).accessibilityIdentifier("branch-sheet")
    }
}

/// A press of "Branch off", of the mark under an answer, or `/fork`: with a choice of place it is asked, else the new session is made at once.
/// Either way it opens; one that couldn't be made says why, and can be tried again there.
struct BranchesOff: ViewModifier {
    let model: ConversationModel
    @Environment(\.sessionControls) private var session
    @State private var asked: BranchModel?
    /// Made at once, with nothing to choose: a second press meanwhile makes no second one.
    @State private var going = false

    func body(content: Content) -> some View {
        content
            .onChange(of: session != nil, initial: true) { _, there in model.opensSessions = there }
            .onChange(of: model.branching) { _, from in
                guard let from else { return }
                model.branching = nil
                guard let session, let client = session.client, let can = model.branches, !going else { return }
                let branch = BranchModel(session: session.row.id, seq: from.seq, places: Branches.places(session.row, from: can), client: client)
                guard branch.places.count == 1 else { asked = branch; return }
                going = true
                Task {
                    defer { going = false }
                    if let id = await branch.go(branch.places[0]) { open(id) } else { asked = branch }
                }
            }
            .sheet(item: $asked) { BranchSheet(model: $0, open: open) }
    }
    private func open(_ id: String) { session?.opens(.version(id, at: nil, unsent: nil)) }
}
