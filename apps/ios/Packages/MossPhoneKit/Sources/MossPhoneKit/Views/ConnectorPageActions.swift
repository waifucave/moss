import SwiftUI
import UniformTypeIdentifiers

@MainActor
enum PagePalette {
    static func variables(_ dark: Bool) -> [String: String] {
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let colours: [String: UIColor] = [
            "background-primary": .systemBackground, "background-secondary": UIColor(Theme.cardGround),
            "background-tertiary": UIColor(Theme.botBubble), "background-inverse": UIColor(Theme.inverse),
            "background-ghost": UIColor(Theme.softButton), "background-disabled": UIColor(Theme.botBubble),
            "text-primary": .label, "text-secondary": UIColor(Theme.subtle), "text-tertiary": .tertiaryLabel,
            "text-inverse": UIColor(Theme.userBubbleText), "text-ghost": .placeholderText, "text-disabled": .tertiaryLabel,
            "text-info": .label, "text-warning": UIColor(Theme.warningInk), "border-warning": UIColor(Theme.waiting),
            "border-primary": .opaqueSeparator, "border-secondary": .separator, "border-tertiary": .separator,
            "ring-primary": .label, "ring-secondary": UIColor(Theme.subtle)
        ]
        var variables = [String: String]()
        func put(_ name: String, _ colour: UIColor) {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            if colour.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a) {
                variables["--color-" + name] = "#" + [r, g, b, a].map { String(format: "%02x", Int((min(1, max(0, $0)) * 255).rounded())) }.joined()
            }
        }
        for (name, colour) in colours { put(name, colour) }
        for kind in ["text", "border", "ring"] {
            put(kind + "-danger", UIColor(Theme.errorInk))
            put(kind + "-success", .systemGreen)
        }
        return variables
    }
}

@MainActor
final class PageReview: Identifiable {
    let id = UUID()
    let from: String
    let question: String?
    let file: PageFile?
    private var answer: ((Bool) -> Void)?
    init(from: String, question: String? = nil, file: PageFile? = nil, answer: @escaping (Bool) -> Void) {
        self.from = from; self.question = question; self.file = file; self.answer = answer
    }
    func finish(_ yes: Bool) {
        let once = answer
        answer = nil
        once?(yes)
    }
}

struct PageReviewSheet: View {
    let review: PageReview
    @State private var saving = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(verbatim: review.from).font(.headline)
                    if let file = review.file {
                        Text(verbatim: file.name)
                        Text(phoneText("{0} bytes", file.bytes.count)).foregroundStyle(.secondary)
                    }
                    if let question = review.question { Text(verbatim: question).textSelection(.enabled) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding()
            }
            .navigationTitle(phoneText(review.file == nil ? "Ask the model?" : "Save file?"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { review.finish(false) } }
                ToolbarItem(placement: .confirmationAction) {
                    if review.file != nil { Button("Save") { saving = true } }
                    else { Button("Ask once") { review.finish(true) }.accessibilityIdentifier("page-ask-once") }
                }
            }
        }
        .tint(.primary)
        .fileExporter(isPresented: $saving, item: review.file, contentTypes: [.data], defaultFilename: review.file?.name) { result in
            switch result { case .success: review.finish(true); case .failure: review.finish(false) }
        } onCancellation: { review.finish(false) }
    }
}

/// The conversation's web view moves here intact. The composer remains below it.
struct ExpandedPage: View {
    let model: OpenPageModel
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Back") { model.expand(false) }.frame(minHeight: 44).tint(.primary).accessibilityIdentifier("page-back")
                Spacer()
                Text(verbatim: model.from).font(.headline).fadesWhenLong()
            }.padding(.horizontal)
            if let web = model.web {
                PageWeb(view: web).onGeometryChange(for: CGSize.self) { $0.size } action: { model.resize($0) }
            }
        }
        .background(Theme.panel)
        .onChange(of: scheme) { model.themed(dark: scheme == .dark) }
    }
}

struct SessionPageLinks: View {
    let item: SessionOptions.Connector
    let session: String
    let client: any EngineClient
    var body: some View {
        if item.on {
            ForEach(item.pages) { page in
                NavigationLink {
                    DirectPage(client: client, session: session, call: page.id)
                        .navigationTitle(page.name).navigationBarTitleDisplayMode(.inline)
                } label: {
                    Text(verbatim: page.name).fadesWhenLong()
                }.accessibilityIdentifier("open-connector-page")
            }
        }
    }
}

private struct DirectPage: View {
    @State private var model: OpenPageModel
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    init(client: any EngineClient, session: String, call: String) {
        _model = State(initialValue: OpenPageModel(height: 480, read: { try await client.openPage(session: session, call: call) },
            ask: { try await client.pageMessage(session: session, call: call, message: $0, pressed: $1) }))
    }
    var body: some View {
        VStack {
            if model.state == .gone { Text("The page can’t be shown now.") }
            else if let web = model.web {
                if !model.larger {
                    HStack {
                        Text(verbatim: model.from).font(.caption).fadesWhenLong()
                        Spacer()
                        if model.canGrow { Button("Larger") { model.expand(true) }.frame(minHeight: 44) }
                    }.padding(.horizontal)
                } else { Button("Back") { model.expand(false) }.frame(minHeight: 44) }
                PageWeb(view: web)
                    .frame(maxHeight: model.larger ? .infinity : model.height)
                    .onGeometryChange(for: CGSize.self) { $0.size } action: { model.resize($0) }
                if !model.larger { Spacer(minLength: 0) }
            } else { ProgressView() }
        }
        .tint(.primary)
        .task {
            model.inSight = true
            model.open = { openURL($0) }
            await model.start(dark: scheme == .dark)
        }
        .onChange(of: scheme) { model.themed(dark: scheme == .dark) }
        .onDisappear { model.inSight = false; model.close() }
        .sheet(item: Binding(get: { model.review }, set: { if $0 == nil { model.review?.finish(false) } })) { PageReviewSheet(review: $0) }
    }
}
