import SwiftUI
import OpenUI

struct CodeAsk: View {
    let label: String
    let message: String
    @Environment(\.visualBlock) private var block
    @Environment(\.openUITrigger) private var trigger
    var body: some View {
        Button(label) {
            block.press(message) { trigger(label, nil, validateForm: false) }
        }.buttonStyle(.bordered).disabled(block.live || !block.canSend || message.isEmpty)
    }
}

struct CodeLink: View {
    let url: String?
    var label = phoneText("Source")
    @Environment(\.visualBlock) private var block
    var body: some View {
        if let safe = VisualLinks.safe(url), let host = safe.host, safe.user == nil, safe.password == nil {
            Link(destination: safe) { Text(verbatim: "\(label) · \(host)") }
                .font(.footnote.weight(.medium)).disabled(block.live || !block.canOpen)
        }
    }
}

@OpenUIName("Badge")
@OpenUIComponent
struct CWBadge: View {
    var label: String
    var body: some View {
        Text(verbatim: label).font(.footnote.weight(.medium))
            .padding(.horizontal, 10).padding(.vertical, 5).background(Theme.softButton, in: Capsule())
    }
}

@OpenUIName("Help")
@OpenUIComponent
struct CWHelp: View {
    var label: String
    var detail: String
    var body: some View {
        DisclosureGroup(label) { VisualInlineText(text: detail).frame(maxWidth: .infinity, alignment: .leading) }
    }
}

@OpenUIName("Checklist")
@OpenUIComponent
struct CWChecklist: View {
    var steps: [String]
    var done: [String]?
    @State private var changes: [Int: Bool] = [:]
    @Environment(\.visualBlock) private var block
    private func checked(_ i: Int) -> Bool { changes[i] ?? (done?.contains(steps[i]) == true) }
    var body: some View {
        if steps.isEmpty { Text("No steps yet") }
        else {
            let count = steps.indices.filter(checked).count
            VStack(alignment: .leading, spacing: 5) {
                ProgressView(value: Double(count), total: Double(steps.count)) { Text("\(count) of \(steps.count)").font(.caption) }
                ForEach(steps.indices, id: \.self) { i in
                    Button { changes[i] = !checked(i) } label: {
                        Label { Text(steps[i]) } icon: { MossGlyph(checked(i) ? .checkCircle : .circle, size: 20) }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityValue(checked(i) ? phoneText("Done") : phoneText("Incomplete"))
                }
            }.disabled(block.live)
        }
    }
}

struct CodeCopy: View {
    let text: String
    @State private var copied = false
    @Environment(\.visualBlock) private var block
    var body: some View {
        Button(copied ? phoneText("Copied") : phoneText("Copy")) {
            UIPasteboard.general.string = text
            copied = true
        }.onChange(of: text) { copied = false }.buttonStyle(.bordered).disabled(block.live || text.isEmpty)
    }
}

@OpenUIName("Copy")
@OpenUIComponent
struct CWCopy: View {
    var text: String
    var body: some View {
        VStack(alignment: .leading) { Text(verbatim: text).textSelection(.enabled); CodeCopy(text: text) }
    }
}

@OpenUIName("Draft")
@OpenUIComponent
struct CWDraft: View {
    var kind: String
    var title: String
    @OpenUIName("body") var content: String
    var recipient: String?
    @State private var edited: String? = nil
    @State private var subject: String? = nil
    @State private var address: String? = nil
    @Environment(\.visualBlock) private var block

    var body: some View {
        let text = edited ?? content
        let mail = kind == "email"
        let copy = mail ? "To: \(address ?? recipient ?? "")\nSubject: \(subject ?? title)\n\n\(text)" : text
        VStack(alignment: .leading, spacing: 10) {
            if mail {
                TextField("To", text: Binding(get: { address ?? recipient ?? "" }, set: { address = $0 })).keyboardType(.emailAddress).textInputAutocapitalization(.never)
                TextField("Subject", text: Binding(get: { subject ?? title }, set: { subject = $0 }))
            } else { Text(verbatim: title).font(.headline) }
            TextEditor(text: Binding(get: { text }, set: { edited = $0 }))
                .font(kind == "code" ? .system(.footnote, design: .monospaced) : .body)
                .textInputAutocapitalization(kind == "code" ? .never : .sentences)
                .autocorrectionDisabled(kind == "code").scrollContentBackground(.hidden)
                .padding(8).frame(height: 164).visualSurface().accessibilityLabel(kind == "code" ? "Code" : phoneText("Draft"))
            VisualFlow {
                CodeCopy(text: copy)
                if kind == "code" { CodeAsk(label: phoneText("Ask to run"), message: text.isEmpty ? "" : "Run this code:\n" + text) }
            }
            if !mail {
                DisclosureGroup("Preview") {
                    if kind == "code" { Text(verbatim: text).font(.system(.footnote, design: .monospaced)) }
                    else { VisualInlineText(text: text) }
                }
            }
        }.textFieldStyle(.roundedBorder).disabled(block.live)
    }
}

@OpenUIName("Explorer")
@OpenUIComponent
struct CWExplorer: View {
    var title: String
    var items: [CWItem]
    var mode: String?
    var body: some View { CodeResults(title: title, items: items, mode: mode) }
}

struct CodeResults: View {
    let title: String
    let items: [CWItem]
    let mode: String?
    @State private var query = ""
    @State private var group = ""
    @State private var selected: Int? = nil
    @Environment(\.visualBlock) private var block

