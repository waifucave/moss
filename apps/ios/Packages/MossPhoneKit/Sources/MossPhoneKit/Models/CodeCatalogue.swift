import Foundation

struct PluginInfo: Decodable, Sendable {
    let id, version, source, scope: String
    let name: Words
    var description: Words?
    let enabled, pinned: Bool
    var capabilities, networkHosts, helperPermissions: [String]?
    var computers: [String: [String]]?
    var okFrom: String?
    /// From where its tools on a device are used: `attached` or `home`. None: it has no tools there.
    var place: String?
}
struct PluginSources: Decodable, Sendable {
    struct Source: Identifiable, Decodable, Sendable {
        let url: String
        var name, error: String?
        var id: String { url }
    }
    let indexes: [Source]
}
struct PluginMatches: Decodable, Sendable {
    struct Version: Decodable, Sendable { let version: String }
    struct Entry: Decodable, Sendable {
        let id, index: String
        var name, description: Words?
        let versions: [Version]
        var installed: String?
        var key: String { index + "#" + id }
    }
    let entries: [Entry]
}
struct ConnectorList: Decodable, Sendable {
    struct Connector: Identifiable, Decodable, Sendable {
        let id, name, about, address, access: String
        var limit, plugin: String?
    }
    struct Part: Identifiable, Decodable, Sendable {
        let id, name, about, plugin, asks: String
        let on: Bool
        var setUp: Bool?
    }
    let connectors: [Connector]
    var parts: [Part]?
}
struct CatalogueUpdate: Decodable, Sendable {
    struct Row: Identifiable, Decodable, Sendable {
        let id, from, to: String
        var why: String?
    }
    let updated: [Row]
    var offered, failed: [Row]?
}
struct CatalogueInstall: Decodable, Sendable {
    let id, state: String
    var card: String?
}
enum CatalogueSource: Sendable {
    case index(String, url: String, version: String?)
    case package(String)
    case connector(String)
    case part(String)
}

extension HostRequest where Answer == PluginSources {
    static var sources: Self { make("plugin.index.list") { data, _ in try JSONDecoder().decode(PluginSources.self, from: data) } }
}
extension HostRequest where Answer == PluginMatches {
    static func findPlugins(_ query: String) -> Self {
        make("plugin.index.search", ["query": query, "limit": 200]) { data, _ in try JSONDecoder().decode(PluginMatches.self, from: data) }
    }
}
extension HostRequest where Answer == ConnectorList {
    static var availableConnectors: Self {
        make("plugin.connector.list") { data, _ in try JSONDecoder().decode(ConnectorList.self, from: data) }
    }
}
private struct PluginAnswer: Decodable { let plugin: PluginInfo }

private struct LogAnswer: Decodable {
    struct Plugin: Decodable { let id: String; let logTail: [String] }
    let plugin: Plugin
}

extension HostRequest where Answer == [String] {
    /// Ask explicitly only on the log page. A normal plugin.get returns an empty tail on a phone.
    static func pluginLog(_ id: String) -> Self {
        make("plugin.get", ["id": id, "logTail": true]) { data, visible in
            let plugin = try JSONDecoder().decode(LogAnswer.self, from: data).plugin
            guard plugin.id == id else { throw SessionPanelUnavailable() }
            return plugin.logTail.map { visible($0) }
        }
    }
}

extension HostRequest where Answer == PluginInfo {
    static func pluginDetails(_ id: String) -> Self {
        make("plugin.get", ["id": id]) { data, _ in try JSONDecoder().decode(PluginAnswer.self, from: data).plugin }
    }
}
extension HostRequest where Answer == CatalogueInstall {
    static func install(_ source: CatalogueSource) -> Self {
        var item: [String: String]
        switch source {
        case .index(let id, let url, let version):
            item = ["from": "index", "id": id, "index": url]
            if let version { item["version"] = version }
        case .package(let name): item = ["from": "npm", "name": name]
        case .connector(let url): item = ["from": "wrap", "kind": "mcp-url", "value": url]
        case .part(let id): item = ["from": "part", "id": id]
        }
        return make("plugin.install", ["source": item]) { data, _ in try JSONDecoder().decode(CatalogueInstall.self, from: data) }
    }
}
extension HostRequest where Answer == CatalogueUpdate {
    static var checkUpdates: Self {
        make("plugin.update", ["list": true]) { data, _ in try JSONDecoder().decode(CatalogueUpdate.self, from: data) }
    }
    static func updatePlugin(_ id: String) -> Self {
        make("plugin.update", ["id": id, "card": true]) { data, _ in try JSONDecoder().decode(CatalogueUpdate.self, from: data) }
    }
}
extension HostRequest where Answer == HostOutcome {
    static func pinPlugin(_ id: String, _ pinned: Bool) -> Self { change("plugin.pin", ["id": id, "pinned": pinned]) }
    static func pluginScope(_ id: String, _ scope: String?) -> Self {
        change("plugin.setScope", ["id": id, "scope": scope.map { $0 as Any } ?? NSNull()])
    }
    static func pluginPlace(_ id: String, _ place: String) -> Self { change("plugin.setPlace", ["id": id, "place": place]) }
    static func pluginTargets(_ id: String, target: String, names: [String]) -> Self {
        change("plugin.setComputers", ["id": id, "target": target, "computers": names])
    }
    static func leaveOff(_ id: String, on environment: String, out: Bool) -> Self {
        change("plugin.setOptedOut", ["id": id, "computer": environment, "out": out])
    }
    static func signOut(_ id: String, index: Int) -> Self {
        change("plugin.auth.signOut", ["id": id, "index": index, "card": true])
    }
    static func addIndex(_ url: String) -> Self { change("plugin.index.add", ["url": url]) }
    static func removeIndex(_ url: String) -> Self { change("plugin.index.remove", ["url": url, "card": true]) }
    static func connectorSignIn(_ session: String, plugin: String) -> Self {
        change("session.connectorSignIn", ["id": session, "plugin": plugin])
    }
}
