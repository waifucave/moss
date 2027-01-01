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
    /// Pictures and tests only: the unavailable card as it is once the pairing is gone.
    var previewGone = false
    @State private var visible = false
    @State private var slow = false
    @State private var expired = false
    /// Ten seconds went by. A screen inside the app may still wait with the link up: it offers to try again.
    @State private var late = false
    @State private var offline = false
    /// The environment answered that it isn't paired with this phone.
    @State private var saysNotPaired = false
    /// This phone can't use its entry for the environment.
    @State private var trouble: EntryTrouble?
    @State private var attempt = 0
    @State private var alternatives: [PairedHost] = []
    @State private var pairing: PairingModel?
    @State private var switching = false
    @State private var switchFailed: String?

    private var name: String { destination?.host?.shown ?? "your environment" }
    private var phase: DaybreakPhase { preview ?? .link(offline: offline, slow: slow, expired: expired || failed) }
    private var notPaired: Bool { phase == .unavailable && (saysNotPaired || previewGone) }
    private var line: String {
        switch phase {
        case .offline: return phoneText("No network connection")
        case .unavailable:
            if let trouble { return trouble.title(app: destination?.app ?? .moss, environment: name) }
            return notPaired ? phoneText("{0} isn’t paired with this phone", name) : phoneText("Can’t reach {0}", name)
        case .waiting: return loading ?? phoneText("Reaching {0}", name)
        default: return loading ?? phoneText("Connecting")
        }
    }

    private var detail: String {
        switch phase {
        case .offline: return phoneText("Check Wi-Fi or mobile data.")
        case .unavailable:
            if let trouble { return trouble.help(app: destination?.app ?? .moss) }
            return notPaired ? phoneText("Show its pairing code and pair it again.") : phoneText("Open MOSS on {0} and check that it’s online.", name)
        default: return phoneText("Taking a little longer")
        }
    }

    private var stuck: Bool { phase == .waiting && late && loading != nil }
    private var shows: Bool { visible || failed || preview != nil }

    var body: some View {
        Group {
            if compact {
                VStack(spacing: 10) {
                    StartMarkView(app: destination?.app ?? .moss, resting: phase == .unavailable || phase == .offline)
                    Text(line).font(.subheadline).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                        .opacity(phase == .reaching ? 0 : 1)
                    if trouble != nil, phase == .unavailable {
                        Text(detail).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
                    }
                    if phase != .waiting || stuck { recovery }
                }.frame(maxWidth: .infinity).opacity(shows ? 1 : 0).accessibilityHidden(!shows)
            } else {
                StartWait(app: destination?.app ?? .moss, phase: phase, visible: shows)
                    .modifier(StartCard(phase: phase, shown: shows, title: line, detail: detail, gone: notPaired, held: pairing != nil) {
                        recovery.sheet(isPresented: pairingUp) { pairingScreen }
                    })
            }
        }
        .task(id: attempt) {
            guard preview == nil else { return }
            slow = false
            expired = false
            late = false
            saysNotPaired = false
            trouble = nil
            do {
                try await Task.sleep(for: .milliseconds(200))
                visible = true
                try await Task.sleep(for: .milliseconds(2800))
                slow = true
                try await Task.sleep(for: .seconds(7))
                late = true
                // With no environment yet there is nothing to ask. Otherwise the link says what its tries came to: it is
                // told once it is true, and goes again if the link gets somewhere.
                guard let destination, destination.host != nil else { expired = true; return }
                while true {
                    let reach = await destination.client.linkReach()
                    saysNotPaired = reach == .notPaired
                    if case .cantOpen(let why) = reach { trouble = why } else { trouble = nil }
                    expired = reach == .cantReach || reach == .notPaired || trouble != nil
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
            await withTaskExecutorPreference(OwnQueue.link) {
                for await status in statuses {
                    // The network is back: dialled now, not at the next try.
                    if offline && !status { await destination?.client.networkChanged() }
                    offline = status
                }
            }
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
                if notPaired || trouble == .gone {
                    Button("Pair again") { pairing = PairingModel(client: destination.client, app: destination.app) }
                        .buttonStyle(StartPill(primary: true))
                }
                if phase != .waiting || stuck {
                    Button("Try again") {
                        attempt += 1
                        Task {
                            await destination.client.tryAgain()
                            if let retry { await retry() }
                        }
                    }
                    .buttonStyle(StartPill(primary: !notPaired))
                }
                Menu {
                    ForEach(alternatives) { host in
                        Button(host.shown) {
                            switching = true
                            Task {
                                defer { switching = false }
                                switchFailed = nil
                                do { destination.change(try await destination.client.selectHost(id: host.id)) }
                                catch let e as EntryNotOpened {
                                    switchFailed = e.trouble.title(app: destination.app, environment: host.shown) + "\n" + e.trouble.help(app: destination.app)
                                } catch { switchFailed = phoneText("Couldn’t switch environments.") }
                            }
                        }
                    }
                    Divider()
                    Button("Pair another environment") {
                        pairing = PairingModel(client: destination.client, app: destination.app)
                    }
                } label: { Text("Switch environment") }
                .menuStyle(.button).buttonStyle(StartPill())
                if let switchFailed { Text(switchFailed).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center) }
            }
            .disabled(switching)
            .task(id: destination.host?.id) {
                alternatives = await destination.client.hosts().filter { !$0.isActive }
            }
        }
    }
}

