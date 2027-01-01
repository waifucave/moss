import QuickLook
import SwiftUI
import WebKit

/// Keep the file itself for Save and Share. Only generated pages and formats Quick Look
/// does not draw need their own viewer.
struct MadeFilePreview: ViewModifier {
    @Binding var file: URL?
    var enabled = true
    var textFile = false
    /// The file can be changed here.
    var edit: FileEdit?
    static let customTypes: Set<String> = ["htm", "html", "whiteboard", "datapage", "svg"]
    private var custom: Bool {
        guard enabled, let file else { return false }
        return textFile || Self.customTypes.contains(file.pathExtension.lowercased()) || !QLPreviewController.canPreview(file as NSURL)
    }
    func body(content: Content) -> some View {
        content
            .quickLookPreview(Binding(get: { custom ? nil : file }, set: { if !custom { file = $0 } }))
            .sheet(isPresented: Binding(get: { custom }, set: { if !$0 { file = nil } })) {
                if let file {
                    if let edit { EditableFile(url: file, edit: edit, made: Self.customTypes.contains(file.pathExtension.lowercased())) }
                    else if Self.customTypes.contains(file.pathExtension.lowercased()) { MadeFilePage(url: file) }
                    else { NativeFilePage(url: file, textFile: textFile) }
                }
            }
    }
}

private extension View {
    /// The open file's name over its page, said as what it is: a name with its ending alone reads as a slip.
    func fileTitle(_ name: String) -> some View {
        navigationTitle(Text(verbatim: Sealed.visible(name)).accessibilityLabel(Text(verbatim: phoneText("File {0}", Sealed.visible(name)))))
            .navigationBarTitleDisplayMode(.inline)
    }
}

/// A file as it is read, and Edit. What was saved is what the page shows afterwards.
private struct EditableFile: View {
    let url: URL
    let edit: FileEdit
    let made: Bool
    @Environment(SessionsListModel.self) private var sessions
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    var body: some View {
        Group {
            if editing {
                NavigationStack {
                    FileEditor(edit: edit, away: { dismiss() }) {
                        try? edit.kept.write(to: url, options: [.atomic, .completeFileProtection])
                        sessions.endEdit(edit)
                        edit.drop()
                        editing = false
                    }
                    .fileTitle(edit.name)
                }.tint(.primary)
            } else if made { MadeFilePage(url: url, onEdit: begin) }
            else { NativeFilePage(url: url, textFile: true, onEdit: begin) }
        }
        .onAppear { if edit.dirty { editing = true } }
    }
    private func begin() { sessions.keep(edit); editing = true }
}

/// Keep the original URL for Save to Files and sharing, including when there is no native viewer for the format.
private struct NativeFilePage: View {
    let url: URL
    let textFile: Bool
    var onEdit: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.codeAppearance) private var appearance
    @Environment(\.dynamicTypeSize) private var letters
    @State private var part: CodeTextPage?
    @State private var read = false
    @State private var offsets = [0]
    var body: some View {
        NavigationStack {
            Group {
                if let part {
                    if offsets.count > 1 || part.next != nil {
                        HStack {
                            Button("Previous") { offsets.removeLast() }.disabled(offsets.count < 2)
                            Spacer()
                            Text("Part \(offsets.count)").font(.footnote.monospacedDigit())
                            Spacer()
                            Button("Next") { if let next = part.next { offsets.append(next) } }.disabled(part.next == nil)
                        }.frame(minHeight: 44).padding(.horizontal)
                    }
                    ScrollView([.vertical, .horizontal]) {
                        Text(CodeColours.coloured(part.text, url.pathExtension, theme: appearance?.theme ?? "theme"))
                            .font(appearance?.font(.footnote) ?? .footnote.monospaced())
                            .textSelection(.enabled).fixedSize().padding()
                    }.defaultScrollAnchor(.topLeading).id(offsets.count)
                } else if read {
                    ContentUnavailableView {
                        Label(phoneText("No preview available"), moss: .file, size: 44)
                    } description: { Text("Save the file or open it with an app that supports this format.") }
                } else { ProgressView("Opening file") }
            }
            .fileTitle(url.lastPathComponent)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { BarButton(words: phoneText("Done"), sign: .check, large: letters.isAccessibilitySize) { dismiss() } }
                if let onEdit { ToolbarItem(placement: .primaryAction) { BarButton(words: phoneText("Edit"), sign: .pencil, large: letters.isAccessibilitySize, action: onEdit).accessibilityIdentifier("edit-file") } }
                ToolbarItem(placement: .primaryAction) { ShareLink(item: url) { Label(phoneText("Share or save"), moss: .share) } }
            }
            .task(id: offsets.last) {
                let at = offsets.last ?? 0
                part = nil; read = false
                let result = await Task.detached(priority: .userInitiated) {
                    textFile ? try? CodeTextPage.read(url, at: at) : nil
                }.value
                guard !Task.isCancelled else { return }
                part = result; read = true
            }
        }.tint(.primary)
    }
}

