import Foundation
import Observation

/// One composer per project. Leaving the page doesn't end a send or give its retry a new identity.
@MainActor @Observable
final class ProjectMessage {
    var words = "" {
        didSet {
            guard words != oldValue else { return }
            messageID = UUID().uuidString
            unconfirmed = false
            refusal = nil
            report = nil
        }
    }
    private var messageID = UUID().uuidString
    private(set) var sending = false
    private(set) var unconfirmed = false
    private(set) var refusal: String?
    private(set) var report: ProjectDelivery?
    var canSend: Bool { !sending && !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func send(_ tell: (String, String) async throws -> ProjectDelivery) async {
        guard canSend else { return }
        sending = true
        refusal = nil
        defer { sending = false }
        let sent = messageID
        do {
            let delivery = try await tell(words, sent)
            guard sent == messageID else { return }
            // A member can time out even when the project itself answered.
            if delivery.missed.isEmpty { words = "" }
            unconfirmed = delivery.missed.contains { $0.why == "unsure" }
            report = delivery
        } catch let reason as EnvironmentRefused {
            if sent == messageID { refusal = reason.words; unconfirmed = false }
        } catch {
            if sent == messageID { unconfirmed = true }
        }
    }
}
