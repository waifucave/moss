import Foundation
import Observation

/// The first-run pairing: scan the code on the computer, show the four words, confirm.
@MainActor @Observable
public final class PairingModel: Identifiable {
    public enum Step: Equatable, Sendable {
        case scanning
        /// A link opened the app: asking the person first. Nothing is dialled until they go on.
        case askingLink
        case checking
        case confirming(PairingProposal)
        case paired(PairedComputer)
        case failed(PairingError)
    }
    public private(set) var step: Step = .scanning
    public private(set) var joining = false
    public var canDismiss: Bool { !joining && step != .checking }
    @ObservationIgnored private let client: EngineClient
    /// The app this is: a link made for the other one is told to open there.
    public let app: PhoneApp
    /// The code a link carried, held in memory while the person is asked. Never in `step`, so no description of the model, log or
    /// test message can print it.
    @ObservationIgnored private var heldCode: String?

    public init(client: EngineClient, app: PhoneApp, step: Step = .scanning) { self.client = client; self.app = app; self.step = step }

    public private(set) var restoring = false

    /// Called before showing the scanner. A missing invitation simply leaves the scanner available.
    public func restore() async -> PairedComputer? {
        guard !restoring else { return nil }
        switch step {
        case .scanning, .paired: break
        default: return await client.pairedComputer
        }
        restoring = true
        defer { restoring = false }
        await client.joinSharedEnvironments()
        return await client.pairedComputer
    }

    /// A code the person scanned inside the app (or pasted): the raw code an older computer shows, or the link its QR is now
    /// (`PairingAddress`). Both reach the engine as the same code and go through the same steps from there.
    public func scanned(_ text: String) async {
        guard step == .scanning, !restoring else { return }
        switch PairingAddress.resolve(text, for: app) {
        case .unreadable: step = .failed(.unreadableCode)
        case .otherApp(let other): step = .failed(.openInOtherApp(other))
        case .code(let code): await dial(code)
        }
    }

    /// A link the system opened (the phone's own Camera, a message). It starts nothing: it is read by the same reader as a
    /// scan, and a good one for this app is held while the screen asks "Pair this phone with a computer?". Only `goOn()` dials.
    /// A failed earlier try gives way to it; words being checked or shown are not interrupted.
    public func opened(_ link: String) async {
        switch step {
        case .checking, .confirming, .paired: return
        case .failed: retry()
        case .scanning, .askingLink: break
        }
        switch PairingAddress.resolveOpened(link, for: app) {
        case .unreadable: heldCode = nil; step = .failed(.unreadableCode)
        case .otherApp(let other): heldCode = nil; step = .failed(.openInOtherApp(other))
        case .code(let code): heldCode = code; step = .askingLink
        }
    }

    /// The person said yes to "Pair this phone with a computer?": the same steps as a scan from here.
    public func goOn() async {
        guard step == .askingLink, let code = heldCode else { return }
        heldCode = nil
        await dial(code)
    }

    /// The person said no: the held code is dropped and the scanner is back.
    public func declineLink() {
        guard step == .askingLink else { return }
        heldCode = nil
        step = .scanning
    }

    private func dial(_ code: String) async {
        step = .checking
        do { step = .confirming(try await client.beginPairing(code: code)) }
        catch let e as AlreadyPaired { step = .paired(e.host) }
        catch let e as PairingError { step = .failed(e) }
        catch { step = .failed(.unreachable) }
    }

    /// The phone joins once. The computer alone presents the decision.
    public func confirm() async {
        guard !joining, case .confirming(let p) = step else { return }
        joining = true
        defer { joining = false }
        do { step = .paired(try await client.confirmPairing(p)) }
        catch let e as PairingError { step = .failed(e) }
        catch { step = .failed(.unreachable) }
    }

    /// An offer can be rejected locally only until it has been submitted.
    public func cancel() async {
        guard canDismiss else { return }
        if case .confirming(let p) = step { await client.cancelPairing(p) }
        step = .scanning
    }
    public func retry() { heldCode = nil; step = .scanning }
}

public extension PairingError {
    var message: String {
        switch self {
        case .unreadableCode: return phoneText("That isn't a MOSS pairing code. Scan the code your environment shows.")
        case .expired: return phoneText("That code has expired. Show a new one on your environment.")
        case .computerDeclined: return phoneText("The environment declined or ended pairing. Show a new code to try again.")
        case .wordsDoNotMatch: return phoneText("The words didn't match, so nothing was paired.")
        case .unreachable: return phoneText("Can't reach your environment. Check that it’s awake, online and running MOSS.")
        case .openInOtherApp(let other):
            return other == .code ? phoneText("That code is for MOSS Code. Open MOSS Code on this phone to pair it.") : phoneText("That code is for MOSS. Open MOSS on this phone to pair it.")
        }
    }
}
