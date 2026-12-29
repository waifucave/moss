import SwiftUI
import UIKit

/// A text file being changed, in its colours, with Save. A file that changed on the environment meanwhile is asked about, never written over unseen,
/// and unsaved words are asked about before they go.
struct FileEditor: View {
    @Bindable var edit: FileEdit
    /// Back to the file as it is read.
    let done: () -> Void
    @Environment(\.codeAppearance) private var appearance
    @Environment(\.scenePhase) private var scene
    @State private var leaving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group {
                if edit.failed { note(phoneText("The environment didn’t confirm the save. Your changes are still here.")) }
                if let why = edit.refused { note(phoneText(Sealed.visible(why))) }
                if edit.tooLarge { note(phoneText("This file is too large to save from here.")) }
                if edit.hidden { note(phoneText("Has hidden characters")) }
                if edit.dirty, !edit.failed, edit.refused == nil, !edit.tooLarge { note(phoneText("Unsaved changes")) }
            }
            CodeEditor(edit: edit, language: (edit.path as NSString).pathExtension, theme: appearance?.theme ?? "theme", name: appearance?.name)
                .id(edit.version)
                // A save may wait for an answer on the environment the folder is on.
                .overlay(alignment: .top) { if edit.saving { ProgressView().padding(8).allowsHitTesting(false) } }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(edit.dirty ? phoneText("Cancel") : phoneText("Close")) { if edit.dirty { leaving = true } else { done() } }
                    .accessibilityIdentifier("edit-close")
                    .confirmationDialog(phoneText("Save your changes to {0}?", Sealed.visible(edit.name)), isPresented: $leaving, titleVisibility: .visible) {
                        Button("Save") { Task { if await edit.save() { done() } } }.disabled(edit.tooLarge)
                        Button("Don’t save", role: .destructive) { done() }
                        Button("Keep editing", role: .cancel) {}
                    }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { Task { await edit.save() } }.disabled(!edit.maySave)
                    .keyboardShortcut("s").accessibilityIdentifier("edit-save")
            }
        }
        // A pull on the sheet never takes unsaved words with it.
        .interactiveDismissDisabled(edit.dirty)
        .alert(phoneText(edit.clash == .gone ? "This file isn’t there any more" : "This file changed since you opened it"),
               isPresented: Binding(get: { edit.clash != nil }, set: { if !$0 { edit.clash = nil } }), presenting: edit.clash) { clash in
            if clash == .gone { Button("Save it again") { Task { await edit.save(replace: true) } } }
            else {
                Button("Replace with mine", role: .destructive) { Task { await edit.save(replace: true) } }
                Button("Drop mine and load the new one", role: .destructive) { Task { await edit.reload() } }
            }
            Button("Keep editing", role: .cancel) {}
        } message: { _ in Text("Your changes aren’t saved yet.") }
        .task(id: scene) {
            while scene == .active, !Task.isCancelled {
                await edit.look()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func note(_ words: String) -> some View {
        Text(words).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16).padding(.vertical, 6)
    }
}

/// The system's text view for code: nothing is corrected or replaced as it is typed, and Command-F finds in it.
private struct CodeEditor: UIViewRepresentable {
    let edit: FileEdit
    let language, theme: String
    let name: String?

    func makeCoordinator() -> Writer { Writer(edit) }
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: false)
        view.delegate = context.coordinator
        view.autocorrectionType = .no; view.autocapitalizationType = .none; view.spellCheckingType = .no
        view.smartQuotesType = .no; view.smartDashesType = .no; view.smartInsertDeleteType = .no
        view.inlinePredictionType = .no
        view.isFindInteractionEnabled = true
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear; view.tintColor = .label
        view.textContainerInset = UIEdgeInsets(top: 8, left: 11, bottom: 24, right: 11)
        view.font = font; view.textColor = .label
        view.text = edit.text
        view.accessibilityLabel = phoneText("File text"); view.accessibilityIdentifier = "file-editor"
        context.coordinator.colour(view, language, theme, at: .now())
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.language = language; context.coordinator.theme = theme
        if view.font != font { view.font = font; context.coordinator.colour(view, language, theme, at: .now()) }
    }
    private var font: UIFont {
        let size = UIFont.preferredFont(forTextStyle: .footnote).pointSize
        if let name, let own = UIFont(name: name, size: UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 13)) { return own }
        return UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular), maximumPointSize: max(13, size))
    }

    @MainActor
    final class Writer: NSObject, UITextViewDelegate {
        let edit: FileEdit
        var language = "", theme = ""
        private var next: DispatchWorkItem?
        init(_ edit: FileEdit) { self.edit = edit }
        func textViewDidChange(_ view: UITextView) {
            edit.text = view.text
            colour(view, language, theme, at: .now() + 0.2)
        }
        /// The colours follow what is typed, a moment later; nothing else of the text changes.
        func colour(_ view: UITextView, _ language: String, _ theme: String, at time: DispatchTime) {
            self.language = language; self.theme = theme
            next?.cancel()
            let work = DispatchWorkItem { [weak view] in
                MainActor.assumeIsolated {
                    guard let view, view.markedTextRange == nil else { return }
                    let storage = view.textStorage, all = NSRange(location: 0, length: storage.length)
                    storage.beginEditing()
                    storage.addAttribute(.foregroundColor, value: UIColor.label, range: all)
                    if theme != "plain" {
                        for (kind, range) in CodeColours.pieces(view.text, language) ?? [] where NSMaxRange(range) <= all.length {
                            storage.addAttribute(.foregroundColor, value: CodeColours.colour(kind, theme: theme), range: range)
                        }
                    }
                    storage.endEditing()
                }
            }
            next = work
            DispatchQueue.main.asyncAfter(deadline: time, execute: work)
        }
    }
}
