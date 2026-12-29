import SwiftUI

/// The folders a session or chat works in beside its own: the ones it has, each to take back, and the ones to give it.
struct FoldersSheet: View {
    @State private var model: FoldersModel
    @Environment(\.dismiss) private var dismiss
    init(row: SessionRow, client: EngineClient) { _model = State(initialValue: FoldersModel(row: row, client: client)) }
    private var kind: String { model.row.chat ? phoneText("chat") : phoneText("session") }

    var body: some View {
        NavigationStack {
            List {
                if let given = model.given {
                    if !given.isEmpty {
                        Section {
                            ForEach(given, id: \.self) { path in
                                HStack(spacing: 12) {
                                    name(path)
                                    Spacer(minLength: 8)
                                    Button("Remove") { Task { await model.remove(path) } }
                                        .buttonStyle(.plain).foregroundStyle(Theme.subtle).frame(minHeight: 44)
                                        .accessibilityLabel(phoneText("Remove {0}", FoldersModel.words(path)))
                                }
                            }
                        } header: { FormHeader(phoneText("In this {0}", kind)) } footer: { Text(phoneText("The {0} reads and changes the files in them. Removing one leaves the folder as it is.", kind)).foregroundStyle(Theme.subtle) }
                    }
                    Section {
                        ForEach(model.offered, id: \.self) { path in
                            Button { Task { await model.add(path) } } label: {
                                HStack(spacing: 12) { name(path); Spacer(minLength: 8); MossGlyph(.plus, size: 18).foregroundStyle(Theme.subtle) }.contentShape(.rect)
                            }
                            .buttonStyle(.plain).accessibilityLabel(phoneText("Add {0}", FoldersModel.words(path)))
                        }
                        HStack(spacing: 12) {
                            TextField("Another folder: type or paste a path", text: $model.typed, prompt: Text("Folder path").foregroundStyle(Theme.subtle), axis: .vertical)
                                .textInputAutocapitalization(.never).autocorrectionDisabled().font(.system(.body, design: .monospaced))
                                .accessibilityIdentifier("folder-path")
                            if !model.typed.isEmpty { Button("Add") { Task { await model.addTyped() } }.buttonStyle(.plain).frame(minHeight: 44) }
                        }
                    } header: { FormHeader(phoneText("Add a folder on {0}", model.row.computer)) } footer: {
                        if let why = model.refused { Text(why).foregroundStyle(Theme.subtle).accessibilityIdentifier("folder-refused") }
                    }
                } else { ProgressView().frame(maxWidth: .infinity) }
            }
            .scrollContentBackground(.hidden).disabled(model.busy)
            .navigationTitle("Folders").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(.primary)
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(!model.typed.isEmpty)
        // Its words stand over a conversation: a bright bubble doesn't shine through them.
        .presentationBackground(Color(uiColor: .systemBackground))
        .task { await model.load() }
        .accessibilityIdentifier("folders-sheet")
    }
    private func name(_ path: String) -> some View {
        HStack(spacing: 12) { MossGlyph(.folder); Text(Sealed.visible(FoldersModel.words(path))).fadesWhenLong(wrapLines: 2) }
    }
}
