import SwiftUI

/// "Report this answer", in what a held answer offers. Where a report goes stands in phone-release.json; while that is empty, nothing of this is shown.
struct AnswerReport: Identifiable, Equatable {
    static let title = "Report this answer"
    let id = UUID()
    let answer: String

    static var offered: Bool { address(PhoneRelease.current.reportAddress) != nil }
    static func address(_ written: String) -> URL? { URL(string: written).flatMap { ["https", "mailto"].contains($0.scheme) ? $0 : nil } }
    /// How the address is said: the site's name, or the mail address.
    static func said(_ to: URL) -> String { to.scheme == "mailto" ? to.absoluteString.dropFirst("mailto:".count).split(separator: "?").first.map(String.init) ?? "" : to.host() ?? "" }

    /// What is sent: the answer, the person's own words, and which app and version it came from. No name, no address, nothing of the phone or the conversation.
    struct Body: Codable, Equatable { let app, version, answer, words: String }

    static func request(_ to: URL, _ body: Body) throws -> URLRequest {
        var request = URLRequest(url: to, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }
    static func mail(_ to: URL, _ body: Body) -> URL? {
        var parts = URLComponents(url: to, resolvingAgainstBaseURL: false)
        parts?.queryItems = [URLQueryItem(name: "subject", value: "\(body.app) \(body.version)"), URLQueryItem(name: "body", value: body.words + "\n\n" + String(body.answer.prefix(4000)))]
        return parts?.url
    }
}

struct ReportAnswerSheet: View {
    let report: AnswerReport
    let app: PhoneApp
    @State private var words = ""
    @State private var stands = Stands.writing
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    private enum Stands { case writing, sending, sent, failed }

    var body: some View {
        NavigationStack {
            CardList {
                if stands == .sent {
                    Section { Text("Your report was sent.").accessibilityIdentifier("report-sent") }
                } else {
                    Section { Text(verbatim: String(report.answer.prefix(600))).font(.callout).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 5) }
                    Section { TextField("What is wrong with it?", text: $words, axis: .vertical).lineLimit(3...8).accessibilityIdentifier("report-words") }
                    Section {
                        Button(action: send) { Text("Send report").frame(maxWidth: .infinity) }.disabled(stands == .sending).accessibilityIdentifier("report-send")
                    } footer: {
                        VStack(alignment: .leading, spacing: 8) {
                            if let to { Text(phoneText("This answer and your words go to {0}.", AnswerReport.said(to))) }
                            if stands == .failed { Text("Your report couldn’t be sent. Try again.").foregroundStyle(Color.primary).accessibilityIdentifier("report-failed") }
                        }
                        .foregroundStyle(Theme.subtle).cardNote()
                    }
                }
            }
            .navigationTitle(phoneText(AnswerReport.title)).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(stands == .sent ? phoneText("Done") : phoneText("Cancel")) { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var to: URL? { AnswerReport.address(PhoneRelease.current.reportAddress) }

    private func send() {
        guard let to else { return }
        let body = AnswerReport.Body(app: app.displayName, version: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "", answer: report.answer, words: words)
        if to.scheme == "mailto" {
            guard let mail = AnswerReport.mail(to, body) else { return }
            openURL(mail) { opened in stands = opened ? .sent : .failed; if opened { dismiss() } }
            return
        }
        stands = .sending
        Task {
            let answer = try? await URLSession.shared.data(for: AnswerReport.request(to, body)).1 as? HTTPURLResponse
            stands = (200..<300).contains(answer?.statusCode ?? 0) ? .sent : .failed
        }
    }
}

extension EnvironmentValues {
    /// Opens the report on an answer; none where no address is decided.
    @Entry var reportAnswer: ((String) -> Void)? = nil
}

extension View {
    func reportsAnswers(_ app: PhoneApp) -> some View { modifier(ReportsAnswers(app: app)) }
}

private struct ReportsAnswers: ViewModifier {
    let app: PhoneApp
    @State private var report: AnswerReport?

    func body(content: Content) -> some View {
        if !AnswerReport.offered { content } else {
            content.environment(\.reportAnswer) { report = AnswerReport(answer: $0) }
                .sheet(item: $report) { ReportAnswerSheet(report: $0, app: app) }
        }
    }
}