    private var shown: [Int] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return items.indices.filter { i in
            let item = items[i]
            return (group.isEmpty || item.group == group) &&
                (q.isEmpty || [item.title, item.summary, item.detail ?? ""].joined(separator: " ").localizedCaseInsensitiveContains(q))
        }
    }
    var body: some View {
        let groups = Set(items.compactMap(\.group)).sorted()
        let rows = shown
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: title).font(.headline)
            if mode != "carousel" {
                HStack {
                    TextField("Search", text: $query).textFieldStyle(.roundedBorder)
                    if !groups.isEmpty {
                        Picker("Group", selection: $group) {
                            Text("All groups").tag("")
                            ForEach(groups, id: \.self) { Text(verbatim: $0).tag($0) }
                        }.pickerStyle(.menu)
                    }
                }
            }
            if rows.isEmpty { Text("No matches") }
            else if mode == "carousel" {
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(rows, id: \.self) { i in item(i).containerRelativeFrame(.horizontal) }
                    }.scrollTargetLayout()
                }.scrollTargetBehavior(.viewAligned)
            } else if mode == "grid" {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 145), spacing: 14)], alignment: .leading, spacing: 16) {
                    ForEach(rows, id: \.self) { i in item(i) }
                }
                if let selected, items.indices.contains(selected) {
                    Text(verbatim: phoneText("Selected · {0}", items[selected].title)).font(.subheadline)
                }
            } else {
                ForEach(rows, id: \.self) { i in
                    if i != rows.first { Divider() }
                    item(i)
                }
            }
        }.disabled(block.live)
    }
    private func item(_ i: Int) -> some View {
        let entry = items[i]
        return VStack(alignment: .leading, spacing: 6) {
            if mode == "grid" {
                Button { selected = i } label: {
                    Label { Text(entry.title) } icon: { MossGlyph(selected == i ? .checkCircle : .circle, size: 20) }
                }.buttonStyle(.bordered)
            } else { Text(verbatim: entry.title).font(.subheadline.bold()) }
            Text(verbatim: entry.summary)
            if let detail = entry.detail { DisclosureGroup("Details") { VisualInlineText(text: detail) }.font(.subheadline) }
            CodeLink(url: entry.url)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

@OpenUIName("DataTable")
@OpenUIComponent
struct CWDataTable: View {
    var headers: [String]
    var rows: [OpenUIValue]
    @State private var search = ""
    @State private var column = -1
    @State private var ascending = true
    @Environment(\.visualBlock) private var block

    private var visible: [[String]] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let data = rows.compactMap(\.arrayValue).map { $0.map { VisualWords.of($0) } }
            .filter { q.isEmpty || $0.joined(separator: " ").localizedCaseInsensitiveContains(q) }
        guard column >= 0 else { return data }
        return data.sorted { a,b in
            let x = column < a.count ? a[column] : "", y = column < b.count ? b[column] : ""
            if x.isEmpty || y.isEmpty { return !x.isEmpty }
            if let l = Double(x), let r = Double(y) { return ascending ? l < r : l > r }
            return ascending ? x < y : x > y
        }
    }
    var body: some View {
        let data = visible
        VStack(alignment: .leading) {
            TextField("Filter rows", text: $search).textFieldStyle(.roundedBorder)
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 10) {
                    GridRow {
                        ForEach(headers.indices, id: \.self) { i in
                            Button(headers[i] + (column == i ? (ascending ? " ↑" : " ↓") : "")) {
                                ascending = column == i ? !ascending : true
                                column = i
                            }.font(.subheadline.bold())
                        }
                    }
                    ForEach(data.indices, id: \.self) { r in
                        Divider().gridCellUnsizedAxes(.horizontal)
                        GridRow {
                            ForEach(headers.indices, id: \.self) { i in
                                Text(verbatim: i < data[r].count && !data[r][i].isEmpty ? data[r][i] : phoneText("Unavailable"))
                            }
                        }
                    }
                }.monospacedDigit().fixedSize()
            }
            if data.isEmpty { Text("No matches") }
        }.disabled(block.live)
    }
}
