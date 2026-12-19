import SwiftUI

/// The hosts paired with this phone, for the side panel: read when it opens, and the switch Settings > Hosts makes (hosts are
/// never merged; each keeps its own drafts and pins).
@MainActor @Observable
final class HostsRailModel {
    private let client: any EngineClient
    private(set) var hosts: [PairedHost] = []
    private(set) var switching = false
    init(client: any EngineClient) { self.client = client }

    func load() async { hosts = await client.hosts() }

    /// Switches to the host; the computer now active, or nil when it did not switch (or it already was the one).
    func switchTo(_ host: PairedHost) async -> PairedComputer? {
        guard !host.isActive, !switching else { return nil }
        switching = true
        defer { switching = false }
        let next = try? await client.selectHost(id: host.id)
        await load()
        return next
    }
}

/// A host's mark: its initial in a circle, filled with ink when it is the one in use; a small mark when it can't be reached.
struct HostMark: View {
    let host: PairedHost
    var size: CGFloat = 40
    var body: some View {
        Text(String(host.name.prefix(1)).uppercased())
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(host.isActive ? Color(uiColor: .systemBackground) : Color.primary)
            .frame(width: size, height: size)
            .background(host.isActive ? Color.primary : Color.primary.opacity(0.08), in: Circle())
            .overlay(alignment: .bottomTrailing) {
                if host.reachable == false {
                    Image(systemName: "bolt.horizontal.circle.fill")
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(Color(uiColor: .systemBackground), Theme.subtle)
                        .font(.system(size: size * 0.36))
                        .offset(x: 3, y: 3)
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

/// The person's own mark (Settings), as the first screen's corner had it.
struct ProfileMark: View {
    var size: CGFloat = 40
    var body: some View {
        Text("Y").font(.system(size: size * 0.45, weight: .semibold)).foregroundStyle(Color(uiColor: .systemBackground))
            .frame(width: size, height: size).background(Color.primary, in: Circle())
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

private extension View {
    func railButton(_ label: String, id: String, selected: Bool = false) -> some View {
        self.frame(width: 44, height: 44).contentShape(Rectangle())
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
            .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// MOSS's thin side panel, on the ground behind the page: one mark per host from the top (a tap switches and closes it), the
/// profile (Settings) at the bottom.
struct HostRail: View {
    let hosts: [PairedHost]
    let onSwitch: (PairedHost) -> Void
    let onSettings: () -> Void
    static let width: CGFloat = 72
    private func mark(_ host: PairedHost) -> some View {
        Button { onSwitch(host) } label: { HostMark(host: host, size: 44) }
            .buttonStyle(.plain)
            .railButton(host.isActive ? "\(host.name), in use" : "Switch to \(host.name)", id: "rail-host-\(host.id)", selected: host.isActive)
            .accessibilityValue(host.reachable == false ? "Can't be reached" : "")
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 12) {
                    ForEach(hosts.filter { !$0.isActive }) { host in mark(host) }
                }.padding(.vertical)
            }
            .containerBackground(Theme.panel, for: .navigation)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    if let current = hosts.first(where: { $0.isActive }) { mark(current) }
                }
                ToolbarItem(placement: .bottomBar) {
                    Button(action: onSettings) { ProfileMark(size: 44) }
                        .buttonStyle(.plain)
                        .railButton("Settings", id: "rail-settings")
                }
            }
        }
    }
}

/// The same hosts and profile at the bottom edge of MOSS Code's sessions panel: the profile first, then the hosts.
struct HostStrip: View {
    let hosts: [PairedHost]
    let onSwitch: (PairedHost) -> Void
    let onSettings: () -> Void
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                Button(action: onSettings) { ProfileMark(size: 36) }
                    .buttonStyle(.plain)
                    .railButton("Settings", id: "rail-settings")
                ForEach(hosts) { host in
                    Button { onSwitch(host) } label: { HostMark(host: host, size: 36) }
                        .buttonStyle(.plain)
                        .railButton(host.isActive ? "\(host.name), in use" : "Switch to \(host.name)", id: "rail-host-\(host.id)", selected: host.isActive)
                        .accessibilityValue(host.reachable == false ? "Can't be reached" : "")
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 4)
        }
        .scrollIndicators(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("host-strip")
    }
}

/// A first screen's navigation bar, with the system's own items: the panel button at the leading edge, and at the trailing edge
/// the bell (only while something waits, its count as the system's badge) and plus. Search is the system's own at the bottom.
struct FirstScreenBar: ViewModifier {
    let waiting: Int
    let plusLabel: String
    var drawerLabel: String? = nil
    var onDrawer: (() -> Void)? = nil
    let onBell: () -> Void
    let onPlus: () -> Void
    func body(content: Content) -> some View {
        content
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let onDrawer {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: onDrawer) { Image(systemName: "chevron.backward.2") }
                            .accessibilityLabel("Open the side panel")
                            .accessibilityIdentifier("drawer-open")
                    }
                }
                if waiting > 0 {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: onBell) { Image(systemName: "bell") }
                            .badge(waiting)
                            .accessibilityLabel(waiting == 1 ? "1 thing needs you" : "\(waiting) things need you")
                            .accessibilityIdentifier("bell")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: onPlus) { Image(systemName: "plus") }
                        .accessibilityLabel(plusLabel)
                        .accessibilityIdentifier("new")
                }
            }
    }
}

extension View {
    func firstScreenBar(waiting: Int, plusLabel: String, drawerLabel: String? = nil, onDrawer: (() -> Void)? = nil, onBell: @escaping () -> Void, onPlus: @escaping () -> Void) -> some View {
        modifier(FirstScreenBar(waiting: waiting, plusLabel: plusLabel, drawerLabel: drawerLabel, onDrawer: onDrawer, onBell: onBell, onPlus: onPlus))
    }
}
