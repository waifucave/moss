import Foundation
import Observation

/// The first-run pairing: scan the code on the computer or open its link, show the four words, and wait for the confirm there. The
/// phone asks nothing.
@MainActor @Observable
public final class PairingModel: Identifiable {
    public enum Step: Equatable, Sendable {
        case scanning
        case checking
        case confirming(PairingProposal)
        case paired(PairedComputer)
        case failed(PairingError)
    }
    public private(set) var step: Step = .scanning
    public private(set) var joining = false
    /// The person stopped it while the environment is asked; its answer to that is on the way.
    public private(set) var cancelling = false
    /// What the person has typed of a code and not sent, in memory only: a link opened meanwhile doesn't throw it away.
    public var typedCode = ""
    public var canDismiss: Bool { !joining && step != .checking }
    @ObservationIgnored private let client: EngineClient
    /// The app this is: a link made for the other one is told to open there.
    public let app: PhoneApp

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
        typedCode = ""
        switch PairingAddress.resolve(text, for: app) {
        case .unreadable: step = .failed(.unreadableCode)
        case .otherApp(let other): step = .failed(.openInOtherApp(other))
        case .code(let code): await dial(code)
        }
    }

    /// A link the system opened (the phone's own Camera, a message): read by the same reader as a scan, and a good one for this app goes
    /// on like a scan, with nothing asked here. The one confirm is the environment's. A failed earlier try gives way to it; words being
    /// checked or shown are not interrupted. False: this phone has an environment already, and the link was left alone.
    @discardableResult
    public func opened(_ link: String) async -> Bool {
        if await client.pairedComputer != nil { return false }
        switch step {
        case .checking, .confirming, .paired: return true
        case .failed: retry()
        case .scanning: break
        }
        switch PairingAddress.resolveOpened(link, for: app) {
        case .unreadable: step = .failed(.unreadableCode)
        case .otherApp(let other): step = .failed(.openInOtherApp(other))
        case .code(let code): await dial(code)
        }
        return true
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
        guard !joining, !cancelling, case .confirming(let p) = step else { return }
        joining = true
        defer { joining = false; cancelling = false }
        do {
            step = .paired(try await client.confirmPairing(p))
            typedCode = ""
        } catch { step = cancelling ? .scanning : .failed(error as? PairingError ?? .unreachable) }
    }

    /// Stops it. While the environment is asked it is told, and `confirm` ends: with the scanner, or paired after all when the person's
    /// yes there came first.
    public func cancel() async {
        guard step != .checking, !cancelling else { return }
        guard case .confirming(let p) = step else { step = .scanning; return }
        cancelling = true
        let asked = joining
        await client.cancelPairing(p)
        if !asked { cancelling = false; step = .scanning }
    }
    public func retry() { step = .scanning }
}

public extension PairingError {
    var message: String {
        switch self {
        case .unreadableCode: return phoneText("A phone needs the full pairing text. Scan the QR code or choose Copy pairing text beside it and paste it here.")
        case .expired: return phoneText("That code has expired. Show a new one on your environment.")
        case .computerDeclined: return phoneText("The environment declined pairing. This phone wasn’t added.")
        case .cancelledThere: return phoneText("Pairing was cancelled on the environment. Show a new code to try again.")
        case .connectionLost: return phoneText("Connection lost during pairing. Check your environment and show a new code to try again.")
        case .wordsDoNotMatch: return phoneText("The words didn't match, so nothing was paired.")
        case .unreachable: return phoneText("Can't reach your environment. Check that it’s awake, online and running MOSS.")
        case .openInOtherApp(let other):
            return other == .code ? phoneText("That code is for MOSS Code. Open MOSS Code on this phone to pair it.") : phoneText("That code is for MOSS. Open MOSS on this phone to pair it.")
        }
    }
}
