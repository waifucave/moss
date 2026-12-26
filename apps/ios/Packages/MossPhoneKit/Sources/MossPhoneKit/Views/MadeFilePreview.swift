import QuickLook
import SwiftUI
import WebKit

/// Keep the file itself for Save and Share. Only generated pages and formats Quick Look
/// does not draw need their own viewer.
struct MadeFilePreview: ViewModifier {
    @Binding var file: URL?
    var enabled = true
    private var custom: Bool {
        guard enabled, let file else { return false }
        return ["htm", "html", "whiteboard", "datapage"].contains(file.pathExtension.lowercased())
    }
    func body(content: Content) -> some View {
        content
            .quickLookPreview(Binding(get: { custom ? nil : file }, set: { if !custom { file = $0 } }))
            .sheet(isPresented: Binding(get: { custom }, set: { if !$0 { file = nil } })) {
                if let file { MadeFilePage(url: file) }
            }
    }
}

private struct MadeFilePage: View {
    let url: URL
    @Environment(\.dismiss) private var dismiss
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
                    ContentUnavailableView { Label("Couldn’t preview this file", moss: .warning, size: 44) }
                } else { ProgressView("Opening file") }
            }
            .navigationTitle(Sealed.visible(url.lastPathComponent)).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { ShareLink(item: url) { Label("Share or save", moss: .share) } }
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
        if columns.isEmpty { return style + "<p>Empty data page</p>" }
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
        if board.items.isEmpty { return style + "<p>Empty whiteboard</p>" }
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
