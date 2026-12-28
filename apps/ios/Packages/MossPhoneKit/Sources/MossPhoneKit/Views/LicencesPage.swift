import SwiftUI

/// The software of others this app is built from, with its licences. Resources/licences.json is made on GitHub from the build itself
/// (scripts/release/phone-notices.ts, the workflow "phone licences"), never by hand.
public struct Licences: Decodable, Sendable {
    public struct Part: Decodable, Hashable, Sendable {
        let name: String, version: String, licence: String, texts: [Int]
    }
    let parts: [Part], texts: [String]

    static let kept: Licences = {
        guard let url = Bundle.module.url(forResource: "licences", withExtension: "json"), let data = try? Data(contentsOf: url),
              let read = try? JSONDecoder().decode(Licences.self, from: data) else { return Licences(parts: [], texts: []) }
        return read
    }()
    /// A part's licence texts as they are, a paragraph each: a long one is laid out as it is scrolled.
    func paragraphs(_ part: Part) -> [String] {
        part.texts.filter(texts.indices.contains).flatMap { texts[$0].components(separatedBy: "\n\n") }.filter { !$0.isEmpty }
    }
}

struct LicencesPage: View {
    let appName: String
    var body: some View {
        CardList {
            Section {
                ForEach(Licences.kept.parts, id: \.self) { part in
                    NavigationLink(value: SettingsPage.licence(part)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: part.name)
                            Text(verbatim: [part.version, part.licence].filter { !$0.isEmpty }.joined(separator: " · ")).font(.footnote).foregroundStyle(Theme.subtle)
                        }
                    }
                    .accessibilityIdentifier("licence-row")
                }
            } footer: { Text(phoneText("The software of others in {0}, with its licences.", appName)).foregroundStyle(Theme.subtle).cardNote() }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        .navigationTitle(phoneText("Licences"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct LicencePage: View {
    let part: Licences.Part
    var body: some View {
        let words = Licences.kept.paragraphs(part)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(words.indices, id: \.self) { Text(verbatim: words[$0]).font(.footnote).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
            }
            .padding(.horizontal, CardList<EmptyView>.margin).padding(.vertical, 12)
        }
        .accessibilityIdentifier("licence-text")
        .navigationTitle(Text(verbatim: part.name))
        .navigationBarTitleDisplayMode(.inline)
    }
}
