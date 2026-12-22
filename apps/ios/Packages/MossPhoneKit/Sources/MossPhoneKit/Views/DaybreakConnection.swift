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
    /// The environment answered that it isn't paired with this phone.
    @State private var notPaired = false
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
        case .unavailable: return notPaired ? "\(name) isn’t paired with this phone" : "Can’t reach \(name)"
        case .waiting: return loading ?? "Reaching \(name)"
        default: return loading ?? "Connecting"
        }
    }

    var body: some View {
        Group {
            if visible || failed || preview != nil {
                if compact {
                    VStack(spacing: 8) {
                        DaybreakScene(app: destination?.app ?? .moss, phase: phase, compact: true)
                        Text(line).font(.headline).multilineTextAlignment(.center)
                        recovery
                    }.frame(maxWidth: .infinity)
                } else {
                    DaybreakPage(app: destination?.app ?? .moss, phase: phase, title: line,
                                 detail: phase == .unavailable ? (notPaired ? "Show its pairing code and pair it again." : "Open MOSS on \(name) and check that it’s online.") :
                                    phase == .waiting && loading == nil ? "Taking a little longer" : "") {
                        recovery
                    }
                }
            } else { Color.clear.accessibilityHidden(true) }
        }
        .task(id: attempt) {
            guard preview == nil else { return }
            slow = false
            expired = false
            notPaired = false
            do {
                try await Task.sleep(for: .milliseconds(200))
                visible = true
                try await Task.sleep(for: .milliseconds(2800))
                slow = true
                try await Task.sleep(for: .seconds(7))
                // With no environment yet there is nothing to ask. Otherwise the link says what its tries came to: it is
                // told once it is true, and goes again if the link gets somewhere.
                guard let destination, destination.host != nil else { expired = true; return }
                while true {
                    let reach = await destination.client.linkReach()
                    notPaired = reach == .notPaired
                    expired = reach == .cantReach || reach == .notPaired
                    try await Task.sleep(for: .milliseconds(500))
                }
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
            for await status in statuses {
                // The network is back: dialled now, not at the next try.
                if offline && !status { await destination?.client.networkChanged() }
                offline = status
            }
        }
        .sheet(isPresented: Binding(get: { pairing != nil }, set: { if !$0 { pairing = nil } })) {
            if let pairing, let destination {
                PairingScreen(model: pairing, appName: destination.app.displayName, simulatedCamera: destination.simulated,
                              onCancel: { self.pairing = nil }, onPaired: { host in self.pairing = nil; destination.change(host) })
            }
        }
    }

    @ViewBuilder private var recovery: some View {
        if let destination, phase == .unavailable || phase == .offline || expired {
            VStack(spacing: 12) {
                if compact && phase == .unavailable { Text(notPaired ? "Pair it again." : "Open MOSS on \(name).").foregroundStyle(Theme.subtle) }
                DaybreakAction(title: "Try again") {
                    attempt += 1
                    Task {
                        await destination.client.tryAgain()
                        if let retry { await retry() }
                    }
                }
                if !alternatives.isEmpty {
                    Menu("Switch environment") {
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
                    }.buttonStyle(.bordered)
                }
                Button(notPaired ? "Pair again" : "Pair another environment") {
                    pairing = PairingModel(client: destination.client, app: destination.app)
                }
                if switchFailed { Text("Couldn’t switch environments.").foregroundStyle(Theme.subtle) }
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
    @State private var entered: String?
    @State private var noProvider = false
    @State private var retry = 0
    private struct Attempt: Equatable { let host: String?; let number: Int }

    func body(content: Content) -> some View {
        Group {
            if let preview { DaybreakConnecting(preview: preview) }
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
        .environment(\.phoneDestination, destination)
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
        // A link that came up and dropped again before this looked is waited for again: the page never stays on a link
        // that is up.
        if await destination.client.connectionState() != .connected {
            for await event in stream {
                guard !Task.isCancelled else { return }
                if case .connection(.connected) = event, await destination.client.connectionState() == .connected { break }
            }
        }
        guard !Task.isCancelled, await destination.client.connectionState() == .connected else { return }
        entered = host.id
        if let options = try? await destination.client.newBotOptions(), !Task.isCancelled {
            noProvider = options.models.isEmpty
        }
    }
}

extension AppLaunch {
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
