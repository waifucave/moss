import SwiftUI

/// The panel's section names and default positions (moss/panel, client/order.ts).
enum OverviewOrder {
    static let names = ["environment", "agents", "connectors", "outputs", "changes", "pins", "tasks"]
    static func sections(_ kept: String) -> [String] {
        var order = [String]()
        for part in kept.split(separator: ",") {
            let name = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if names.contains(name), !order.contains(name) { order.append(name) }
        }
        for (index, key) in names.enumerated() where !order.contains(key) {
            let after = index == 0 ? nil : order.firstIndex(of: names[index - 1])
            order.insert(key, at: after.map { $0 + 1 } ?? 0)
        }
        return order
    }
    static func title(_ key: String) -> String {
        switch key { case "tasks": "Background tasks"; case "pins": "Pinned answers"; default: key.capitalized }
    }
}

struct WorkOverview: View {
    let board: WorkBoard
    let controls: SessionControls
    @Environment(SessionsListModel.self) private var sessions
    @AppStorage("code.overview.sections") private var kept = ""
    @State private var outputs: SessionOutputs?
    @State private var options: SessionOptions?
    @State private var arranging = false
    @State private var folded = Set<String>()

    private var agents: [SessionRow] {
        sessions.rows.filter { ($0.parent == board.id || $0.startedBy == board.id) && $0.archived != true && $0.sideOf == nil }
    }
    private var shown: [String] {
        OverviewOrder.sections(kept).filter { key in
            switch key {
            case "agents": !agents.isEmpty
            case "outputs": outputs?.items.isEmpty == false
            case "pins": board.pins?.isEmpty == false
            case "connectors": options?.connectors.isEmpty == false
            case "tasks": board.list != nil
            default: true
            }
        }
    }

    var body: some View {
        List {
            ForEach(shown, id: \.self) { key in
                Section {
                    DisclosureGroup(isExpanded: Binding(get: { !folded.contains(key) }, set: { on in
                        if on { folded.remove(key) } else { folded.insert(key) }
                    })) {
                        rows(key)
                    } label: { Text(OverviewOrder.title(key)).font(.headline).frame(minHeight: 44) }
                }
            }
        }
        .navigationTitle("Overview").navigationBarTitleDisplayMode(.inline)
        .modifier(WatchesWork(board: board))
        .task {
            async let files = try? board.client.outputs(board.id)
            async let settings = try? board.client.options(session: board.id)
            (outputs, options) = await (files, settings)
            await board.readPins()
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { Button("Reorder") { arranging = true } }
        }
        .sheet(isPresented: $arranging) {
            NavigationStack {
                let order = OverviewOrder.sections(kept)
                List {
                    ForEach(order, id: \.self) { key in Text(OverviewOrder.title(key)).frame(minHeight: 44) }
                        .onMove { from, to in
                            var changed = order
                            changed.move(fromOffsets: from, toOffset: to)
                            kept = changed.joined(separator: ",")
                        }
                    Button("Reset order") { kept = "" }
                }
                .environment(\.editMode, .constant(.active))
                .navigationTitle("Section order").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { arranging = false } } }
            }.tint(.primary)
        }
    }

    @ViewBuilder private func rows(_ key: String) -> some View {
        switch key {
        case "environment":
            Text(controls.row.computer)
            if let root = controls.row.root { Text(verbatim: root).font(.footnote).foregroundStyle(Theme.subtle) }
            if let branch = controls.row.branch { Text(verbatim: branch).font(.footnote).foregroundStyle(Theme.subtle) }
        case "agents":
            ForEach(agents) { row in
                Button { board.showing = nil; controls.openSession(row) } label: {
                    VStack(alignment: .leading) {
                        Text(row.title ?? row.untitled).fadesWhenLong()
                        if let word = row.word { Text(word).font(.caption).foregroundStyle(Theme.subtle) }
                    }.frame(minHeight: 44)
                }
            }
        case "connectors":
            NavigationLink {
                SessionOptionsList(session: board.id).navigationTitle("Options")
            } label: { Text("Manage connectors").frame(minHeight: 44) }
            ForEach(options?.connectors ?? []) { item in
                LabeledContent(item.name, value: item.on ? "On" : "Off")
            }
        case "outputs":
            if let outputs {
                ForEach(outputs.items) { item in Text(verbatim: Sealed.visible(item.name)).textSelection(.enabled) }
                if outputs.more > 0 { Text("\(outputs.more) more") }
                if let away = outputs.away { Text("\(Sealed.visible(away)) is offline") }
            }
        case "changes":
            NavigationLink {
                SessionChangesList(session: board.id).navigationTitle("Changes")
            } label: { Text("View changes").frame(minHeight: 44) }
        case "pins":
            ForEach(board.pins ?? [], id: \.seq) { pin in
                HStack {
                    Text(verbatim: Sealed.visible(pin.text)).frame(maxWidth: .infinity, alignment: .leading)
                    Button { board.pin(pin.seq, on: false) } label: {
                        MossGlyph(.unpin, size: 19).frame(width: 44, height: 44)
                    }.accessibilityLabel("Unpin answer").disabled(board.busy)
                }
            }
        case "tasks":
            if let list = board.list {
                ForEach(list.top.filter(\.running).prefix(3)) { TaskLink(board: board, controls: controls, row: $0) }
                NavigationLink {
                    WorkList(board: board, controls: controls)
                } label: { Text("All tasks (\(list.running + list.finished))").frame(minHeight: 44) }
            }
        default: EmptyView()
        }
    }
}
