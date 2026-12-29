import SwiftUI
import UIKit

/// This field is the only owner of the input before Save. No text binding,
/// draft, restoration identifier, undo history or custom keyboard.
@MainActor
final class PrivateInput {
    weak var field: UITextField?

    func clear() {
        field?.text = nil
        field?.resignFirstResponder()
    }

    /// Its page or card is gone: the value goes (`empty`).
    func forget() { if let field { Self.empty(field) } }

    /// Empties a field that is being taken down, once SwiftUI is done with that. Until then its views are half gone, and whatever asks for the first
    /// responder goes up through them and ends the app: `resignFirstResponder`, and UIKit itself while it sets a field's text. The keyboard goes with the field.
    static func empty(_ field: UITextField) { Task { @MainActor in field.text = nil } }

    func take() -> String? {
        defer { clear() }
        guard let value = field?.text, !value.isEmpty, value.utf16.count <= 8192 else { return nil }
        return value
    }
}

private final class EntryField: UITextField {
    override var undoManager: UndoManager? { nil }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        guard action == #selector(UIResponderStandardEditActions.paste(_:)) else { return false }
        return super.canPerformAction(action, withSender: sender)
    }
}

struct PrivateEntryField: UIViewRepresentable {
    let input: PrivateInput
    var label = phoneText("Private value")
    var placeholder: String?

    func makeUIView(context: Context) -> UITextField { makeField() }

    func makeField() -> UITextField {
        let field = EntryField()
        field.isSecureTextEntry = true
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.inlinePredictionType = .no
        field.textDragInteraction?.isEnabled = false
        field.writingToolsBehavior = .none
        field.textContentType = nil
        field.adjustsFontForContentSizeCategory = true
        field.font = .preferredFont(forTextStyle: .body)
        field.accessibilityLabel = label
        if let placeholder { field.attributedPlaceholder = NSAttributedString(string: placeholder, attributes: [.foregroundColor: UIColor(Theme.subtle)]) }
        field.accessibilityIdentifier = "private-entry-field"
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        input.field = field
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {}
    static func dismantleUIView(_ field: UITextField, coordinator: ()) {
        PrivateInput.empty(field)
    }
}

struct PrivateEntryCard: View {
    let prompt: PrivatePrompt
    let requester: String
    let entries: PrivateEntries
    @Environment(\.scenePhase) private var phase
    @Environment(\.cardsCovered) private var covered
    @Environment(\.drawerCoversPage) private var drawer
    @State private var input = PrivateInput()
    @State private var later = false
    @State private var invalid = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Private request from " + requester, moss: .lock)
                .font(.subheadline.weight(.semibold))
            if later {
                Button("Enter privately") { later = false }
                    .frame(minHeight: 44)
            } else {
                Text(verbatim: (prompt.replacing ? phoneText("Replace ") : phoneText("Save ")) + prompt.name)
                    .font(.headline).accessibilityAddTraits(.isHeader)
                Text(verbatim: prompt.purpose).fixedSize(horizontal: false, vertical: true)
                Text("Saved to your environment’s keychain. The value stays out of chat and isn’t sent to the model.")
                    .font(.footnote).foregroundStyle(Theme.subtle)
                if entries.sending.contains(prompt.id) {
                    ProgressView("Saving").frame(minHeight: 44)
                } else {
                    PrivateEntryField(input: input)
                        .privacySensitive()
                        .padding(.horizontal, 12).frame(minHeight: 48)
                        .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 12))
                    if invalid {
                        Text("Enter a value up to 8,192 characters.").font(.footnote)
                    } else if entries.failed.contains(prompt.id) {
                        Text("Couldn’t confirm the save. Check the environment before trying again.").font(.footnote)
                    }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { actions }.fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading) { actions }
                    }
                }
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: 20)).cardRim(20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("private-entry-card")
        .onChange(of: phase) { _, state in if state != .active { input.clear() } }
        .onChange(of: covered || drawer) { _, hidden in if hidden { input.clear() } }
        .onDisappear { input.forget() }
    }

    @ViewBuilder private var actions: some View {
        Button("Save") {
            guard phase == .active, !covered, !drawer else { input.clear(); return }
            guard let value = input.take() else { invalid = true; return }
            invalid = false
            Task { await entries.submit(prompt, value: value) }
        }.buttonStyle(.borderedProminent).controlSize(.large)
        Button("Not now") {
            // Null would cancel the tool on every device. Defer only here.
            input.clear()
            invalid = false
            later = true
        }.buttonStyle(.bordered).controlSize(.large)
    }
}

struct PrivateEntryCards: View {
    let bot: Bot
    let entries: PrivateEntries

    var body: some View {
        ForEach(entries.prompts.filter { $0.bot == bot.id }) { prompt in
            PrivateEntryCard(prompt: prompt, requester: bot.name, entries: entries)
                .id(prompt)
        }
        if let receipt = entries.saved[bot.id] {
            Label(phoneText("Saved"), moss: .checkCircle)
                .font(.subheadline.weight(.medium)).padding(16)
                .accessibilityIdentifier("private-entry-saved")
                .task(id: receipt) {
                    do { try await Task.sleep(for: .seconds(5)) } catch { return }
                    if entries.saved[bot.id] == receipt { entries.dismissReceipt(for: bot.id) }
                }
                .onDisappear { entries.dismissReceipt(for: bot.id) }
        }
    }
}
