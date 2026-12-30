import SwiftUI

/// A place a file can go to: a bot or a session.
struct FilePlace: Identifiable, Hashable {
    let id: String
    let name: String
    var bot: Bot?
}

/// Opens what the person asked for outside the app, once `ready`; tells the system what may be asked for; and shows the places a file
/// can go to. Both apps' roots wear it.
struct OutsideDoors: ViewModifier {
    let app: PhoneApp
    let client: any EngineClient
    /// The app can open what is asked for now.
    let ready: Bool
    /// What may be asked for; empty when no environment is paired, `nil` until that is known.
    let listed: Listed?
    let keep: Bool
    /// The demo hears nothing from outside the app and tells the system nothing.
    let off: Bool
    let places: [FilePlace]
    /// False: not yet, it is asked again.
    let open: @MainActor (PhoneDoor) async -> Bool
    let choose: @MainActor (String) -> Void
    /// Of several windows, one asks and answers.
    var leads = true
    @Bindable private var doors = PhoneDoors.shared

    enum Listed: Equatable { case unpaired, items([DoorItem]) }
    private struct Key: Equatable { var asked: UUID?, ready: Bool }

    init(app: PhoneApp, client: any EngineClient, ready: Bool, listed: Listed?, keep: Bool, off: Bool = false, places: [FilePlace], leads: Bool = true,
         open: @escaping @MainActor (PhoneDoor) async -> Bool, choose: @escaping @MainActor (String) -> Void) {
        self.app = app; self.client = client; self.ready = ready && leads; self.leads = leads; self.listed = listed; self.keep = keep; self.off = off; self.places = places
        self.open = open; self.choose = choose
    }

    func body(content: Content) -> some View {
        if off { content } else { hearing(content) }
    }

    private func hearing(_ content: Content) -> some View {
        content
            .task { doors.client = client }
            .task(id: Key(asked: doors.asked?.id, ready: ready)) {
                guard ready, let asked = doors.asked else { return }
                if await open(asked.door) { doors.finish(asked) }
            }
            .onChange(of: listed, initial: true) { _, now in
                switch now {
                case nil: break
                case .unpaired: doors.tell(nil, app: app, keep: keep)
                case .items(let items): doors.tell(items, app: app, keep: keep)
                }
            }
            .sheet(item: Binding(get: { leads ? doors.moving : nil }, set: { doors.moving = $0 })) { moving in
                FilePlaces(title: moving.bots ? phoneText("Choose a bot") : phoneText("Choose a session"), places: places, current: moving.from) { id in
                    let same = id == moving.from
                    doors.moved(to: id)
                    if !same { choose(id) }
                }
            }
            .alert(doors.note ?? "", isPresented: Binding(get: { leads && doors.note != nil }, set: { if !$0 { doors.note = nil } })) {
                Button("OK", role: .cancel) {}
            }
    }
}

private struct FilePlaces: View {
    let title: String
    let places: [FilePlace]
    let current: String
    let pick: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(places) { place in
                Button { pick(place.id) } label: {
                    HStack(spacing: 12) {
                        if let bot = place.bot { BotFaceView(name: bot.name, face: bot.face, mood: (bot.state ?? .idle).faceMood, size: 32) }
                        Text(place.name).fadesWhenLong(wrapLines: 1)
                        Spacer(minLength: 0)
                        if place.id == current { MossGlyph(.check, size: 18).accessibilityHidden(true) }
                    }
                    .frame(minHeight: 44).contentShape(.rect)
                }
                .accessibilityAddTraits(place.id == current ? .isSelected : [])
                .accessibilityIdentifier("place-" + place.id)
            }
            .listStyle(.plain)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .tint(.primary)
    }
}

/// A question or a permission card has taken the field's place. Keep the draft itself out of sight.
struct KeptDraftLine: View {
    let model: ConversationModel

    var body: some View {
        if !model.handed.isEmpty {
            HandedLine(model: model, behindQuestion: true)
        } else if !model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.staged.isEmpty || !model.stagedFiles.isEmpty {
            Text("Your draft is kept until you answer")
                .font(.footnote).foregroundStyle(Theme.subtle)
                .padding(.horizontal, 20)
                .accessibilityIdentifier("kept-draft")
        }
    }
}

/// Over the files another app handed over: whose message box they are in, and the way to another one.
struct HandedLine: View {
    let model: ConversationModel
    /// A question or permission card stands in the message box's place.
    var behindQuestion = false

    static func words(_ files: [String], title: String, behindQuestion: Bool) -> String {
        guard behindQuestion else { return phoneText("For {0}", title) }
        return files.count == 1 ? phoneText("{0} is kept until you answer", files[0]) : phoneText("{0} files are kept until you answer", files.count)
    }

    var body: some View {
        HStack(spacing: 10) {
            Text(Self.words(model.handed.map(\.name), title: model.title, behindQuestion: behindQuestion)).fadesWhenLong(wrapLines: 1)
            Button("Change") {
                let files = model.handed
                PhoneDoors.shared.moving = .init(files: files, from: model.subject, bots: model.kind == .bot) { model.letGo(files) }
            }
            .fontWeight(.semibold)
            .frame(minHeight: 44)
            .accessibilityLabel(model.kind == .bot ? phoneText("Choose another bot") : phoneText("Choose another session"))
            .accessibilityIdentifier("handed-change")
        }
        .font(.subheadline)
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .padding(.horizontal, 16)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 24)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("handed-for")
    }
}

/// The conversation takes the files that are for it once it is read.
struct TakesHandedFiles: ViewModifier {
    let model: ConversationModel

    func body(content: Content) -> some View {
        content.onChange(of: model.loaded && !model.initialLoadFailed ? PhoneDoors.shared.landing(in: model.subject) : 0, initial: true) { _, some in
            guard some > 0 else { return }
            let files = PhoneDoors.shared.takeLandings(in: model.subject)
            Task { await model.land(files) }
        }
    }
}
