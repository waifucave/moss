import Foundation
import Observation

/// The person asks for an environment's screen where the environments are listed, not in Settings. It comes through the environment this phone is
/// connected to, which stays as it is; only where that can't show it (an older MOSS) does the phone switch to that environment, when it is paired with it.
/// One that is neither known nor paired leads to pairing, never nowhere.
@MainActor @Observable
final class EnvironmentScreenModel: Identifiable {
    enum Step {
        case opening
        /// Several environments and none was named.
        case choosing([String])
        case displays(ScreenDisplaysModel)
        case unpaired
        /// It can't be shown from here: the sentence that says why.
        case refused(String)
        case failed
    }
    private(set) var name: String?
    private(set) var step: Step = .opening
    @ObservationIgnored let client: any EngineClient
    @ObservationIgnored private let app: PhoneApp
    /// This phone is on another host now: the app shows that one.
    @ObservationIgnored private let switched: (PairedComputer) -> Void

    init(name: String?, client: any EngineClient, app: PhoneApp = .moss, switched: @escaping (PairedComputer) -> Void) {
        self.name = name; self.client = client; self.app = app; self.switched = switched
    }

    /// Goes on from where it is: the app redraws while the phone switches hosts, and then asks again.
    func start() async {
        guard case .opening = step else { return }
        guard name == nil else { return await open() }
        let names = await Self.listed(client)
        if names.count > 1 { step = .choosing(names) } else if let only = names.first { await pick(only) } else { step = .failed }
    }

    func retry() async {
        step = .opening
        await start()
    }

    func pick(_ name: String) async {
        self.name = name
        await open()
    }

    private func open() async {
        step = .opening
        let all = await client.hosts()
        let listed = all.filter { $0.shown == name }, hosts = listed.isEmpty ? all.filter { $0.name == name } : listed
        let host = hosts.first(where: \.isActive) ?? hosts.first
        // (Of two that have one name the engine's own can't tell which is meant: this phone goes to the one it has.)
        let alone = all.filter { $0.name == host?.name }.count < 2
        if host?.isActive != true, alone, let name, ((try? await client.environmentStates()) ?? []).contains(where: { $0.name == name }) {
            do {
                _ = try await client.computerDisplays(on: name)
                step = .displays(ScreenDisplaysModel(client: client, on: name))
                return
            } catch let why as ScreenRefused where !why.words.isEmpty && host == nil { step = .refused(why.words); return } catch {
                if host == nil { step = .failed; return }
            }
        }
        guard let host else { step = .unpaired; return }
        if !host.isActive {
            let next: PairedComputer
            do { next = try await client.selectHost(id: host.id) } catch {
                // (That this phone can't use its own entry says nothing about the environment.)
                step = error is EntryNotOpened ? .refused(await HostSwitch.words(for: error, to: host.id, client, app: app)) : .failed
                return
            }
            switched(next)
        }
        step = .displays(ScreenDisplaysModel(client: client))
    }

    /// Paired from here: that environment is the one in use, and its screen opens.
    func paired(_ next: PairedComputer) {
        name = next.shown
        switched(next)
        step = .displays(ScreenDisplaysModel(client: client))
    }

    /// Every environment the person could mean: the hosts this phone is paired with, the one in use first, then the others that one knows.
    static func names(_ client: any EngineClient) async -> [String] {
        let hosts = await client.hosts().sorted { $0.isActive && !$1.isActive }.map(\.name)
        let others = ((try? await client.environmentStates()) ?? []).map(\.name)
        var seen = Set<String>()
        return (hosts + others).filter { seen.insert($0).inserted }
    }

    /// The same as a list to choose from, where two that this phone has under one name are told apart.
    private static func listed(_ client: any EngineClient) async -> [String] {
        let hosts = await client.hosts().sorted { $0.isActive && !$1.isActive }, known = Set(hosts.map(\.name))
        return hosts.map(\.shown) + (await names(client)).filter { !known.contains($0) }
    }
}