extension EntryTrouble {
    /// What is wrong, told apart from an environment that doesn't answer.
    func title(app: PhoneApp, environment: String) -> String {
        switch self {
        case .gone: return phoneText("{0} can’t use its pairing with {1}", app.displayName, environment)
        case .locked: return phoneText("{0} can’t read its keys yet", app.displayName)
        case .network: return phoneText("{0} has no network to connect with", app.displayName)
        }
    }
    /// What helps.
    func help(app: PhoneApp) -> String {
        switch self {
        case .gone: return phoneText("Open {0} on this phone for a moment, then try again. Or pair it again with its code.", (app == .moss ? PhoneApp.code : .moss).displayName)
        case .locked: return phoneText("Unlock this phone, then try again.")
        case .network: return phoneText("Close {0} and open it again.", app.displayName)
        }
    }
}

/// Hold back the first empty shell only. Once the link has carried data, the existing
/// reconnect bars keep the conversation, drafts and pending cards on screen.
struct DaybreakArrival: ViewModifier {
    let destination: PhoneDestination
    /// The page on the screen has the system's bar on top.
    let bars: Bool
    var preview: DaybreakPhase?
    var previewGone = false
    /// Pictures only: the link comes up after a moment, and the leaving may be held still.
    var opening: DaybreakOpening?
    @State private var opened = false
    @State private var entered: String?
    @State private var noProvider = false
    @State private var retry = 0
    /// The app went by itself from an environment that doesn't answer to one that does.
    @State private var moved: String?
    @Environment(\.scenePhase) private var scenePhase
    private struct Attempt: Equatable { let host: String?; let number: Int }

    func body(content: Content) -> some View {
        Group {
            if let preview { DaybreakConnecting(preview: preview, previewGone: previewGone) }
            else if opening != nil && !opened { DaybreakConnecting(preview: .reaching) }
            else if let host = destination.host, !destination.simulated && entered != host.id {
                DaybreakConnecting(retry: { retry += 1 })
            } else {
                content.modifier(OverThePage(bars: bars) {
                    if let moved { line(moved).accessibilityIdentifier("moved-environment") }
                    if noProvider, let host = destination.host { line(phoneText("Add a model provider in MOSS on {0}.", host.shown)) }
                })
            }
        }
        .modifier(StartCover(app: destination.app, connected: destination.host != nil && entered == destination.host?.id && (opening == nil || opened),
                             held: opening?.held))
        .environment(\.phoneDestination, destination)
        .task(id: Looks(host: destination.host?.id, front: scenePhase == .active)) { await look() }
        .task(id: moved) {
            guard moved != nil else { return }
            try? await Task.sleep(for: .seconds(12))
            if !Task.isCancelled { moved = nil }
        }
        .task {
            guard let opening else { return }
            try? await Task.sleep(for: .seconds(opening.held == nil ? 8 : 2))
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

    private func line(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center)
            .padding(.horizontal).padding(.vertical, 6).frame(maxWidth: .infinity).background(.bar)
    }

    private struct Looks: Equatable { let host: String?; let front: Bool }
    /// From when an environment is chosen, or the app comes to the front, until its link is up: when it doesn't answer and another one does, the app goes
    /// there. A link that drops in the middle of something moves nobody.
    private func look() async {
        guard scenePhase == .active, preview == nil, !destination.simulated, let host = destination.host else { return }
        var steady = 0
        while !Task.isCancelled {
            // (A link from before the app was put away may still count as up for a moment.)
            steady = await destination.client.connectionState() == .connected ? steady + 1 : 0
            if steady > 5 { return }
            if let next = await destination.client.goToOneThatAnswers(), !Task.isCancelled {
                moved = phoneText("{0} didn’t answer. You’re on {1} now.", host.shown, next.shown)
                destination.change(next)
                return
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    private func waitForLink(_ host: PairedComputer) async {
        let stream = await destination.client.events()
        // A link that came up and dropped again before this looked is waited for again: the page never stays on a link
        // that is up.
        if await destination.client.connectionState() != .connected {
            await withTaskExecutorPreference(OwnQueue.link) {
                for await event in stream {
                    guard !Task.isCancelled else { return }
                    if case .connection(.connected) = event, await destination.client.connectionState() == .connected { break }
                }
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
    /// `daybreak-connect`: the link comes up eight seconds in. `daybreak-connect-650`: held 650 ms into the leaving.
    var daybreakOpening: DaybreakOpening? {
        #if DEBUG
        guard let settingsTab, settingsTab.hasPrefix("daybreak-connect") else { return nil }
        return DaybreakOpening(held: Double(settingsTab.dropFirst("daybreak-connect-".count)).map { $0 / 1000 })
        #else
        return nil
        #endif
    }
    var daybreakGone: Bool {
        #if DEBUG
        settingsTab == "daybreak-unpaired"
        #else
        false
        #endif
    }
    var daybreakPreview: DaybreakPhase? {
        #if DEBUG
        switch settingsTab {
        case "daybreak-reaching": return .reaching
        case "daybreak-waiting": return .waiting
        case "daybreak-offline": return .offline
        case "daybreak-unavailable", "daybreak-unpaired": return .unavailable
        default: break
        }
        #endif
        return nil
    }
}