struct CodeTextPage: Sendable {
    let text: String
    let next: Int?
    static func read(_ url: URL, at: Int, limit: Int = 64 * 1024) throws -> Self {
        guard url.isFileURL, at >= 0, (4...65_536).contains(limit) else { throw SessionPanelUnavailable() }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(at))
        let data = try handle.read(upToCount: limit + 1) ?? Data()
        var end = min(limit, data.count)
        if end < data.count {
            if let line = data[..<end].lastIndex(of: 10), line > limit / 2 { end = line + 1 }
            else { while end > 0 && data[end] & 0xC0 == 0x80 { end -= 1 } }
        }
        guard (end > 0 || data.isEmpty), let words = String(data: data.prefix(end), encoding: .utf8) else { throw SessionPanelUnavailable() }
        return Self(text: Sealed.visible(words), next: end < data.count ? at + end : nil)
    }
}

private struct MadeFilePage: View {
    let url: URL
    var onEdit: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var letters
    @State private var document: MadeContent?
    @State private var source = false
    @State private var failed = false
    var body: some View {
        NavigationStack {
            VStack {
                if let document {
                    Picker("View", selection: $source) {
                        Text("Preview").tag(false); Text("Source").tag(true)
                    }.pickerStyle(.segmented).padding(.horizontal)
                    if source {
                        ScrollView {
                            Text(verbatim: Sealed.visible(document.text)).font(.footnote.monospaced())
                                .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled).padding()
                        }
                    } else { MadePageRenderer(html: document.preview) }
                } else if failed {
                    ContentUnavailableView { Label(phoneText("Couldn’t preview this file"), moss: .warning, size: 44) }
                } else { ProgressView("Opening file") }
            }
            .fileTitle(url.lastPathComponent)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { BarButton(words: phoneText("Done"), sign: .check, large: letters.isAccessibilitySize) { dismiss() } }
                if let onEdit { ToolbarItem(placement: .primaryAction) { BarButton(words: phoneText("Edit"), sign: .pencil, large: letters.isAccessibilitySize, action: onEdit).accessibilityIdentifier("edit-file") } }
                ToolbarItem(placement: .primaryAction) { ShareLink(item: url) { Label(phoneText("Share or save"), moss: .share) } }
            }
            .task(id: url) {
                let found = await Task.detached(priority: .userInitiated) { try? MadeContent.open(url) }.value
                if !Task.isCancelled { document = found; failed = found == nil }
            }
        }.tint(.primary)
    }
}

struct MadeContent: Sendable {
    let text: String
    let preview: String

    static func open(_ url: URL) throws -> Self {
        guard url.isFileURL, let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 8 * 1024 * 1024 else { throw SessionPanelUnavailable() }
        let bytes = try Data(contentsOf: url)
        guard bytes.count == size, let text = String(data: bytes, encoding: .utf8) else { throw SessionPanelUnavailable() }
        let page: String
        switch url.pathExtension.lowercased() {
        case "svg":
            page = style + "<img alt=\"Drawing\" style=\"width:100%;height:auto\" src=\"data:image/svg+xml;base64," + bytes.base64EncodedString() + "\">"
        case "whiteboard": page = try board(bytes)
        case "datapage": page = try table(bytes)
        case "htm", "html": page = text
        default: throw SessionPanelUnavailable()
        }
        let policy = #"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'"#
        return Self(text: text, preview: "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" + page)
    }

