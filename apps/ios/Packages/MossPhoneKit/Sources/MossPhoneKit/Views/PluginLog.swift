import SwiftUI

struct PluginLinks: View {
    let client: EngineClient
    let plugin: HostPlugin
    @State private var features: [String] = []

    var body: some View {
        Section {
            if features.contains("plugins") {
                NavigationLink("Version and access") {
                    AnyView(InstalledPlugin(client: client, initial: plugin, fromSettings: true))
                }
            }
            if features.contains("pluginLog") {
                NavigationLink("Plugin log") { PluginLog(client: client, plugin: plugin) }
                    .accessibilityIdentifier("plugin-log")
            }
        }
        .task {
            let controls = try? await client.phoneControls()
            if !Task.isCancelled { features = controls?.features ?? [] }
        }
    }
}

private struct PluginLog: View {
    let client: EngineClient
    let plugin: HostPlugin
    @Environment(\.scenePhase) private var phase
    @State private var lines: [String]?
    @State private var failed = false
    @State private var revision = 0

    var body: some View {
        List {
            Section {
                if failed { Text("Couldn’t load from this environment") }
                else if let lines {
                    if lines.isEmpty { Text("No log entries yet.") }
                    else {
                        ForEach(lines.indices, id: \.self) { i in
                            Text(verbatim: lines[i]).font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } else { ProgressView() }
            } header: { Text(verbatim: plugin.name) }
        }
        .navigationTitle("Plugin log").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Refresh") { revision += 1 } }
        .task(id: phase == .active ? revision : nil) {
            lines = nil
            failed = false
            guard phase == .active else { return }
            do {
                let latest = try await client.host(.pluginLog(plugin.id))
                if !Task.isCancelled { lines = latest }
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
}
