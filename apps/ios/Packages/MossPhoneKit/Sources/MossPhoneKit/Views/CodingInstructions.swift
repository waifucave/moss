import SwiftUI

struct CodingInstructions: View {
    let client: EngineClient
    @State private var folders: AgentInstructions?
    @State private var failed = false
    var body: some View {
        List {
            if let folders {
                Section("On the linked environment") {
                    NavigationLink("Personal instructions") {
                        TextEditorPage(client: client, project: nil, note: nil, title: phoneText("Personal instructions"))
                    }
                }
                ForEach(folders.projects) { folder in
                    Section {
                        Text(Sealed.visible(folder.project)).font(.footnote).foregroundStyle(Theme.subtle).textSelection(.enabled)
                        NavigationLink(Sealed.visible(folder.file ?? "MOSS.md")) {
                            TextEditorPage(client: client, project: folder.project, note: nil, title: folder.file ?? "MOSS.md")
                        }
                        ForEach(folder.notes, id: \.self) { name in
                            NavigationLink(Sealed.visible(name)) {
                                TextEditorPage(client: client, project: folder.project, note: name, title: name)
                            }
                        }
                    } header: { Text(Sealed.visible(folder.name)) }
                }
            } else if failed { Text("Couldn’t load instructions.") }
            else { ProgressView() }
        }
        .navigationTitle("Instructions and memory").navigationBarTitleDisplayMode(.inline)
        .task { await load() }.refreshable { await load() }
    }
    private func load() async {
        do { folders = try await client.instructionFolders(); failed = false }
        catch { failed = !Task.isCancelled }
    }
}

private struct TextEditorPage: View {
    let client: EngineClient
    let project, note: String?
    let title: String
    @Environment(\.dismiss) private var dismiss
    @State private var original: String?
    @State private var draft = ""
    @State private var error: String?
    @State private var busy = false
    @State private var removing = false
    var body: some View {
        Form {
            if let original {
                Section {
                    TextEditor(text: $draft).frame(minHeight: 230).autocorrectionDisabled().textInputAutocapitalization(.never)
                    Button("Save") { save(draft) }.disabled(draft == original || draft.utf16.count > 65_536)
                } footer: {
                    Text(draft.utf16.count > 65_536 ? phoneText("This text is too long to save here.") : phoneText("Changes apply from the next message."))
                }
                if note != nil { Button("Remove note", role: .destructive) { removing = true } }
            } else if error == nil { ProgressView() }
            if let error { Text(error) }
        }
        .navigationTitle(Sealed.visible(title)).navigationBarTitleDisplayMode(.inline)
        .disabled(busy)
        .task {
            do {
                let text = try await client.instructionText(project: project, note: note)
                if !Task.isCancelled { original = text; draft = text }
            } catch { if !Task.isCancelled { self.error = phoneText("Couldn’t read this file.") } }
        }
        .confirmationDialog("Remove this note from memory?", isPresented: $removing, titleVisibility: .visible) {
            Button("Remove note", role: .destructive) { save(nil) }
        }
    }

    private func save(_ value: String?) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await client.saveInstructions(project: project, note: note, text: value); dismiss() }
            catch { self.error = phoneText("Couldn’t save changes. Your text is still here.") }
        }
    }
}