    private static func escaped(_ raw: String) -> String {
        Sealed.visible(raw).replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    private static let style = "<style>:root{color-scheme:light dark}body{font: -apple-system-body;margin:16px}table{border-collapse:collapse}th,td{border:1px solid #8888;padding:8px;white-space:pre-wrap}th{background:#8882}svg{width:100%;height:auto}.label{font:16px -apple-system;white-space:pre-wrap;overflow-wrap:anywhere;padding:8px;color:#191919}</style>"

    private static func table(_ bytes: Data) throws -> String {
        guard let data = try JSONSerialization.jsonObject(with: bytes) as? [String: Any], data["version"] as? Int == 1,
              let columns = data["columns"] as? [String], let rows = data["rows"] as? [[Any]] else { throw SessionPanelUnavailable() }
        if columns.isEmpty { return style + "<p>\(escaped(phoneText("Empty data page")))</p>" }
        var html = style + "<table><thead><tr>" + columns.map { "<th>" + escaped($0) + "</th>" }.joined() + "</tr></thead><tbody>"
        for row in rows {
            guard row.count == columns.count else { throw SessionPanelUnavailable() }
            html += "<tr>"
            for cell in row {
                guard cell is NSNull || cell is String || cell is NSNumber else { throw SessionPanelUnavailable() }
                html += "<td>" + (cell is NSNull ? "" : escaped(String(describing: cell))) + "</td>"
            }
            html += "</tr>"
        }
        return html + "</tbody></table>"
    }

    private struct Board: Decodable {
        struct Item: Decodable {
            struct Point: Decodable { let x, y: Double }
            let id, kind: String
            let x, y, w, h: Double
            var text, color, image: String?
            var points: [Point]?
        }
        struct Arrow: Decodable { let from, to: String; var text: String? }
        let version: Int
        let items: [Item]
        let arrows: [Arrow]
    }

    private static func board(_ bytes: Data) throws -> String {
        let board = try JSONDecoder().decode(Board.self, from: bytes)
        guard board.version == 1 else { throw SessionPanelUnavailable() }
        if board.items.isEmpty { return style + "<p>\(escaped(phoneText("Empty whiteboard")))</p>" }
        var index: [String: Board.Item] = [:]
        var area = CGRect.null
        for item in board.items {
            guard [item.x, item.y, item.w, item.h].allSatisfy({ $0.isFinite && abs($0) < 1e9 }), item.w > 0, item.h > 0 else { throw SessionPanelUnavailable() }
            index[item.id] = item
            area = area.union(CGRect(x: item.x, y: item.y, width: item.w, height: item.h))
        }
        area = area.insetBy(dx: -16, dy: -16)
        var html = style + "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"\(area.minX) \(area.minY) \(area.width) \(area.height)\">"
        let colours = ["paper": "#f8f8f8", "lemon": "#fff2a1", "rose": "#ffd4db", "mint": "#c5f3df", "lilac": "#dfd7f9", "apricot": "#ffdebe"]
        for arrow in board.arrows {
            guard let a = index[arrow.from], let b = index[arrow.to] else { continue }
            let x = a.x + a.w / 2, y = a.y + a.h / 2, x2 = b.x + b.w / 2, y2 = b.y + b.h / 2
            html += "<line x1=\"\(x)\" y1=\"\(y)\" x2=\"\(x2)\" y2=\"\(y2)\" stroke=\"currentColor\" stroke-width=\"2\"/>"
            if let text = arrow.text { html += "<text x=\"\((x + x2) / 2)\" y=\"\((y + y2) / 2 - 4)\" fill=\"currentColor\">\(escaped(text))</text>" }
        }
        for item in board.items {
            let fill = colours[item.color ?? ""] ?? "#f8f8f8"
            let w = item.w, h = item.h
            html += "<g transform=\"translate(\(item.x) \(item.y))\"><g fill=\"\(fill)\" stroke=\"#888\">"
            switch item.kind {
            case "ellipse": html += "<ellipse cx=\"\(w/2)\" cy=\"\(h/2)\" rx=\"\(w/2)\" ry=\"\(h/2)\"/>"
            case "diamond": html += "<polygon points=\"\(w/2),0 \(w),\(h/2) \(w/2),\(h) 0,\(h/2)\"/>"
            case "pen":
                let points = (item.points ?? []).map { "\($0.x),\($0.y)" }.joined(separator: " ")
                html += "<polyline fill=\"none\" stroke-width=\"2\" points=\"\(points)\"/>"
            case "image":
                if let image = item.image, image.hasPrefix("data:image/png;base64,") || image.hasPrefix("data:image/jpeg;base64,") {
                    html += "<image width=\"\(w)\" height=\"\(h)\" href=\"\(escaped(image))\"/>"
                }
            default: html += "<rect width=\"\(w)\" height=\"\(h)\" rx=\"6\"/>"
            }
            html += "</g>"
            if let text = item.text {
                html += "<foreignObject width=\"\(w)\" height=\"\(h)\"><div xmlns=\"http://www.w3.org/1999/xhtml\" class=\"label\">\(escaped(text))</div></foreignObject>"
            }
            html += "</g>"
        }
        return html + "</svg>"
    }
}

private struct MadePageRenderer: UIViewRepresentable {
    let html: String
    final class Navigation: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.navigationType == .other && action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Navigation { Navigation() }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.loadHTMLString(html, baseURL: nil)
        return web
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
    static func dismantleUIView(_ uiView: WKWebView, coordinator: Navigation) { uiView.stopLoading(); uiView.navigationDelegate = nil }
}
