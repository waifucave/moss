import SwiftUI
import UIKit

/// A text file being changed, in its colours, with Save. A file that changed on the environment meanwhile is asked about, never written over unseen,
/// and unsaved words are asked about before they go.
struct FileEditor: View {
    @Bindable var edit: FileEdit
    /// Leaves the page while a save is on its way: it goes on.
    let away: () -> Void
    /// Back to the file as it is read.
    let done: () -> Void
    @Environment(\.waitingCards) private var cards
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.codeAppearance) private var appearance
    @Environment(\.scenePhase) private var scene
    @State private var leaving = false
    @Environment(\.dynamicTypeSize) private var letters

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group {
                if edit.failed { note(phoneText("The environment didn’t confirm the save. Your changes are still here.")) }
                if edit.saving || edit.unanswered, cards.contains(where: { $0.asksToWrite(edit.path, in: edit.session) }) {
                    HStack {
                        note(phoneText("This save waits for your answer."))
                        Spacer(minLength: 0)
                        // The card stands in the session, under this page.
                        Button("Show") { sessions.showCard() }.buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).padding(.trailing, 16)
                            .accessibilityIdentifier("edit-answer")
                    }
                } else if edit.unanswered { note(phoneText("No answer came yet: this save may still wait for yours. Your changes are still here.")) }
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
                // What is on its way can't be called back: nothing is asked then.
                BarButton(words: edit.dirty && !edit.saving ? phoneText("Cancel") : phoneText("Close"), sign: .close, large: letters.isAccessibilitySize) { if edit.saving { away() } else if edit.dirty { leaving = true } else { done() } }
                    .accessibilityIdentifier("edit-close")
                    // In the middle of the page: hung from this button an iPad gives it a narrow strip, which cuts the largest letters.
                    .alert(phoneText("Save your changes to {0}?", Sealed.visible(edit.name)), isPresented: $leaving) {
                        Button("Save") { Task { if await edit.save(), !edit.dirty { done() } } }.disabled(edit.tooLarge)
                        Button("Don’t save", role: .destructive) { done() }
                        Button("Keep editing", role: .cancel) {}
                    }
            }
            ToolbarItem(placement: .confirmationAction) {
                BarButton(words: phoneText("Save"), sign: .check, large: letters.isAccessibilitySize) { Task { await edit.save() } }.disabled(!edit.maySave)
                    .keyboardShortcut("s").accessibilityIdentifier("edit-save")
            }
        }
        // A pull on the sheet never takes unsaved words with it.
        .interactiveDismissDisabled(edit.dirty && !edit.saving)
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

extension EnvironmentValues {
    /// The cards that wait for the person now.
    @Entry var waitingCards: [Card] = []
}

/// A panel over a session leaves when the person asks for the card that stands in it.
struct LeavesForCard: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionsListModel.self) private var sessions
    func body(content: Content) -> some View { content.onChange(of: sessions.cardAsked) { dismiss() } }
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
