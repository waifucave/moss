import SwiftUI

/// A plugin's panel in a tab of its own: drawn on the environment at this page's size, watched and taken over as a browser tab is.
struct PluginPanelView: View {
    let board: WorkBoard
    let panel: PluginPanel
    @Environment(\.scenePhase) private var scene
    @State private var watched: TabWatchModel?
    @State private var room = CGSize.zero
    @State private var failed = false
    /// Another number: it is opened again.
    @State private var tries = 0
    private struct Ask: Hashable { let width, height, tries: Int; let here: Bool }
    private var ask: Ask {
        // What stands over and under its picture: its name, Take over and a line.
        let size = PluginPanel.size(in: CGSize(width: room.width - 32, height: room.height - 170))
        return Ask(width: size.width, height: size.height, tries: tries, here: room != .zero && scene == .active)
    }

    var body: some View {
        ZStack {
            if let watched {
                // Out of sight nothing is watched, and its environment lets it rest.
                if scene != .background { TabWatchScreen(model: watched, bar: false) { self.watched = nil; tries += 1 } }
            }
            else if failed {
                ContentUnavailableView {
                    Label(phoneText("Couldn’t open this panel"), moss: .warning, size: 48)
                } actions: { Button("Try again") { failed = false; tries += 1 }.buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary) }
            } else { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
        .navigationTitle(panel.title).navigationBarTitleDisplayMode(.inline)
        .task(id: ask) {
            let ask = ask
            guard ask.here, !failed else { return }
            // The page has a size for a moment while it comes up or is turned.
            try? await Task.sleep(for: .milliseconds(watched == nil ? 60 : 400))
            guard !Task.isCancelled else { return }
            do {
                let tab = try await board.client.host(.openPanel(panel.id, of: board.id, width: ask.width, height: ask.height))
                if !Task.isCancelled, watched?.tab.id != tab.id { watched = TabWatchModel(tab: tab, client: board.client) }
            } catch { if !Task.isCancelled, watched == nil { failed = true } }
        }
    }
}
