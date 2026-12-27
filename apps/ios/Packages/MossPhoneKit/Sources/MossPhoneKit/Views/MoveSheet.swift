import SwiftUI

/// Moves a session or chat to another environment: where to, what goes along, and how it goes.
struct MoveSheet: View {
    @State private var model: MoveModel
    /// Shows a session once it is there.
    let open: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var all = false
    @State private var noted = false

    init(row: SessionRow, client: EngineClient, open: @escaping (String) -> Void) {
        _model = State(initialValue: MoveModel(row: row, client: client)); self.open = open
    }
    private var chat: Bool { model.row.chat }
    private var name: String { model.row.title ?? model.row.untitled }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if !model.loaded { ProgressView().frame(maxWidth: .infinity) }
                    else if model.isOff { off }
                    else if model.stand == nil && model.to == nil { choice }
                    else { stand }
                    if let why = model.refused { Text(why).foregroundStyle(Theme.subtle).accessibilityIdentifier("move-refused") }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20).padding(.vertical, 12)
            }
            .scrollBounceBehavior(.basedOnSize)
            .safeAreaInset(edge: .bottom) { VStack(spacing: 8) { if model.loaded { answers } }.padding(.horizontal, 20).padding(.vertical, 12).disabled(model.busy) }
            .navigationTitle(model.computer.isEmpty || model.isOff ? (chat ? phoneText("Move chat") : phoneText("Move session")) : phoneText("Move to ") + model.computer)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .tint(.primary)
        .presentationDetents([.medium, .large])
        // Its words stand over a conversation: a bright bubble doesn't shine through them.
        .presentationBackground(Color(uiColor: .systemBackground))
        .task { await model.load() }
        .task(id: model.stand?.underWay == true) { await model.follow() }
        .accessibilityIdentifier("move-sheet")
    }

    private func quiet(_ words: String) -> some View { Text(words).font(.subheadline).foregroundStyle(Theme.subtle) }
    private func answer(_ words: String, main: Bool = false, _ press: @escaping () async -> Void) -> some View {
        Button { Task { await press() } } label: { Text(words).frame(maxWidth: .infinity).foregroundStyle(main ? Color(uiColor: .systemBackground) : Color.primary) }
            .modifier(CardButtonLook(filled: main)).controlSize(.large).tint(Theme.accent)
    }
    private func show(_ id: String) { dismiss(); open(id) }

    @ViewBuilder private var off: some View {
        Text(phoneText("{0} is off. A copy has what was said, without the files: they are on {1} and stay there.", model.row.computer, model.row.computer))
    }
    @ViewBuilder private var choice: some View {
        if model.others.isEmpty { quiet(phoneText("There is no other environment to move it to.")) } else {
            Text(name).font(.headline).fadesWhenLong(wrapLines: 2)
            VStack(spacing: 0) {
                ForEach(model.others, id: \.name) { e in
                    let away = e.state != nil && e.state != "online"
                    Button { Task { await model.pick(e.name) } } label: {
                        HStack(spacing: 12) {
                            MossGlyph(.monitor)
                            Text(e.name).fadesWhenLong(wrapLines: 1)
                            Spacer(minLength: 0)
                            if away { Text("Off").foregroundStyle(Theme.subtle) } else { MossGlyph(.chevronRight, size: 18).foregroundStyle(Theme.subtle) }
                        }.frame(minHeight: 48).contentShape(.rect)
                    }
                    .buttonStyle(.plain).disabled(away || model.busy)
                    .accessibilityElement(children: .combine).accessibilityIdentifier("move-to-" + e.name)
                }
            }
        }
    }
    @ViewBuilder private var stand: some View {
        let to = model.computer, s = model.stand
        switch s?.state {
        case nil: if !chat { Text(phoneText("Its agent is asked first what it still needs on {0}. Nothing is copied before you say so.", to)) }
        case .packing:
            Text(chat ? phoneText("Looking at how large the chat is") : phoneText("Getting ready to move to {0}", to))
            if s?.asking == true { quiet(phoneText("Its agent is asked now what it needs.")) }
        case .ready:
            Text(chat ? phoneText("The whole chat goes to {0}, with every file in its folder.", to) : phoneText("It will lie on {0} in {1}.", to, MoveStand.placeWords(s?.place ?? "")) + (s?.worktree == true ? phoneText(" That is a worktree of the clone there.") : ""))
            if let size = s?.size, let free = s?.free { quiet(phoneText("{0}, of {1} free there", MoveStand.words(size), MoveStand.words(free))) }
            if !model.stays.isEmpty {
                let names = model.stays.map { $0.split(separator: "/").last.map(String.init) ?? $0 }
                Text(names.count == 1 ? phoneText("The folder you added, {0}, stays where it is: the chat can't open it from there.", names[0])
                     : phoneText("The folders you added, {0}, stay where they are: the chat can't open them from there.", names.joined(separator: ", ")))
            }
            ForEach(s?.left ?? [], id: \.self) { Text($0) }
            if s?.agent == "silent" { quiet(phoneText("Its agent didn't answer, so this list is from the record.")) }
            if let note = s?.note, !note.isEmpty {
                fold(phoneText("What its agent says"), $noted)
                if noted { quiet(note) }
            }
            things(s?.things ?? [])
            if !chat { quiet(phoneText("The folder on {0} stays as it is.", model.row.computer)) }
        case .moving:
            Text(s?.step == "reading" ? phoneText("Reading the folder") : s?.step == "placing" ? phoneText("Putting it in place on {0}", to) : phoneText("Copying to {0}", to))
            ProgressView(value: Double(s?.percent ?? (s?.step == "placing" ? 100 : 0)), total: 100).tint(Theme.accent)
            quiet(phoneText("If you stop, nothing is left there."))
        case .waiting:
            Text(phoneText("{0} can't be reached. Whether it has the {1} is known when it is back.", to, chat ? phoneText("chat") : phoneText("session")))
            if s?.copy == nil { quiet(phoneText("{0} may have gone on with it. You can go on with a copy.", to)) }
        case .done:
            Text(phoneText("It is on {0} now.", to))
            if !chat, let root = s?.root { quiet(MoveStand.placeWords(root)) }
        case .failed: Text(s?.why ?? phoneText("That didn't work."))
        case .stopped: Text("Not moved.")
        }
    }
    private func fold(_ words: String, _ on: Binding<Bool>) -> some View {
        Button { on.wrappedValue.toggle() } label: {
            HStack(spacing: 6) { Text(words); MossGlyph(on.wrappedValue ? .chevronDown : .chevronRight, size: 16) }.frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain).foregroundStyle(Theme.subtle).accessibilityValue(on.wrappedValue ? phoneText("Shown") : phoneText("Hidden"))
    }
    @ViewBuilder private func things(_ list: [MoveStand.Thing]) -> some View {
        let main = list.filter { !$0.folded }, rest = list.filter(\.folded)
        if !list.isEmpty { Text("Goes along with the folder").font(.headline).accessibilityAddTraits(.isHeader) }
        ForEach(main) { thing($0) }
        if !rest.isEmpty {
            fold(rest.count == 1 ? phoneText("1 more it only read or named") : phoneText("{0} more it only read or named", rest.count), $all)
            if all { ForEach(rest) { thing($0) } }
        }
    }
    private func thing(_ t: MoveStand.Thing) -> some View {
        let on = model.taken.contains(t.id)
        return Button { if on { model.taken.remove(t.id) } else { model.taken.insert(t.id) } } label: {
            HStack(spacing: 12) {
                MossGlyph(on ? .checkCircle : .circle, size: 22).foregroundStyle(on ? Color.primary : Theme.subtle)
                VStack(alignment: .leading, spacing: 2) {
                    Text(t.name).fadesWhenLong(wrapLines: 1)
                    if let says = t.says { Text(says).font(.subheadline).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2) }
                }
                Spacer(minLength: 8)
                Text(MoveStand.words(t.size)).font(.subheadline).foregroundStyle(Theme.subtle)
            }.frame(minHeight: 48).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityAddTraits(on ? .isSelected : [])
    }

    @ViewBuilder private var answers: some View {
        let s = model.stand, kind = chat ? phoneText("chat") : phoneText("session")
        if model.isOff { answer(phoneText("Go on with a copy"), main: true) { if let id = await model.copy() { show(id) } } }
        else if s == nil, model.to != nil {
            if chat { if model.refused != nil { answer(phoneText("Try again"), main: true) { await model.begin(asks: false) } } }
            else {
                answer(phoneText("Continue"), main: true) { await model.begin(asks: true) }
                answer(phoneText("Continue without asking")) { await model.begin(asks: false) }
            }
        } else {
            switch s?.state {
            case .packing, .moving: answer(phoneText("Stop")) { await model.stop() }
            case .ready:
                answer(phoneText("Move to {0}", model.computer), main: true) { await model.go() }
                answer(phoneText("Cancel")) { await model.stop(); dismiss() }
            case .waiting:
                if let copy = s?.copy { answer(phoneText("Open the copy"), main: true) { show(copy) } }
                else { answer(phoneText("Go on with a copy"), main: true) { if let id = await model.copy() { show(id) } } }
            case .done: answer(phoneText("Open the {0}", kind), main: true) { show(model.row.id) }
            case .failed, .stopped: answer(phoneText("Try again"), main: true) { await model.begin(asks: !chat) }
            case nil: EmptyView()
            }
        }
    }
}
