import Foundation

/// A panel a plugin adds beside a coding session. Its environment draws it; the phone watches and uses it as it does a browser tab.
public struct PluginPanel: Identifiable, Hashable, Sendable {
    /// `<plugin>#<key>`, handed back exactly.
    public var id: String
    public var title: String
    public var plugin: String
    /// The size it is drawn at, in points: what is left on the page, within what the environment draws.
    static func size(in room: CGSize) -> (width: Int, height: Int) {
        (min(2048, max(280, Int(room.width))), min(2048, max(280, Int(room.height))))
    }
}

public extension HostRequest where Answer == [PluginPanel] {
    static func pluginPanels(of session: String) -> Self {
        make("session.pluginPanels", ["id": session]) { data, visible in
            struct Page: Decodable { struct Row: Decodable { let id, title, plugin: String }; let panels: [Row] }
            return try JSONDecoder().decode(Page.self, from: data).panels.map { PluginPanel(id: $0.id, title: visible($0.title), plugin: $0.plugin) }
        }
    }
}
public extension HostRequest where Answer == ViewableTab {
    /// Opened again, it is the same tab, at this size.
    static func openPanel(_ panel: String, of session: String, width: Int, height: Int) -> Self {
        make("session.openPluginPanel", ["id": session, "panel": panel, "width": width, "height": height]) { data, visible in
            struct Page: Decodable {
                struct Tab: Decodable { struct Size: Decodable { let width, height: Int }; let id, computer, title: String; let viewport: Size; let heldByUser: Bool }
                let tab: Tab
            }
            let t = try JSONDecoder().decode(Page.self, from: data).tab
            // (Its address is the app's own page: nothing to show.)
            return ViewableTab(id: t.id, computer: t.computer, owner: .other, title: visible(t.title), url: "", width: t.viewport.width, height: t.viewport.height, heldByUser: t.heldByUser)
        }
    }
}
