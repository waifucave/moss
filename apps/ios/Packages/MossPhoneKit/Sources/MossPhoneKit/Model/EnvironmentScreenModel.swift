import Foundation
import Observation

/// The person asks for an environment's screen where the environments are listed, not in Settings: this phone switches to that
/// environment when it is paired with it, and its screen opens by itself; one it isn't paired with leads to pairing, never nowhere.
/// A screen always comes from the environment itself, not through another one.
@MainActor @Observable
final class EnvironmentScreenModel: Identifiable {
    enum Step {
        case opening
        /// Several environments and none was named.
        case choosing([String])
        case displays(ScreenDisplaysModel)
        case unpaired
        case failed
    }
    private(set) var name: String?
    private(set) var step: Step = .opening
    @ObservationIgnored let client: any EngineClient
    /// This phone is on another host now: the app shows that one.
    @ObservationIgnored private let switched: (PairedComputer) -> Void

    init(name: String?, client: any EngineClient, switched: @escaping (PairedComputer) -> Void) {
        self.name = name; self.client = client; self.switched = switched
    }

    /// Goes on from where it is: the app redraws while the phone switches hosts, and then asks again.
    func start() async {
        guard case .opening = step else { return }
        guard name == nil else { return await open() }
        let names = await Self.names(client)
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
        let hosts = await client.hosts().filter { $0.name == name }
        guard let host = hosts.first(where: \.isActive) ?? hosts.first else { step = .unpaired; return }
        if !host.isActive {
            guard let next = try? await client.selectHost(id: host.id) else { step = .failed; return }
            switched(next)
        }
        step = .displays(ScreenDisplaysModel(client: client))
    }

    /// Paired from here: that environment is the one in use, and its screen opens.
    func paired(_ next: PairedComputer) {
        name = next.name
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
}
