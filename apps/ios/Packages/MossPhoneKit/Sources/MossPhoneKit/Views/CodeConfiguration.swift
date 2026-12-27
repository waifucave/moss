import SwiftUI
import UniformTypeIdentifiers

/// A read-only snapshot of the same Code settings presented by the phone. No raw
/// settings file, credentials, device IDs or values for secret and unknown controls.
struct CodeConfiguration: FileDocument, Transferable {
    let text: String
    static var readableContentTypes: [UTType] { [.json] }
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .json) { (file: CodeConfiguration) in Data(file.text.utf8) }
            .suggestedFileName("MOSS Code settings.json")
    }
    init(configuration: ReadConfiguration) throws { throw CocoaError(.fileReadUnsupportedScheme) }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: Data(text.utf8)) }

    init(entries: [SettingsEntry]) throws {
        var fields: [String: Any] = [:]
        for field in entries where field.shown(in: .code) {
            guard let kind = field.knownKind, kind != .secret, kind != .state, let value = field.value else { continue }
            switch value {
            case .bool(let v): fields[field.id] = v
            case .number(let v): if v.isFinite { fields[field.id] = v }
            case .text(let v): fields[field.id] = v
            case .null: fields[field.id] = NSNull()
            }
        }
        let bytes = try JSONSerialization.data(withJSONObject: fields, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        text = String(decoding: bytes, as: UTF8.self)
    }
}

struct CodeConfigurationView: View {
    let client: EngineClient
    @State private var document: CodeConfiguration?
    @State private var failed = false
    @State private var saving = false
    var body: some View {
        List {
            if let document {
                Section {
                    Button(phoneText("Save to Files"), moss: .save) { saving = true }
                    ShareLink(item: document, preview: SharePreview("MOSS Code settings.json")) { Label(phoneText("Share"), moss: .share) }
                } footer: {
                    Text("Current MOSS Code values on the linked environment. Secret settings and device status are left out. Edit values in Settings.")
                }
                Text(verbatim: Sealed.visible(document.text)).font(.footnote.monospaced()).textSelection(.enabled)
            } else if !failed { ProgressView() }
            if failed { Text("Couldn’t open or save these settings.") }
        }
        .navigationTitle("Settings as JSON").navigationBarTitleDisplayMode(.inline)
        .fileExporter(isPresented: $saving, document: document, contentType: .json, defaultFilename: "MOSS Code settings.json") { result in
            if case .failure = result { failed = true }
        }
        .task {
            do {
                guard let host = try await client.settingsList(computer: nil).first(where: \.isSelf), !host.older else { throw SettingsNotOffered() }
                document = try CodeConfiguration(entries: host.entries)
            } catch { failed = !Task.isCancelled }
        }
    }
}
