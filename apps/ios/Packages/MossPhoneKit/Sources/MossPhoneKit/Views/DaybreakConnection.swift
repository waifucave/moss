import SwiftUI
import Network

struct PhoneDestination {
    let app: PhoneApp
    let client: any EngineClient
    let host: PairedComputer?
    let simulated: Bool
    let change: @MainActor (PairedComputer) -> Void
}

extension EnvironmentValues {
    @Entry var phoneDestination: PhoneDestination? = nil
}

struct DaybreakConnecting: View {
    @Environment(\.phoneDestination) private var destination
    @Environment(\.scenePhase) private var scenePhase
    var loading: String?
    var compact = false
    var failed = false
    var retry: (() async -> Void)?
    var preview: DaybreakPhase?
    @State private var visible = false
    @State private var slow = false
    @State private var expired = false
    @State private var offline = false
    @State private var attempt = 0
    @State private var alternatives: [PairedHost] = []
    @State private var pairing: PairingModel?
    @State private var switching = false
    @State private var switchFailed = false

    private var name: String { destination?.host?.name ?? "your environment" }
    private var phase: DaybreakPhase { preview ?? .link(offline: offline, slow: slow, expired: expired || failed) }
    private var line: String {
        switch phase {
        case .offline: return "No network connection"
        case .unavailable: return "Can’t reach \(name)"
        case .waiting: return loading ?? "Reaching \(name)"
        default: return loading ?? "Connecting"
        }
    }

    private var detail: String {
        switch phase {
        case .offline: return "Check Wi-Fi or mobile data."
        case .unavailable: return "Open MOSS on \(name) and check that it’s online."
        default: return "Taking a little longer"
        }
    }

    private var shows: Bool { visible || failed || preview != nil }

    var body: some View {
        Group {
            if compact {
                VStack(spacing: 10) {
                    StartMarkView(app: destination?.app ?? .moss, resting: phase == .unavailable || phase == .offline)
                    Text(line).font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .opacity(phase == .reaching ? 0 : 1)
                    if phase != .waiting { recovery }
                }.frame(maxWidth: .infinity).opacity(shows ? 1 : 0).accessibilityHidden(!shows)
            } else {
                StartWait(app: destination?.app ?? .moss, phase: phase, visible: shows)
                    .modifier(StartCard(phase: phase, shown: shows, title: line, detail: detail, held: pairing != nil) {
                        recovery.sheet(isPresented: pairingUp) { pairingScreen }
                    })
            }
        }
        .task(id: attempt) {
            guard preview == nil else { return }
            slow = false
            expired = false
            do {
                try await Task.sleep(for: .milliseconds(200))
                visible = true
                try await Task.sleep(for: .milliseconds(2800))
                slow = true
                try await Task.sleep(for: .seconds(7))
                expired = true
            } catch {}
        }
        .task(id: scenePhase) {
            guard preview == nil, scenePhase == .active, destination?.simulated == false else { return }
            let monitor = NWPathMonitor()
            let statuses = AsyncStream<Bool> { stream in
                monitor.pathUpdateHandler = { path in stream.yield(path.status == .unsatisfied) }
                stream.onTermination = { _ in monitor.cancel() }
                monitor.start(queue: DispatchQueue(label: "moss.phone.network"))
            }
            for await status in statuses { offline = status }
        }
        .sheet(isPresented: compact ? pairingUp : .constant(false)) { pairingScreen }
    }

    private var pairingUp: Binding<Bool> { Binding(get: { pairing != nil }, set: { if !$0 { pairing = nil } }) }

    @ViewBuilder private var pairingScreen: some View {
        if let pairing, let destination {
            PairingScreen(model: pairing, appName: destination.app.displayName, simulatedCamera: destination.simulated,
                          onCancel: { self.pairing = nil }, onPaired: { host in self.pairing = nil; destination.change(host) })
        }
    }

