import SwiftUI
import VisionKit
import AVFoundation

/// Scan the code, then show the comparison words while the environment approves. The same screen in both apps.
public struct PairingScreen: View {
    @Bindable var model: PairingModel
    let appName: String
    let simulatedCamera: Bool
    let onCancel: (() -> Void)?
    let onPaired: (PairedComputer) -> Void
    @State private var welcome: Bool
    @State private var scanning = false
    @Environment(\.demoDoor) private var demoDoor

    public init(model: PairingModel, appName: String, simulatedCamera: Bool, welcome: Bool = false, onCancel: (() -> Void)? = nil, onPaired: @escaping (PairedComputer) -> Void) {
        _welcome = State(initialValue: welcome)
        self.model = model; self.appName = appName; self.simulatedCamera = simulatedCamera; self.onCancel = onCancel; self.onPaired = onPaired
    }

    public var body: some View {
        NavigationStack {
            Group {
                switch model.step {
                case .scanning:
                    if welcome {
                        DaybreakWelcome(app: model.app) { welcome = false }
                    } else if scanning {
                        scanStep.safeAreaInset(edge: .bottom) {
                            Button("Enter a code instead") { scanning = false }.padding()
                        }
                    } else {
                        DaybreakPairing(model: model, simulated: simulatedCamera) { scanning = true }
                    }
                case .checking:
                    DaybreakPage(app: model.app, phase: .reaching, title: phoneText("Checking the code"), detail: phoneText("Waiting for your environment.")) { EmptyView() }
                case .askingLink: linkStep
                case .confirming(let p): wordsStep(p)
                case .paired(let c): pairedStep(c)
                case .failed(let e): failedStep(e)
                }
            }
            .navigationTitle(welcome && model.step == .scanning ? appName : phoneText("Pair with an environment"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let onCancel, model.canDismiss {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            Task {
                                await model.cancel()
                                onCancel()
                            }
                        }
                    }
                }
            }
        }
        .tint(Theme.accent)
        .interactiveDismissDisabled(!model.canDismiss)
        .onChange(of: model.step) { _, step in
            if step != .scanning { scanning = false; welcome = false; demoDoor?.isOpen = false }
            if case .paired(let computer) = step { onPaired(computer) }
        }
    }

    private var scanStep: some View {
        VStack(spacing: 20) {
            Text(phoneText("Open {0} in your environment, choose Show a code, then scan it here.", appName))
                .font(.body).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.horizontal, 24)
            ZStack {
                RoundedRectangle(cornerRadius: 28, style: .continuous).fill(.background.secondary)
                if simulatedCamera {
                    VStack(spacing: 10) {
                        MossGlyph(.scan, size: 64, relativeTo: .title).dynamicTypeSize(...DynamicTypeSize.accessibility1).foregroundStyle(.secondary)
                        Text("No camera here.").font(.footnote).foregroundStyle(.secondary)
                        #if DEBUG
                        Button("Use a sample code") { Task { await model.scanned("moss-pair:sample") } }
                            .buttonStyle(.bordered).tint(Theme.accent)
                        #endif
                    }
                } else {
                    CameraScanner { code in Task { await model.scanned(code) } }
                        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
                }
            }
            .aspectRatio(1, contentMode: .fit)
            .padding(.horizontal, 32)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Camera for the pairing code")
        }
        .padding(.top, 16).padding(.bottom, 16)
        .scrollable()
    }

    /// The app was opened by a link (the phone's own Camera): nothing is dialled until the person goes on.
    private var linkStep: some View {
        VStack(spacing: 16) {
            Spacer(minLength: 40)
            MossGlyph(.scan, size: 56, relativeTo: .title).dynamicTypeSize(...DynamicTypeSize.accessibility1).foregroundStyle(.secondary)
            Text("Pair this phone with an environment?").font(.title2.weight(.semibold)).multilineTextAlignment(.center).padding(.horizontal, 32)
            Text("Continue only if you opened the code in your own environment.").foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.horizontal, 32)
        }
        .scrollable()
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
                Button { Task { await model.goOn() } } label: { Text("Go on").frame(maxWidth: .infinity).foregroundStyle(Color(uiColor: .systemBackground)) }
                    .buttonStyle(.borderedProminent).tint(Theme.accent).controlSize(.large)
                Button { model.declineLink() } label: {
                    Text("Cancel").font(.body).foregroundStyle(.primary)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.quietButtonFill, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(UndimmedButtonStyle())
            }
            .padding(.horizontal, 24).padding(.vertical, 12).background(.bar)
        }
    }

    private func wordsStep(_ p: PairingProposal) -> some View {
        VStack(spacing: 16) {
            DaybreakScene(app: model.app, phase: .waiting, compact: true)
            Text(phoneText("Waiting for {0}", p.computer))
                .font(.title3.weight(.semibold)).multilineTextAlignment(.center).padding(.horizontal, 24)
            VStack(spacing: 10) {
                ForEach(Array(p.words.enumerated()), id: \.offset) { i, w in
                    HStack {
                        Text("\(i + 1)").font(.footnote.monospacedDigit()).foregroundStyle(.secondary).frame(width: 22)
                        Text(w).font(.system(.title2, design: .rounded, weight: .medium))
                        Spacer()
                    }
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .background(.background.secondary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
            .padding(.horizontal, 32)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(phoneText("The four words: {0}", p.words.joined(separator: ", ")))
            Text("Compare these words and approve in your environment.").font(.footnote).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .scrollable()
        .task(id: p.pairingId) {
            await model.confirm()
        }
    }

    private func pairedStep(_ c: PairedComputer) -> some View {
        VStack(spacing: 16) {
            Spacer(minLength: 40)
            MossGlyph(.checkCircle, size: 64, relativeTo: .title).dynamicTypeSize(...DynamicTypeSize.accessibility1)
            Text(phoneText("Paired with {0}", c.name)).font(.title2.weight(.semibold))
            Text(phoneText("This phone can now see {0} and answer cards from it.", appName)).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.horizontal, 32)
        }
        .scrollable()
        .safeAreaInset(edge: .bottom) {
            Button { onPaired(c) } label: { Text("Done").frame(maxWidth: .infinity).foregroundStyle(Color(uiColor: .systemBackground)) }
                .buttonStyle(.borderedProminent).tint(Theme.accent).controlSize(.large).padding(.horizontal, 24).padding(.vertical, 12).background(.bar)
        }
    }

    private func failedStep(_ e: PairingError) -> some View {
        VStack(spacing: 16) {
            Spacer(minLength: 40)
            MossGlyph(.alert, size: 56, relativeTo: .title).dynamicTypeSize(...DynamicTypeSize.accessibility1).foregroundStyle(.secondary)
            Text(e.message).multilineTextAlignment(.center).padding(.horizontal, 32)
        }
        .scrollable()
        .safeAreaInset(edge: .bottom) {
            Button { model.retry() } label: { Text("Try again").frame(maxWidth: .infinity).foregroundStyle(Color(uiColor: .systemBackground)) }
                .buttonStyle(.borderedProminent).tint(Theme.accent).controlSize(.large).padding(.horizontal, 24).padding(.vertical, 12).background(.bar)
        }
    }
}

/// The live camera, read for a QR code. Camera access is explained here first and asked for only when the person
/// presses Continue; no biometric or passcode prompt is ever involved.
struct CameraScanner: View {
    let onScan: (String) -> Void
    @State private var authorization = AVCaptureDevice.authorizationStatus(for: .video)

    var body: some View {
        if !DataScannerViewController.isSupported {
            note(phoneText("Scanning isn't supported on this device."), icon: .dismiss)
        } else {
            switch authorization {
            case .authorized: Scanner(onScan: onScan)
            case .notDetermined:
                VStack(spacing: 12) {
                    MossGlyph(.camera, size: 40, relativeTo: .title).dynamicTypeSize(...DynamicTypeSize.accessibility1).foregroundStyle(.secondary)
                    Text("The camera is only used to read the code. Nothing is recorded.").font(.footnote).multilineTextAlignment(.center).foregroundStyle(.secondary)
                    Button("Continue") { AVCaptureDevice.requestAccess(for: .video) { ok in Task { @MainActor in authorization = ok ? .authorized : .denied } } }
                        .buttonStyle(.bordered).tint(Theme.accent)
                }.padding()
            default:
                VStack(spacing: 12) {
                    note(phoneText("Allow the camera in Settings to scan the code."), icon: .camera)
                    Button("Open Settings") { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }
                        .buttonStyle(.bordered).tint(Theme.accent)
                }
            }
        }
    }
    private func note(_ text: String, icon: MossIcon) -> some View {
        VStack(spacing: 10) {
            MossGlyph(icon, size: 40, relativeTo: .title).dynamicTypeSize(...DynamicTypeSize.accessibility1).foregroundStyle(.secondary)
            Text(text).font(.footnote).multilineTextAlignment(.center).foregroundStyle(.secondary)
        }.padding()
    }

    private struct Scanner: UIViewControllerRepresentable {
        let onScan: (String) -> Void
        func makeUIViewController(context: Context) -> DataScannerViewController {
            let c = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                              recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false,
                                              isPinchToZoomEnabled: false, isGuidanceEnabled: false, isHighlightingEnabled: true)
            c.delegate = context.coordinator
            if DataScannerViewController.isAvailable { try? c.startScanning() }
            return c
        }
        func updateUIViewController(_ c: DataScannerViewController, context: Context) {}
        static func dismantleUIViewController(_ c: DataScannerViewController, coordinator: Coordinator) { c.stopScanning() }
        func makeCoordinator() -> Coordinator { Coordinator(onScan) }
        final class Coordinator: NSObject, DataScannerViewControllerDelegate {
            let onScan: (String) -> Void
            var delivered = false
            init(_ f: @escaping (String) -> Void) { onScan = f }
            func dataScanner(_ s: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
                guard !delivered else { return }
                for case .barcode(let b) in items { if let v = b.payloadStringValue { delivered = true; onScan(v); return } }
            }
        }
    }
}

extension View {
    /// Scrolls when the content is taller than the screen (the largest text sizes), stays put otherwise.
    func scrollable() -> some View { ScrollView { self }.scrollBounceBehavior(.basedOnSize) }
}
