import SwiftUI

extension EnvironmentValues {
    /// Opens an environment's screen over the app (the app's root holds the sheet, so it stays while the phone switches hosts);
    /// nil asks which one, when there are several.
    @Entry var openEnvironmentScreen: ((String?) -> Void)?
}

/// The row that opens an environment's screen: first under the environment in MOSS Code, first in MOSS's Files.
struct EnvironmentScreenRow: View {
    var name: String?
    @Environment(\.openEnvironmentScreen) private var open
    var body: some View {
        if let open {
            Button { open(name) } label: {
                HStack(spacing: 12) {
                    MossGlyph(.monitor, size: 22)
                    Text("Screen").font(.headline)
                    Spacer()
                }
                .frame(minHeight: 48).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(name.map { "\($0)'s screen" } ?? "Screen")
            .accessibilityIdentifier("environment-screen")
        }
    }
}

struct EnvironmentScreenSheet: View {
    let model: EnvironmentScreenModel
    let appName: String
    let app: PhoneApp
    let simulatedCamera: Bool
    @State private var pairing: PairingModel?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let pairing {
            PairingScreen(model: pairing, appName: appName, simulatedCamera: simulatedCamera, onCancel: { self.pairing = nil }, onPaired: { added in
                self.pairing = nil
                model.paired(added)
            })
        } else {
            NavigationStack {
                content
                    .toolbar { if !opened { ToolbarItem(placement: .topBarTrailing) { Button { dismiss() } label: { MossGlyph(.close, size: 22) }.accessibilityLabel("Done").accessibilityIdentifier("environment-screen-done") } } }
            }
            .task { await model.start() }
        }
    }

    /// The screen's own page has its Done.
    private var opened: Bool { if case .displays = model.step { true } else { false } }

    @ViewBuilder private var content: some View {
        let name = model.name ?? ""
        switch model.step {
        case .opening:
            DaybreakConnecting(loading: "Opening the screen", retry: { await model.start() })
                .frame(maxWidth: .infinity, maxHeight: .infinity).navigationTitle(name).navigationBarTitleDisplayMode(.inline)
        case .choosing(let names):
            PhoneList {
                ForEach(names, id: \.self) { name in
                    Button { Task { await model.pick(name) } } label: {
                        HStack(spacing: 12) { MossGlyph(.monitor, size: 22); Text(name).fadesWhenLong(wrapLines: 1); Spacer() }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("environment-screen-" + name)
                }
            }
            .navigationTitle("Screen").navigationBarTitleDisplayMode(.inline)
        case .displays(let displays):
            ScreenDisplaysScreen(model: displays, computerName: name, whole: true).id(ObjectIdentifier(displays))
        case .unpaired:
            ContentUnavailableView {
                Label("This phone isn't paired with \(name) yet.", moss: .monitor, size: 48)
            } actions: {
                Button("Pair with \(name)") { pairing = PairingModel(client: model.client, app: app) }
                    .buttonStyle(.bordered).controlSize(.large).padding(.top, 12)
                    .accessibilityIdentifier("environment-screen-pair")
            }
        case .failed:
            ContentUnavailableView {
                Label(name.isEmpty ? "No environment can be reached right now." : "\(name) can't be reached right now.", moss: .monitor, size: 48)
            } actions: {
                Button("Try again") { Task { await model.retry() } }.buttonStyle(.bordered).controlSize(.large).padding(.top, 12)
            }
        }
    }
}
