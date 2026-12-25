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
            .navigationTitle(model.computer.isEmpty || model.isOff ? (chat ? "Move chat" : "Move session") : "Move to " + model.computer)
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
        Text("\(model.row.computer) is off. A copy has what was said, without the files: they are on \(model.row.computer) and stay there.")
    }
    @ViewBuilder private var choice: some View {
        if model.others.isEmpty { quiet("There is no other environment to move it to.") } else {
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
        case nil: if !chat { Text("Its agent is asked first what it still needs on \(to). Nothing is copied before you say so.") }
        case .packing:
            Text(chat ? "Looking at how large the chat is" : "Getting ready to move to \(to)")
            if s?.asking == true { quiet("Its agent is asked now what it needs.") }
        case .ready:
            Text(chat ? "The whole chat goes to \(to), with every file in its folder." : "It will lie on \(to) in \(MoveStand.placeWords(s?.place ?? ""))." + (s?.worktree == true ? " That is a worktree of the clone there." : ""))
            if let size = s?.size, let free = s?.free { quiet("\(MoveStand.words(size)), of \(MoveStand.words(free)) free there") }
            if !model.stays.isEmpty {
                let names = model.stays.map { $0.split(separator: "/").last.map(String.init) ?? $0 }
                Text(names.count == 1 ? "The folder you added, \(names[0]), stays where it is: the chat can't open it from there."
                     : "The folders you added, \(names.joined(separator: ", ")), stay where they are: the chat can't open them from there.")
            }
            ForEach(s?.left ?? [], id: \.self) { Text($0) }
            if s?.agent == "silent" { quiet("Its agent didn't answer, so this list is from the record.") }
            if let note = s?.note, !note.isEmpty {
                fold("What its agent says", $noted)
                if noted { quiet(note) }
            }
            things(s?.things ?? [])
            if !chat { quiet("The folder on \(model.row.computer) stays as it is.") }
        case .moving:
            Text(s?.step == "reading" ? "Reading the folder" : s?.step == "placing" ? "Putting it in place on \(to)" : "Copying to \(to)")
            ProgressView(value: Double(s?.percent ?? (s?.step == "placing" ? 100 : 0)), total: 100).tint(Theme.accent)
            quiet("If you stop, nothing is left there.")
        case .waiting:
            Text("\(to) can't be reached. Whether it has the \(chat ? "chat" : "session") is known when it is back.")
            if s?.copy == nil { quiet("\(to) may have gone on with it. You can go on with a copy.") }
        case .done:
            Text("It is on \(to) now.")
            if !chat, let root = s?.root { quiet(MoveStand.placeWords(root)) }
        case .failed: Text(s?.why ?? "That didn't work.")
        case .stopped: Text("Not moved.")
        }
    }
    private func fold(_ words: String, _ on: Binding<Bool>) -> some View {
        Button { on.wrappedValue.toggle() } label: {
            HStack(spacing: 6) { Text(words); MossGlyph(on.wrappedValue ? .chevronDown : .chevronRight, size: 16) }.frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain).foregroundStyle(Theme.subtle).accessibilityValue(on.wrappedValue ? "Shown" : "Hidden")
    }
    @ViewBuilder private func things(_ list: [MoveStand.Thing]) -> some View {
        let main = list.filter { !$0.folded }, rest = list.filter(\.folded)
        if !list.isEmpty { Text("Goes along with the folder").font(.headline).accessibilityAddTraits(.isHeader) }
        ForEach(main) { thing($0) }
        if !rest.isEmpty {
            fold(rest.count == 1 ? "1 more it only read or named" : "\(rest.count) more it only read or named", $all)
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
        let s = model.stand, kind = chat ? "chat" : "session"
        if model.isOff { answer("Go on with a copy", main: true) { if let id = await model.copy() { show(id) } } }
        else if s == nil, model.to != nil {
            if chat { if model.refused != nil { answer("Try again", main: true) { await model.begin(asks: false) } } }
            else {
                answer("Continue", main: true) { await model.begin(asks: true) }
                answer("Continue without asking") { await model.begin(asks: false) }
            }
        } else {
            switch s?.state {
            case .packing, .moving: answer("Stop") { await model.stop() }
            case .ready:
                answer("Move to \(model.computer)", main: true) { await model.go() }
                answer("Cancel") { await model.stop(); dismiss() }
            case .waiting:
                if let copy = s?.copy { answer("Open the copy", main: true) { show(copy) } }
                else { answer("Go on with a copy", main: true) { if let id = await model.copy() { show(id) } } }
            case .done: answer("Open the \(kind)", main: true) { show(model.row.id) }
            case .failed, .stopped: answer("Try again", main: true) { await model.begin(asks: !chat) }
            case nil: EmptyView()
            }
        }
    }
}
