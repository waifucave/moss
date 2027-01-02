import SwiftUI
import AVFoundation

/// A QR reader is never constructed by the welcome page or manual entry.
struct DaybreakPairing: View {
    @Bindable var model: PairingModel
    let simulated: Bool
    let scan: () -> Void
    @State private var instructions = false
    @State private var manual: Bool
    @State private var requesting = false

    init(model: PairingModel, simulated: Bool, scan: @escaping () -> Void) {
        self.model = model; self.simulated = simulated; self.scan = scan
        // A code half typed when a link was opened is still there when nothing came of the link.
        _manual = State(initialValue: !model.typedCode.isEmpty)
    }

    var body: some View {
        DaybreakPage(app: model.app, phase: .welcome,
                     title: manual ? phoneText("Enter the pairing code") : phoneText("Pair this phone"),
                     detail: manual ? phoneText("Choose Copy pairing text beside the QR code in your environment. Paste the full text here.") : phoneText("Open {0} in your environment and choose Show a code.", model.app.displayName)) {
            if manual {
                SecureField("Pairing code", text: $model.typedCode)
                    .textContentType(.oneTimeCode)
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
                    .textFieldStyle(.roundedBorder).submitLabel(.go).onSubmit(join)
                    .accessibilityIdentifier("pair-entry")
                DaybreakAction(title: phoneText("Join"), action: join)
                    .disabled(model.typedCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("Scan instead") { model.typedCode = ""; manual = false }
            } else {
                DaybreakAction(title: phoneText("Scan a code")) {
                    guard !requesting else { return }
                    requesting = true
                    Task {
                        if !simulated && AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
                            _ = await AVCaptureDevice.requestAccess(for: .video)
                        }
                        requesting = false
                        if model.step == .scanning { scan() }
                    }
                }
                .disabled(requesting)
                Button("Enter a code") { manual = true }.buttonStyle(.bordered).controlSize(.large)
                Button("I need the desktop app") { instructions = true }
            }
        }
        .sheet(isPresented: $instructions) {
            NavigationStack {
                DaybreakPage(app: model.app, phase: .welcome, title: phoneText("Install MOSS first"),
                             detail: phoneText("Install either desktop app on your own environment. Then open Devices in Settings.")) {
                    Link("Desktop releases", destination: URL(string: "https://github.com/waifucave/moss/releases")!)
                        .buttonStyle(.bordered)
                    DaybreakAction(title: phoneText("I have the code")) { instructions = false }
                }
            }
        }
    }

    private func join() {
        let entered = model.typedCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !entered.isEmpty else { return }
        Task { await model.scanned(entered) }
    }
}

struct DaybreakWelcome: View {
    @Environment(\.demoDoor) private var door
    let app: PhoneApp
    let start: () -> Void

    var body: some View {
        DaybreakPage(app: app, phase: .welcome, title: phoneText("Welcome to {0}", app.displayName),
                     detail: door != nil ? (app == .moss ? phoneText("Talk to your bots on Mac, Windows or Linux. Try the demo without pairing.") :
                        phoneText("Follow coding sessions on Mac, Windows or Linux. Try the demo without pairing.")) :
                        app == .moss ? phoneText("Pair with your environment to talk to your bots from this phone.") :
                        phoneText("Pair with your environment to follow your coding sessions from this phone."),
                     foot: AnyView(DemoLink())) {
            DaybreakAction(title: phoneText("Get started"), action: start)
        }
    }
}
