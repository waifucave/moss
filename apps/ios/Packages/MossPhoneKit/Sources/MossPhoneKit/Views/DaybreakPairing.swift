import SwiftUI
import AVFoundation

/// A QR reader is never constructed by the welcome page or manual entry.
struct DaybreakPairing: View {
    let model: PairingModel
    let simulated: Bool
    let scan: () -> Void
    @State private var code = ""
    @State private var instructions = false
    @State private var manual = false
    @State private var requesting = false

    var body: some View {
        DaybreakPage(app: model.app, phase: .welcome,
                     title: manual ? "Enter the pairing code" : "Pair this phone",
                     detail: "On your environment, open MOSS or MOSS Code and choose Settings → Devices → Pair a phone.") {
            if manual {
                SecureField("Pairing code", text: $code)
                    .textContentType(.oneTimeCode)
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
                    .textFieldStyle(.roundedBorder).submitLabel(.go).onSubmit(join)
                    .accessibilityIdentifier("pair-entry")
                DaybreakAction(title: "Join", action: join)
                    .disabled(code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("Scan instead") { code = ""; manual = false }
            } else {
                DaybreakAction(title: "Scan a code") {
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
        .onDisappear { code = "" }
        .sheet(isPresented: $instructions) {
            NavigationStack {
                DaybreakPage(app: model.app, phase: .welcome, title: "Install MOSS first",
                             detail: "Install either desktop app on your own environment. Then open Devices in Settings.") {
                    Link("Desktop releases", destination: URL(string: "https://github.com/waifucave/moss/releases")!)
                        .buttonStyle(.bordered)
                    DaybreakAction(title: "I have the code") { instructions = false }
                }
            }
        }
    }

    private func join() {
        let entered = code.trimmingCharacters(in: .whitespacesAndNewlines)
        code = ""
        guard !entered.isEmpty else { return }
        Task { await model.scanned(entered) }
    }
}

struct DaybreakWelcome: View {
    let app: PhoneApp
    let start: () -> Void

    var body: some View {
        DaybreakPage(app: app, phase: .welcome, title: "Welcome to \(app.displayName)",
                     detail: app == .moss ? "Pair with your environment to talk to your bots from this phone." :
                        "Pair with your environment to follow your coding sessions from this phone.") {
            DaybreakAction(title: "Get started", action: start)
        }
    }
}
