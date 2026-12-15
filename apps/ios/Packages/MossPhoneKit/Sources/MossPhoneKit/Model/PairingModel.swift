import Foundation
import Observation

/// The first-run pairing: scan the code on the computer, show the four words, confirm.
@MainActor @Observable
public final class PairingModel {
    public enum Step: Equatable, Sendable {
        case scanning
        case checking
        case confirming(PairingProposal)
        case paired(PairedComputer)
        case failed(PairingError)
    }
    public private(set) var step: Step = .scanning
    @ObservationIgnored private let client: EngineClient
    /// The app this is: a link made for the other one is told to open there.
    public let app: PhoneApp

    public init(client: EngineClient, app: PhoneApp, step: Step = .scanning) { self.client = client; self.app = app; self.step = step }

    /// A scanned text: the raw code an older computer shows, or the link its QR is now (`PairingLink`). Both reach the
    /// engine as the same code and go through the same steps from there.
    public func scanned(_ text: String) async {
        guard step == .scanning else { return }
        switch PairingLink.resolve(text, for: app) {
        case .unreadable: step = .failed(.unreadableCode)
        case .otherApp(let other): step = .failed(.openInOtherApp(other))
        case .code(let code):
            step = .checking
            do { step = .confirming(try await client.beginPairing(code: code)) }
            catch let e as PairingError { step = .failed(e) }
            catch { step = .failed(.unreachable) }
        }
    }

    /// A link the system opened (the phone's own Camera, a message): the same as a scan, once this screen is the one the
    /// scanner would be on. A failed earlier try gives way to it; words being checked or shown are not interrupted.
    public func opened(_ link: String) async {
        if case .failed = step { retry() }
        await scanned(link)
    }

    /// The person says the four words match what the computer shows.
    public func confirm() async {
        guard case .confirming(let p) = step else { return }
        do { step = .paired(try await client.confirmPairing(p)) }
        catch let e as PairingError { step = .failed(e) }
        catch { step = .failed(.unreachable) }
    }

    /// The words do not match, or the person backs out.
    public func cancel() async {
        if case .confirming(let p) = step { await client.cancelPairing(p) }
        step = .scanning
    }
    public func retry() { step = .scanning }
}

public extension PairingError {
    var message: String {
        switch self {
        case .unreadableCode: return "That isn't a MOSS pairing code. Scan the code your computer shows."
        case .expired: return "That code has expired. Show a new one on your computer."
        case .wordsDoNotMatch: return "The words didn't match, so nothing was paired."
        case .unreachable: return "Can't reach your computer. Is it on and nearby?"
        case .openInOtherApp(let other): return "That code is for \(other.displayName). Open \(other.displayName) on this phone to pair it."
        }
    }
}