    @ViewBuilder private var recovery: some View {
        if let destination, phase == .waiting || phase == .unavailable || phase == .offline {
            VStack(spacing: 8) {
                if phase != .waiting {
                    Button("Try again") {
                        attempt += 1
                        Task {
                            await destination.client.networkChanged()
                            if let retry { await retry() }
                        }
                    }
                    .buttonStyle(StartPill(primary: true))
                }
                Menu {
                    ForEach(alternatives) { host in
                        Button(host.name) {
                            switching = true
                            Task {
                                defer { switching = false }
                                do { destination.change(try await destination.client.selectHost(id: host.id)) }
                                catch { switchFailed = true }
                            }
                        }
                    }
                    Divider()
                    Button("Pair another environment") {
                        pairing = PairingModel(client: destination.client, app: destination.app)
                    }
                } label: { Text("Switch environment") }
                .menuStyle(.button).buttonStyle(StartPill())
                if switchFailed { Text("Couldn’t switch environments.").font(.footnote).foregroundStyle(Theme.subtle) }
            }
            .disabled(switching)
            .task(id: destination.host?.id) {
                alternatives = await destination.client.hosts().filter { !$0.isActive }
            }
        }
    }
}

/// Hold back the first empty shell only. Once the link has carried data, the existing
/// reconnect bars keep the conversation, drafts and pending cards on screen.
struct DaybreakArrival: ViewModifier {
    let destination: PhoneDestination
    var preview: DaybreakPhase?
    /// Pictures only: the link comes up after a moment, and the leaving may be held still.
    var opening: DaybreakOpening?
    @State private var opened = false
    @State private var entered: String?
    @State private var noProvider = false
    @State private var retry = 0
    private struct Attempt: Equatable { let host: String?; let number: Int }

    func body(content: Content) -> some View {
        Group {
            if let preview { DaybreakConnecting(preview: preview) }
            else if opening != nil && !opened { DaybreakConnecting(preview: .reaching) }
            else if let host = destination.host, !destination.simulated && entered != host.id {
                DaybreakConnecting(retry: { retry += 1 })
            } else {
                content.safeAreaInset(edge: .top, spacing: 0) {
                    if noProvider, let host = destination.host {
                        Text("Add a model provider in MOSS on \(host.name).")
                            .font(.footnote).foregroundStyle(Theme.subtle).padding(.horizontal).padding(.vertical, 6)
                            .frame(maxWidth: .infinity).background(.bar)
                    }
                }
            }
        }
        .modifier(StartCover(app: destination.app, connected: destination.host != nil && entered == destination.host?.id && (opening == nil || opened),
                             held: opening?.held))
        .environment(\.phoneDestination, destination)
        .task {
            guard let opening else { return }
            try? await Task.sleep(for: .seconds(opening.held == nil ? 12 : 2))
            opened = true
        }
        .task(id: Attempt(host: destination.host?.id, number: retry)) {
            entered = nil
            noProvider = false
            guard let host = destination.host, preview == nil else { return }
            if destination.simulated { entered = host.id; return }
            if retry > 0 { _ = await destination.client.pairedComputer }
            await waitForLink(host)
        }
    }

    private func waitForLink(_ host: PairedComputer) async {
        let stream = await destination.client.events()
        if await destination.client.connectionState() != .connected {
            for await event in stream {
                guard !Task.isCancelled else { return }
                if case .connection(.connected) = event { break }
            }
        }
        guard !Task.isCancelled, await destination.client.connectionState() == .connected else { return }
        entered = host.id
        if let options = try? await destination.client.newBotOptions(), !Task.isCancelled {
            noProvider = options.models.isEmpty
        }
    }
}

struct DaybreakOpening { var held: TimeInterval? }

extension AppLaunch {
    /// `daybreak-connect`: the link comes up twelve seconds in. `daybreak-connect-650`: held 650 ms into the leaving.
    var daybreakOpening: DaybreakOpening? {
        #if DEBUG
        guard let settingsTab, settingsTab.hasPrefix("daybreak-connect") else { return nil }
        return DaybreakOpening(held: Double(settingsTab.dropFirst("daybreak-connect-".count)).map { $0 / 1000 })
        #else
        return nil
        #endif
    }
    var daybreakPreview: DaybreakPhase? {
        #if DEBUG
        switch settingsTab {
        case "daybreak-reaching": return .reaching
        case "daybreak-waiting": return .waiting
        case "daybreak-offline": return .offline
        case "daybreak-unavailable": return .unavailable
        default: break
        }
        #endif
        return nil
    }
}
