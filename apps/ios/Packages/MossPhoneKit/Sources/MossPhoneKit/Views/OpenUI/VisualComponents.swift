import OpenUI
import SwiftUI

// MOSS's OpenUI Lang components, drawn natively: the desktop's catalogue (plugins/moss/plugins/conversation/client/
// openui/catalog.ts) under the same names, with the same props in the same positional order, so a block a bot writes
// draws on the phone as on the desktop. Each type's `///` summary is the catalogue's description, word for word (it is
// what the spec carries); a prop carries no `///` comment (the catalogue gives its props none). Swift names are
// prefixed `VA` so they never clash with SwiftUI's own (Button, List, Table, Slider, Form).
//
// Everything the bot wrote is drawn as text: no HTML, no image, no colour of the bot's. Colours are the theme's.
// A press goes through the block's gate (VisualPress.swift); fields and buttons wait while the block is live.

// MARK: Layout and text

/// The catalogue's colour names, in its order.
enum VAColor: String, OpenUIChoice {
    case gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris
}

/// The box everything sits in: the root of every program. color sets the whole card's accent (its first chart series, primary buttons and figures). Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands.
@OpenUIName("Card")
@OpenUIComponent
struct VACard: View {
    var children: OpenUIChildren
    var color: VAColor?
    @Environment(\.visualAccent) private var inherited
    var body: some View {
        // A card's own colour (by name) replaces the bot's for everything in it; with none, the bot's stands.
        VStack(alignment: .leading, spacing: 12) { children }
            .environment(\.visualAccent, color?.rawValue ?? inherited)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(VisualTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(VisualTheme.hairline, lineWidth: 0.5))
    }
}

