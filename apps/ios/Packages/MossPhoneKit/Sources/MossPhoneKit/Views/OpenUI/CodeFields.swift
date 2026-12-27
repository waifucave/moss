import SwiftUI
import OpenUI

/// Fields and the buttons that send them: a press sends each field as a 'Label: value' line.
@OpenUIName("Form")
@OpenUIComponent
struct CWForm: View {
    var name: String
    var fields: [CWFormControl]
    var buttons: VAButtons
    @State private var lines = VisualFormLines()

    var body: some View {
        let _ = lines.count(buttons: buttons.buttons.count)
        OpenUIForm(name.isEmpty ? phoneText("form") : name) { _ in
            VStack(alignment: .leading, spacing: 16) {
                ForEach(fields.indices, id: \.self) { i in
                    fields[i].environment(\.visualFieldIndex, i)
                }
                buttons
            }
        }
        .environment(\.visualForm, lines)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(name.isEmpty ? phoneText("form") : name)
    }
}

/// What a FormControl holds (the catalogue's union, in its order).
@OpenUIModel
enum CWFieldInput {
    case input(VAInput)
    case textArea(VATextArea)
    case select(VASelect)
    case radioGroup(VARadioGroup)
    case checkBoxGroup(VACheckBoxGroup)
    case slider(VASlider)
    case segments(CWSegments)
    case toggle(CWToggle)
    case datepicker(CWDatePicker)
    case suggest(CWSuggest)
}

/// A labelled field of a Form.
@OpenUIName("FormControl")
@OpenUIComponent
struct CWFormControl: View {
    var label: String
    var input: CWFieldInput
    var hint: String?
    @Environment(\.visualFieldIndex) private var index

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label).font(.subheadline.weight(.medium)).foregroundStyle(Color.primary).accessibilityHidden(true)
            Group {
                switch input {
                case .input(let v): v
                case .textArea(let v): v
                case .select(let v): v
                case .radioGroup(let v): v
                case .checkBoxGroup(let v): v
                case .slider(let v): v
                case .segments(let v): v
                case .toggle(let v): v
                case .datepicker(let v): v
                case .suggest(let v): v
                }
            }
            .environment(\.visualFieldSlot, VisualFieldSlot(label: label, index: index ?? 0))
            if let hint, !hint.isEmpty {
                Text(verbatim: hint).font(.footnote).foregroundStyle(VisualTheme.subtle)
            }
        }
    }
}

@OpenUIName("Segments")
@OpenUIComponent
struct CWSegments: View {
    var name: String
    var options: [VAOption]
    @OpenUIBinding var value: String?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        OpenUIFormField(name, value: $value) { field in
            let current = field.value ?? ""
            let selection = Binding(get: { current }, set: { field.value = $0 })
            let picker = Picker(slot?.label ?? name, selection: selection) {
                ForEach(options.indices, id: \.self) { i in Text(verbatim: options[i].shown).tag(options[i].value) }
            }
            Group {
                if size.isAccessibilitySize || options.map(\.shown).joined().count > 25 { picker.pickerStyle(.menu) }
                else { picker.pickerStyle(.segmented) }
            }
            .disabled(block.live)
            .visualFieldLine(slot: slot, fallbackLabel: name, words: options.first { $0.value == current }?.shown ?? current)
        }
    }
}

@OpenUIName("Toggle")
@OpenUIComponent
struct CWToggle: View {
    @Environment(\.colorScheme) private var scheme
    var name: String
    @OpenUIBinding var value: Bool?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot
    var body: some View {
        OpenUIFormField(name, value: $value) { field in
            Toggle(slot?.label ?? name, isOn: Binding(get: { field.value == true }, set: { field.value = $0 }))
                .labelsHidden().disabled(block.live)
                .tint(scheme == .dark ? Color(uiColor: .systemGray) : Color.primary)
                .visualFieldLine(slot: slot, fallbackLabel: name, words: field.value == true ? "Yes" : "No")
        }
    }
}

// Calendar days do not carry the device's current UTC offset.
struct CodeDay: View {
    let label: String
    @Binding var day: String
    @State private var choosing = false
    private var format: DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }
    var body: some View {
        let f = format
        VStack(alignment: .leading) {
            if day.isEmpty && !choosing {
                Button("Choose date") { day = f.string(from: Date()); choosing = true }
            } else {
                DatePicker(label, selection: Binding(get: { f.date(from: day) ?? Date() },
                    set: { day = f.string(from: $0) }), displayedComponents: .date).labelsHidden()
            }
        }
    }
}

@OpenUIName("DatePicker")
@OpenUIComponent
struct CWDatePicker: View {
    var name: String
    @OpenUIBinding var value: String?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot
    var body: some View {
        OpenUIFormField(name, value: $value) { field in
            CodeDay(label: slot?.label ?? name, day: Binding(get: { field.value ?? "" }, set: { field.value = $0 }))
                .disabled(block.live).visualFieldLine(slot: slot, fallbackLabel: name, words: field.value ?? "")
        }
    }
}

@OpenUIName("Suggest")
@OpenUIComponent
struct CWSuggest: View {
    var name: String
    var suggestions: [String]
    @OpenUIBinding var value: String?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot
    var body: some View {
        OpenUIFormField(name, value: $value) { field in
            let query = field.value ?? ""
            VStack(alignment: .leading) {
                TextField(slot?.label ?? name, text: Binding(get: { query }, set: { field.value = $0 })).textFieldStyle(.roundedBorder)
                VisualFlow {
                    ForEach(suggestions.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }.prefix(5), id: \.self) { s in
                        Button(s) { field.value = s }.buttonStyle(.bordered)
                    }
                }
            }.disabled(block.live).visualFieldLine(slot: slot, fallbackLabel: name, words: query)
        }
    }
}
