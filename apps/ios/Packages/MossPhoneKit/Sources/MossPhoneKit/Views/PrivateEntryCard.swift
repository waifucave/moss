import SwiftUI
import UIKit

/// This field is the only owner of the input before Save. No text binding,
/// draft, restoration identifier, undo history or custom keyboard.
@MainActor @Observable
final class PrivateInput {
    @ObservationIgnored weak var field: UITextField?
    /// Whether something stands in it, and whether that is too long: never what it is.
    private(set) var filled = false
    private(set) var tooLong = false

    func changed() {
        let count = field?.text?.utf16.count ?? 0
        if filled != (count > 0) { filled = count > 0 }
        if tooLong, count <= 8192 { tooLong = false }
    }

    func clear() {
        field?.text = nil
        field?.resignFirstResponder()
        changed()
    }

    /// Its page or card is gone: the value goes (`empty`).
    func forget() { if let field { Self.empty(field) } }

    /// Empties a field that is being taken down, once SwiftUI is done with that. Until then its views are half gone, and whatever asks for the first
    /// responder goes up through them and ends the app: `resignFirstResponder`, and UIKit itself while it sets a field's text. The keyboard goes with the field.
    static func empty(_ field: UITextField) { Task { @MainActor in field.text = nil } }

    func take() -> String? {
        guard let value = field?.text, !value.isEmpty else { clear(); return nil }
        clear()
        guard value.utf16.count <= 8192 else { tooLong = true; return nil }
        return value
    }
}

private final class EntryField: UITextField, UITextFieldDelegate {
    var onReturn: (() -> Void)?
    func textFieldShouldReturn(_ textField: UITextField) -> Bool { onReturn?(); return onReturn == nil }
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
    /// The keyboard's Done.
    var onReturn: (() -> Void)?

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
        field.onReturn = onReturn
        if onReturn != nil { field.returnKeyType = .done; field.enablesReturnKeyAutomatically = true; field.delegate = field }
        field.addAction(UIAction { [weak input] _ in input?.changed() }, for: .editingChanged)
        input.field = field
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) { (field as? EntryField)?.onReturn = onReturn }
    static func dismantleUIView(_ field: UITextField, coordinator: ()) {
        (field as? EntryField)?.onReturn = nil
        PrivateInput.empty(field)
    }
}

/// A bot asks for a secret: a card in the chat with the ground, the rim and the width of the others, and a field of its own.
struct PrivateEntryCard: View {
    let prompt: PrivatePrompt
    let entries: PrivateEntries
    /// The bot's own colour, which Save wears as every approval does.
    var accent: String?
    @Environment(\.demoExamples) private var examples
    @Environment(\.scenePhase) private var phase
    @Environment(\.cardsCovered) private var covered
    @Environment(\.drawerCoversPage) private var drawer
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme
    @State private var input = PrivateInput()
    /// The question mark was pressed: where the secret goes.
    @State private var tellsWhere = false

    private var saving: Bool { entries.sending.contains(prompt.id) }
    /// Nobody can take an answer now: what is typed stays in its field until the link is back.
    private var away: Bool { !entries.reached && !saving }
    private var note: String? {
        if away { return phoneText("Your environment can’t be reached right now.") }
        if input.tooLong { return phoneText("Enter a value up to 8,192 characters.") }
        return entries.failed.contains(prompt.id) ? phoneText("Couldn’t confirm your answer. Try again.") : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .top, spacing: 8) {
                    Text(verbatim: prompt.replacing ? phoneText("Replace {0}?", prompt.name) : phoneText("Save {0}?", prompt.name))
                        .font(.headline).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button { tellsWhere = true } label: {
                        MossGlyph(.help, size: 20).foregroundStyle(Theme.subtle).contentShape(Rectangle().inset(by: -12))
                    }
                    .buttonStyle(.plain).hoverEffect(.highlight)
                    .accessibilityLabel(phoneText("Where it is kept"))
                    .popover(isPresented: $tellsWhere, arrowEdge: .bottom) {
                        Text(verbatim: examples == nil ? phoneText("Kept in your keychain, not in the chat.") : phoneText("This is a demo. Nothing you type here is kept.")).font(.subheadline).padding(.horizontal, 16).padding(.vertical, 12)
                            .presentationCompactAdaptation(.popover)
                    }
                }
                Text(verbatim: prompt.purpose).font(.body).fixedSize(horizontal: false, vertical: true)
            }
            ZStack(alignment: .leading) {
                Text(verbatim: phoneText("Paste or type it here"))
                    .foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 8).opacity(input.filled ? 0 : 1)
                    .accessibilityHidden(true).allowsHitTesting(false)
                PrivateEntryField(input: input, onReturn: save)
                    .accessibilityHint(phoneText("Paste or type it here"))
                    .privacySensitive()
            }
                .padding(.horizontal, 15).frame(minHeight: 38)
                // A question's row (`OptionStyle`): its height, its corners, its ground.
                .background(Color(uiColor: .label).opacity(scheme == .dark ? 0.15 : 0.08), in: RoundedRectangle(cornerRadius: OptionStyle.radius, style: .continuous))
                .contentShape(Rectangle()).onTapGesture { input.field?.becomeFirstResponder() }
                .disabled(saving)
            if let note {
                Label(note, moss: .alert).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("private-entry-note")
            }
            (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))) {
                let waits = saving || away || !input.filled
                Button(action: save) {
                    Text(verbatim: saving ? phoneText("Saving") : phoneText("Save")).frame(maxWidth: .infinity).foregroundStyle(waits ? Theme.subtle : CardPalette.answer(accent, .ink))
                }
                .modifier(CardButtonLook(filled: !waits)).tint(waits ? Theme.subtle : CardPalette.answer(accent)).disabled(waits)
                Button { input.clear(); Task { await entries.refuse(prompt) } } label: {
                    Text(verbatim: phoneText("Not now")).frame(maxWidth: .infinity).foregroundStyle(Theme.subtle)
                }
                .modifier(CardButtonLook(filled: false)).tint(Theme.subtle).disabled(saving || away)
            }
        }
        .padding(16)
        .frame(maxWidth: UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 420, alignment: .leading)
        .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous))
        .bubbleRim()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("private-entry-card")
        .onChange(of: phase) { _, state in if state != .active { input.clear() } }
        .onChange(of: covered || drawer) { _, hidden in if hidden { input.clear() } }
        .onDisappear { input.forget() }
    }

    private func save() {
        guard phase == .active, !covered, !drawer else { input.clear(); return }
        guard !saving, !away, let value = input.take() else { return }
        Task { await entries.submit(prompt, value: value) }
    }
}