/// A card's title, with an optional line under it.
@OpenUIName("CardHeader")
@OpenUIComponent
struct VACardHeader: View {
    var title: String
    var subtitle: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title).font(.headline).foregroundStyle(Color.primary).accessibilityAddTraits(.isHeader)
            if let subtitle, !subtitle.isEmpty {
                Text(verbatim: subtitle).font(.subheadline).foregroundStyle(VisualTheme.subtle)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// TextContent's sizes (the catalogue's enum, in its order).
enum VATextSize: String, OpenUIChoice {
    case small
    case `default`
    case large
}

/// A paragraph of text; it takes inline Markdown: bold, italic, code, links (no headings, lists or code blocks).
@OpenUIName("TextContent")
@OpenUIComponent
struct VATextContent: View {
    var text: String
    var size: VATextSize?
    var body: some View {
        VisualInlineText(text: text)
            .font(size == .small ? .footnote : size == .large ? .title3 : .body)
            .foregroundStyle(Color.primary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Callout's variants (the catalogue's enum, in its order).
enum VACalloutVariant: String, OpenUIChoice {
    case info, success, warning, error
}

/// A short highlighted note; title and description take inline Markdown: bold, italic, code, links. Its variant gives its meaning.
@OpenUIName("Callout")
@OpenUIComponent
struct VACallout: View {
    var title: String
    var description: String?
    var variant: VACalloutVariant?
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 1.5).fill(VisualTheme.calloutBar(variant ?? .info)).frame(width: 3).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                VisualInlineText(text: title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.primary)
                if let description, !description.isEmpty {
                    VisualInlineText(text: description).font(.subheadline).foregroundStyle(Color.primary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(VisualTheme.controlFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// A value that is a string or a number (`string | number`), shown as its words.
@OpenUIModel
enum VAScalar {
    case text(String)
    case number(Double)

    var words: String {
        switch self {
        case .text(let s): return s
        case .number(let n): return VisualWords.number(n)
        }
    }
}

/// One figure with its label, e.g. a total or a result. color sets the figure's colour (the card's accent when left out). Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands.
@OpenUIName("Stat")
@OpenUIComponent
struct VAStat: View {
    var label: String
    var value: VAScalar
    var color: VAColor?
    @Environment(\.visualAccent) private var inherited
    var body: some View {
        // The figure wears its own colour, else the card's accent, else the text's colour.
        let figure = (color?.rawValue ?? inherited).map { CardPalette.color($0) } ?? Color.primary
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: label).font(.caption).foregroundStyle(VisualTheme.subtle)
            Text(verbatim: value.words).font(.title2.weight(.semibold)).foregroundStyle(figure).monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }
}

/// A thin line between sections.
@OpenUIName("Separator")
@OpenUIComponent
struct VASeparator: View {
    var body: some View { Divider().accessibilityHidden(true) }
}

/// Stack's directions (the catalogue's enum, in its order).
enum VADirection: String, OpenUIChoice {
    case row, column
}

/// Lays its children out in a row or a column.
@OpenUIName("Stack")
@OpenUIComponent
struct VAStack: View {
    var children: OpenUIChildren
    var direction: VADirection?
    var body: some View {
        if direction == .row {
            VisualFlow(spacing: 8) { children }
        } else {
            VStack(alignment: .leading, spacing: 10) { children }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: Lists, tables and charts

/// A list of rows.
@OpenUIName("List")
@OpenUIComponent
struct VAList: View {
    var items: [VAListItem]
    var ordered: Bool?
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(items.indices, id: \.self) { i in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: ordered == true ? "\(i + 1)." : "\u{2022}")
                        .font(.subheadline).foregroundStyle(VisualTheme.subtle)
                        .frame(minWidth: 16, alignment: .trailing)
                        .accessibilityHidden(ordered != true)
                    items[i]
                }
            }
        }
    }
}

/// One row of a List; title and subtitle take inline Markdown: bold, italic, code, links (links show as plain text in a pressable row); with an action it is pressable.
@OpenUIName("ListItem")
@OpenUIComponent
struct VAListItem: View {
    var title: String
    var subtitle: String?
    var action: OpenUIActionPlan?
    @Environment(\.visualBlock) private var block
    @Environment(\.openUITrigger) private var trigger

    var body: some View {
        if action == nil {
            words(host: nil).frame(maxWidth: .infinity, alignment: .leading)
        } else {
            let to = VisualLinks.destination(action, shown: title)
            let allowed = VisualLinks.sends(action) ? block.canSend : VisualLinks.opens(action) ? (block.canOpen && to != nil) : true
            SwiftUI.Button {
                block.press(title) { trigger(title, action, validateForm: false) }
            } label: {
                HStack {
                    words(host: to?.host)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right").font(.footnote).foregroundStyle(VisualTheme.subtle).accessibilityHidden(true)
                }
                .padding(.vertical, 6).padding(.horizontal, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(VisualTheme.controlFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(UndimmedButtonStyle())
            .disabled(block.live || title.isEmpty || !allowed)
            .opacity(block.live || title.isEmpty || !allowed ? VisualTheme.waitingOpacity : 1)
            .accessibilityLabel(to?.host.map { "\(VisualInline.spoken(title)) (\($0))" } ?? VisualInline.spoken(title))
            .accessibilityHint(to?.url.absoluteString ?? "")
        }
    }

    /// The row's words: inline Markdown, a link in it a link in a plain row and its words (and host) in a pressable one.
    private func words(host: String?) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 0) {
                VisualInlineText(text: title, links: action == nil).font(.subheadline).foregroundStyle(Color.primary)
                if let host { VisualHost(host: host) }
            }
            if let subtitle, !subtitle.isEmpty {
                VisualInlineText(text: subtitle, links: action == nil).font(.footnote).foregroundStyle(VisualTheme.subtle)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A table: column headers, then rows of cells in the same order; text cells take inline Markdown: bold, italic, code, links.
@OpenUIName("Table")
@OpenUIComponent
struct VATable: View {
    var headers: [String]
    var rows: [OpenUIValue]
    var body: some View {
        let cells = rows.compactMap(\.arrayValue)
        let columns = max(headers.count, cells.map(\.count).max() ?? 0)
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                if !headers.isEmpty {
                    GridRow {
                        ForEach(0..<columns, id: \.self) { c in
                            Text(verbatim: c < headers.count ? headers[c] : "")
                                .font(.footnote.weight(.semibold)).foregroundStyle(Color.primary)
                                .accessibilityAddTraits(.isHeader)
                        }
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                }
                ForEach(cells.indices, id: \.self) { r in
                    GridRow {
                        ForEach(0..<columns, id: \.self) { c in
                            let cell = c < cells[r].count ? cells[r][c] : OpenUIValue.null
                            let shown: AnyView = cell.stringValue.map { AnyView(VisualInlineText(text: $0)) } ?? AnyView(Text(verbatim: VisualWords.of(cell)))
                            shown
                                .font(.footnote).foregroundStyle(Color.primary)
                                .monospacedDigit()
                                .gridColumnAlignment(cell.numberValue != nil ? .trailing : .leading)
                        }
                    }
                }
            }
            .fixedSize()
            .padding(.vertical, 2)
        }
    }
}

/// One named row of numbers for a chart, one per label. color sets this series' colour; without it the first series wears the card's accent and the rest take the next colours in a fixed order. Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands.
@OpenUIName("Series")
@OpenUIModel
struct VASeries {
    var name: String
    var values: [Double]
    var color: VAColor?
}

/// Bars per label; several series sit side by side.
@OpenUIName("BarChart")
@OpenUIComponent
struct VABarChart: View {
    var labels: [String]
    var series: [VASeries]
    var title: String?
    var body: some View { VisualChart(kind: .bar, labels: labels, series: series, title: title) }
}

/// Lines across the labels, one per series.
@OpenUIName("LineChart")
@OpenUIComponent
struct VALineChart: View {
    var labels: [String]
    var series: [VASeries]
    var title: String?
    var body: some View { VisualChart(kind: .line, labels: labels, series: series, title: title) }
}

// MARK: Buttons and forms

/// Button's variants (the catalogue's enum, in its order).
enum VAButtonVariant: String, OpenUIChoice {
    case primary, secondary
}

/// A button. Pressing it sends its label as the person's message unless its action says otherwise. color fills a primary button and outlines a secondary one (the card's accent when left out). Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands.
@OpenUIName("Button")
@OpenUIComponent
struct VAButton: View {
    var label: String
    var action: OpenUIActionPlan?
    var variant: VAButtonVariant?
    var color: VAColor?
    @Environment(\.visualAccent) private var inherited
    @Environment(\.visualBlock) private var block
    @Environment(\.visualForm) private var form
    @Environment(\.openUITrigger) private var trigger

    var body: some View {
        let to = VisualLinks.destination(action, shown: label)
        let allowed = VisualLinks.sends(action) ? block.canSend : VisualLinks.opens(action) ? (block.canOpen && to != nil) : true
        let primary = (variant ?? (form != nil ? .primary : .secondary)) == .primary
        // A primary button is filled with its own colour, else the card's accent, else the text's colour; a secondary one is
        // outlined in its own colour only. The words on a coloured fill are black (the palette's ink).
        let fill = (color?.rawValue ?? inherited).map { CardPalette.color($0) }
        let outline = primary ? nil : color.map { CardPalette.color($0.rawValue) }
        let words: Color = primary ? (fill != nil ? CardPalette.ink : VisualTheme.onInverse) : Color.primary
        let off = block.live || label.isEmpty || !allowed
        SwiftUI.Button {
            block.press(visualMessage(label: label, form: form)) { trigger(label, action, validateForm: false) }
        } label: {
            HStack(spacing: 0) {
                Text(verbatim: label)
                if let host = to?.host { VisualHost(host: host, onInverse: primary, ink: fill != nil ? words : nil) }
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(words)
            .padding(.vertical, 8).padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(primary ? (fill ?? VisualTheme.inverse) : VisualTheme.controlFill, in: Capsule())
            .overlay { if let outline, !off { Capsule().stroke(outline, lineWidth: 1) } }
            .contentShape(Capsule())
        }
        .buttonStyle(UndimmedButtonStyle())
        .disabled(off)
        .opacity(off ? VisualTheme.waitingOpacity : 1)
        .accessibilityLabel(to?.host.map { "\(label) (\($0))" } ?? label)
        .accessibilityHint(to?.url.absoluteString ?? "")
    }
}

/// A row of buttons.
@OpenUIName("Buttons")
@OpenUIComponent
struct VAButtons: View {
    var buttons: [VAButton]
    var body: some View {
        VisualFlow(spacing: 8) {
            ForEach(buttons.indices, id: \.self) { buttons[$0] }
        }
    }
}

/// Fields and the buttons that send them: a press sends each field as a 'Label: value' line.
@OpenUIName("Form")
@OpenUIComponent
struct VAForm: View {
    var name: String
    var fields: [VAFormControl]
    var buttons: VAButtons
    @State private var lines = VisualFormLines()

    var body: some View {
        let _ = lines.count(buttons: buttons.buttons.count)
        OpenUIForm(name.isEmpty ? "form" : name) { _ in
            VStack(alignment: .leading, spacing: 14) {
                ForEach(fields.indices, id: \.self) { i in
                    fields[i].environment(\.visualFieldIndex, i)
                }
                buttons
            }
        }
        .environment(\.visualForm, lines)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(name.isEmpty ? "form" : name)
    }
}

/// What a FormControl holds (the catalogue's union, in its order).
@OpenUIModel
enum VAFieldInput {
    case input(VAInput)
    case textArea(VATextArea)
    case select(VASelect)
    case radioGroup(VARadioGroup)
    case checkBoxGroup(VACheckBoxGroup)
    case slider(VASlider)
}

/// A labelled field of a Form.
@OpenUIName("FormControl")
@OpenUIComponent
struct VAFormControl: View {
    var label: String
    var input: VAFieldInput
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
                }
            }
            .environment(\.visualFieldSlot, VisualFieldSlot(label: label, index: index ?? 0))
            if let hint, !hint.isEmpty {
                Text(verbatim: hint).font(.footnote).foregroundStyle(VisualTheme.subtle)
            }
        }
    }
}

/// Input's types (the catalogue's enum, in its order).
enum VAInputType: String, OpenUIChoice {
    case text, email, number
}

/// A one-line text field; type number keeps a number, for sums.
@OpenUIName("Input")
@OpenUIComponent
struct VAInput: View {
    var name: String
    var placeholder: String?
    var type: VAInputType?
    @OpenUIBinding var value: VAScalar?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot

    var body: some View {
        let fieldName = name.isEmpty ? "field" : name
        OpenUIFormField(fieldName, value: $value) { field in
            let numeric = type == .number
            let text = Binding<String>(
                get: { field.value?.words ?? "" },
                set: { raw in
                    if numeric, !raw.isEmpty, let n = Double(raw), n.isFinite { field.value = .number(n) } else { field.value = .text(raw) }
                })
            TextField(text: text, prompt: Text(verbatim: placeholder ?? "")) { Text(verbatim: slot?.label ?? placeholder ?? fieldName) }
                .keyboardType(numeric ? .decimalPad : type == .email ? .emailAddress : .default)
                .textInputAutocapitalization(type == .email ? .never : nil)
                .autocorrectionDisabled(type == .email || numeric)
                .padding(.horizontal, 10).padding(.vertical, 9)
                .background(VisualTheme.controlFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .disabled(block.live)
                .accessibilityLabel(slot?.label ?? (placeholder?.isEmpty == false ? placeholder! : fieldName))
                .visualFieldLine(slot: slot, fallbackLabel: fieldName, words: field.value?.words ?? "")
        }
    }
}

/// A text field of several lines.
@OpenUIName("TextArea")
@OpenUIComponent
struct VATextArea: View {
    var name: String
    var placeholder: String?
    @OpenUIBinding var value: String?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot

    var body: some View {
        let fieldName = name.isEmpty ? "field" : name
        OpenUIFormField(fieldName, value: $value) { field in
            let text = Binding<String>(get: { field.value ?? "" }, set: { field.value = $0 })
            TextField(text: text, prompt: Text(verbatim: placeholder ?? ""), axis: .vertical) { Text(verbatim: slot?.label ?? fieldName) }
                .lineLimit(3, reservesSpace: true)
                .padding(.horizontal, 10).padding(.vertical, 9)
                .background(VisualTheme.controlFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .disabled(block.live)
                .accessibilityLabel(slot?.label ?? (placeholder?.isEmpty == false ? placeholder! : fieldName))
                .visualFieldLine(slot: slot, fallbackLabel: fieldName, words: field.value ?? "")
        }
    }
}

/// A choice for Select, RadioGroup or CheckBoxGroup.
@OpenUIName("Option")
@OpenUIModel
struct VAOption {
    var value: String
    var label: String

    /// What the option shows: its label, else its value.
    var shown: String { label.isEmpty ? value : label }
}

/// A drop-down of options.
@OpenUIName("Select")
@OpenUIComponent
struct VASelect: View {
    var name: String
    var options: [VAOption]
    var placeholder: String?
    @OpenUIBinding var value: String?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot
    @State private var choosing = false

    var body: some View {
        let fieldName = name.isEmpty ? "field" : name
        OpenUIFormField(fieldName, value: $value) { field in
            let current = field.value ?? ""
            let chosen = options.first { $0.value == current }
            // A plain button that opens the choices (a Menu's own button reads to the audit as a second, unlabelled one).
            SwiftUI.Button {
                choosing = true
            } label: {
                HStack {
                    Text(verbatim: chosen?.shown ?? ((placeholder?.isEmpty ?? true) ? VisualStrings.selectPlaceholder : placeholder!))
                        .foregroundStyle(chosen == nil ? VisualTheme.subtle : Color.primary)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(VisualTheme.subtle).accessibilityHidden(true)
                }
                .font(.body)
                .padding(.horizontal, 10).padding(.vertical, 9)
                .frame(minHeight: 44)
                .background(VisualTheme.controlFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(UndimmedButtonStyle())
            .confirmationDialog(slot?.label ?? fieldName, isPresented: $choosing, titleVisibility: .visible) {
                ForEach(options.indices, id: \.self) { i in
                    SwiftUI.Button(options[i].value == current ? "\(options[i].shown) \u{2713}" : options[i].shown) {
                        field.value = options[i].value
                    }
                }
            }
            .disabled(block.live)
            .opacity(block.live ? VisualTheme.waitingOpacity : 1)
            .accessibilityLabel(slot?.label ?? fieldName)
            .accessibilityValue(chosen?.shown ?? VisualStrings.noValue)
            .visualFieldLine(slot: slot, fallbackLabel: fieldName, words: chosen?.shown ?? current)
        }
    }
}

/// Options of which one is picked.
@OpenUIName("RadioGroup")
@OpenUIComponent
struct VARadioGroup: View {
    var name: String
    var options: [VAOption]
    @OpenUIBinding var value: String?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot

    var body: some View {
        let fieldName = name.isEmpty ? "field" : name
        OpenUIFormField(fieldName, value: $value) { field in
            let current = field.value ?? ""
            VStack(alignment: .leading, spacing: 2) {
                ForEach(options.indices, id: \.self) { i in
                    let picked = options[i].value == current
                    SwiftUI.Button {
                        field.value = options[i].value
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: picked ? "largecircle.fill.circle" : "circle").foregroundStyle(Color.primary).accessibilityHidden(true)
                            Text(verbatim: options[i].shown).foregroundStyle(Color.primary)
                            Spacer(minLength: 0)
                        }
                        .font(.subheadline)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(UndimmedButtonStyle())
                    .disabled(block.live)
                    .opacity(block.live ? VisualTheme.waitingOpacity : 1)
                    .accessibilityLabel(options[i].shown)
                    .accessibilityAddTraits(picked ? .isSelected : [])
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(slot?.label ?? fieldName)
            .visualFieldLine(slot: slot, fallbackLabel: fieldName, words: options.first { $0.value == current }?.shown ?? current)
        }
    }
}

/// Options of which any number are ticked.
@OpenUIName("CheckBoxGroup")
@OpenUIComponent
struct VACheckBoxGroup: View {
    var name: String
    var options: [VAOption]
    @OpenUIBinding var value: [String]?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot

    var body: some View {
        let fieldName = name.isEmpty ? "field" : name
        OpenUIFormField(fieldName, value: $value) { field in
            let ticked = field.value ?? []
            VStack(alignment: .leading, spacing: 2) {
                ForEach(options.indices, id: \.self) { i in
                    let on = ticked.contains(options[i].value)
                    SwiftUI.Button {
                        let v = options[i].value
                        field.value = on ? ticked.filter { $0 != v } : ticked.filter { $0 != v } + [v]
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: on ? "checkmark.square.fill" : "square").foregroundStyle(Color.primary).accessibilityHidden(true)
                            Text(verbatim: options[i].shown).foregroundStyle(Color.primary)
                            Spacer(minLength: 0)
                        }
                        .font(.subheadline)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(UndimmedButtonStyle())
                    .disabled(block.live)
                    .opacity(block.live ? VisualTheme.waitingOpacity : 1)
                    .accessibilityLabel(options[i].shown)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(slot?.label ?? fieldName)
            .visualFieldLine(slot: slot, fallbackLabel: fieldName,
                             words: options.filter { ticked.contains($0.value) }.map(\.shown).joined(separator: ", "))
        }
    }
}

/// A number picked on a scale, for sums.
@OpenUIName("Slider")
@OpenUIComponent
struct VASlider: View {
    var name: String
    var min: Double
    var max: Double
    var step: Double?
    @OpenUIBinding var value: Double?
    @Environment(\.visualBlock) private var block
    @Environment(\.visualFieldSlot) private var slot

    var body: some View {
        let fieldName = name.isEmpty ? "field" : name
        // The desktop's defaults: max above min else min + 100, a step above 0 else 1, the value min until set.
        let lo = min, hi = max > min ? max : min + 100, by = (step ?? 0) > 0 ? step! : 1
        OpenUIFormField(fieldName, value: $value) { field in
            let current = Swift.min(Swift.max(field.value ?? lo, lo), hi)
            HStack(spacing: 10) {
                SwiftUI.Slider(value: Binding(get: { current }, set: { field.value = $0 }), in: lo...hi, step: by) {
                    Text(verbatim: slot?.label ?? fieldName)
                }
                .tint(Color.primary)
                .disabled(block.live)
                .accessibilityLabel(slot?.label ?? fieldName)
                .accessibilityValue(VisualWords.number(current))
                Text(verbatim: VisualWords.number(current)).font(.subheadline).monospacedDigit().foregroundStyle(Color.primary)
                    .frame(minWidth: 32, alignment: .trailing)
                    .accessibilityHidden(true)
            }
            .visualFieldLine(slot: slot, fallbackLabel: fieldName, words: VisualWords.number(current))
        }
    }
}

// MARK: Shared pieces

/// The host after a control's words: isolated left to right, so the real host reads as itself.
struct VisualHost: View {
    let host: String
    var onInverse = false
    /// The words' colour on a coloured fill (the palette's ink), when the fill is a named colour.
    var ink: Color? = nil
    var body: some View {
        Text(verbatim: " (\u{2066}\(host)\u{2069})")
            .foregroundStyle(ink.map { $0.opacity(0.75) } ?? (onInverse ? VisualTheme.onInverse.opacity(0.75) : VisualTheme.subtle))
            .environment(\.layoutDirection, .leftToRight)
    }
}

private struct VisualFieldLine: ViewModifier {
    let slot: VisualFieldSlot?
    let fallbackLabel: String
    let words: String
    @Environment(\.visualForm) private var form

    func body(content: Content) -> some View {
        content
            .onAppear { write() }
            .onChange(of: words) { write() }
            .onChange(of: slot) { write() }
    }

    private func write() {
        form?.set(slot?.index ?? 0, label: slot?.label ?? fallbackLabel, words: words)
    }
}

extension View {
    /// Writes the field's "Label: value" words into its form (nothing outside a form).
    func visualFieldLine(slot: VisualFieldSlot?, fallbackLabel: String, words: String) -> some View {
        modifier(VisualFieldLine(slot: slot, fallbackLabel: fallbackLabel, words: words))
    }
}

/// A row that wraps: buttons, and a stack laid out as a row.
struct VisualFlow: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(Swift.max(0, rows.count - 1))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for (i, size) in zip(row.items, row.sizes) {
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row { var items: [Int] = []; var sizes: [CGSize] = []; var width: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(width: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = [], row = Row()
        for i in subviews.indices {
            var size = subviews[i].sizeThatFits(.unspecified)
            // Whole points up, so a control's last words never lose a fraction of a point to rounding (clipped text).
            size.width = size.width.rounded(.up)
            if width.isFinite { size.width = Swift.min(size.width, width) }
            if !row.items.isEmpty, row.width + spacing + size.width > width {
                rows.append(row); row = Row()
            }
            row.width += (row.items.isEmpty ? 0 : spacing) + size.width
            row.height = Swift.max(row.height, size.height)
            row.items.append(i); row.sizes.append(size)
        }
        if !row.items.isEmpty { rows.append(row) }
        return rows
    }
}
