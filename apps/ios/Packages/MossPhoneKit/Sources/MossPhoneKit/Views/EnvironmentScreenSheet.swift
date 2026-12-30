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
            .accessibilityLabel(name.map { phoneText("{0}'s screen", $0) } ?? phoneText("Screen"))
            .accessibilityIdentifier("environment-screen")
        }
    }
}

struct EnvironmentScreenSheet: View {
    @Environment(\.demoExamples) private var examples
    let model: EnvironmentScreenModel
    let appName: String
    let app: PhoneApp
    let simulatedCamera: Bool
    @State private var pairing: PairingModel?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if examples != nil { NavigationStack { DemoConnection() } }
        else if let pairing {
            PairingScreen(model: pairing, appName: appName, simulatedCamera: simulatedCamera, onCancel: { self.pairing = nil }, onPaired: { added in
                self.pairing = nil
                model.paired(added)
            })
        } else {
            NavigationStack {
                content
                    // The screen's own page has its cross.
                    .toolbar { if !opened { ScreenClose { dismiss() } } }
            }
            .task { await model.start() }
        }
    }

    private var opened: Bool { if case .displays = model.step { true } else { false } }

    @ViewBuilder private var content: some View {
        switch model.step {
        case .displays(let displays): ScreenDisplaysScreen(model: displays, computerName: model.name ?? "").id(ObjectIdentifier(displays))
        default: before.frame(maxWidth: .infinity, maxHeight: .infinity).navigationBarTitleDisplayMode(.inline)
        }
    }

    /// Until it is known where the screen comes from.
    @ViewBuilder private var before: some View {
        let name = model.name ?? ""
        switch model.step {
        case .opening:
            DaybreakConnecting(loading: phoneText("Opening the screen"), compact: true, retry: { await model.start() }).frame(maxWidth: .infinity, maxHeight: .infinity).navigationTitle(name)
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
            .navigationTitle("Screen")
        case .displays: EmptyView()
        case .unpaired:
            ContentUnavailableView {
                Label(phoneText("This phone isn't paired with {0} yet.", name), moss: .monitor, size: 48)
            } actions: {
                Button(phoneText("Pair with {0}", name)) { pairing = PairingModel(client: model.client, app: app) }
                    .buttonStyle(.bordered).controlSize(.large).padding(.top, 12)
                    .accessibilityIdentifier("environment-screen-pair")
            }
            .navigationTitle(name)
        case .refused(let words):
            ScreenNotHad(words: words) { await model.retry() }.navigationTitle(name)
        case .failed:
            ScreenNotHad(words: name.isEmpty ? phoneText("No environment can be reached right now.") : phoneText("{0} can't be reached right now.", name)) { await model.retry() }.navigationTitle(name)
        }
    }
}
