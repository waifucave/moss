import SwiftUI
import Testing
import UIKit
@testable import MossPhoneKit

/// A page that nobody touches stands still: nothing of it is laid out or set anew. Counted, for each size of the letters, on a phone whose points are three
/// pixels and on the smallest one, whose are two: what a view measures is another by a part of a pixel from another place, and two views that go by each other's
/// size can push each other to and fro without an end.
@Suite(.serialized) @MainActor struct RestingPagesTests {
    private struct Phone { let name: String, size: CGSize, scale: CGFloat, bars: UIEdgeInsets }
    private static let phones = [Phone(name: "iPhone 17", size: CGSize(width: 402, height: 874), scale: 3, bars: UIEdgeInsets(top: 62, left: 0, bottom: 34, right: 0)),
                                 Phone(name: "the smallest", size: CGSize(width: 375, height: 667), scale: 2, bars: UIEdgeInsets(top: 20, left: 0, bottom: 0, right: 0))]

    /// Each of `pages` in a window of its own: what was done in it as it came, and the least that was done in any second after that (until each had one in which
    /// nothing was: how soon that is hangs on the Mac, and a page that never rests has none).
    private func work(_ pages: [(String, AnyView)], on phone: Phone) async throws -> [(String, Int, Int)] {
        var windows: [UIWindow] = []
        defer { for w in windows { w.isHidden = true; w.rootViewController = nil } }
        _ = CalmWatch.work()
        for (n, page) in pages.enumerated() {
            let host = UIHostingController(rootView: page.1), window = UIWindow(frame: CGRect(origin: .zero, size: phone.size))
            host.additionalSafeAreaInsets = phone.bars
            host.traitOverrides.displayScale = phone.scale
            window.tag = n + 1
            window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
            windows.append(window)
        }
        try await Task.sleep(for: .seconds(4))
        let came = CalmWatch.work()
        var least = [Int](repeating: .max, count: pages.count)
        for _ in 0..<15 where least.contains(where: { $0 > 0 }) {
            try await Task.sleep(for: .seconds(1))
            let did = CalmWatch.work()
            for n in pages.indices { least[n] = min(least[n], did[n + 1] ?? 0) }
        }
        return pages.enumerated().map { ($1.0, came[$0 + 1] ?? 0, least[$0]) }
    }

    /// Two views that go by each other's size, a part of a pixel apart: what the count says of a page that never rests.
    private struct ToAndFro: View {
        @State private var height: CGFloat = 50
        var body: some View {
            Color.clear.frame(height: height).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { now in Task { height = now > 50.1 ? 50 : 50.4 } }
        }
    }
    @Test func aPageThatIsPushedToAndFroIsSeen() async throws {
        let did = try await work([("still", AnyView(Text(verbatim: "Still"))), ("to and fro", AnyView(ToAndFro()))], on: Self.phones[0])
        #expect(did[0].2 == 0)
        #expect(did[1].2 > 10)
    }

    /// What moves without an end moves where it is seen, and stands still scrolled out of its page.
    @Test func whatNobodySeesStandsStill() async throws {
        func page(_ above: CGFloat) -> AnyView {
            AnyView(ScrollView { VStack { Color.clear.frame(height: above); ThinkingDots(); ThinkingRow(block: ThinkingBlock(blockId: "b", live: true), turnRunning: true) } })
        }
        for (above, moves) in [(CGFloat(20), true), (3000, false)] {
            let host = UIHostingController(rootView: page(above)), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
            window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
            defer { window.isHidden = true; window.rootViewController = nil }
            try await Task.sleep(for: .seconds(1))
            let drawn = try await CalmWatch.pictures { try await Task.sleep(for: .seconds(2)) }
            for mark in ["dots", "title"] { #expect(moves ? drawn[mark, default: 0] > 5 : drawn[mark, default: 0] == 0, "\(mark) \(above) points down: \(drawn)") }
        }
    }
    /// A page of earlier messages draws its own rows, in a coding session too, and no other's: not the row, and not what can be done with it.
    @Test func anEarlierPageDrawsItsOwnRowsAlone() async throws {
        UserDefaults.standard.set(true, forKey: "paged")
        defer { UserDefaults.standard.removeObject(forKey: "paged") }
        let (model, cards) = try await conversation(.botStepsLong, "c1", code: true)
        // As in the app: an answer can be gone on from.
        model.opensSessions = true
        await model.loadComposer(); await model.boxTask?.value
        let host = UIHostingController(rootView: ConversationScreen(model: model, cards: cards)), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = host; window.isHidden = false; window.layoutIfNeeded()
        defer { window.isHidden = true; window.rootViewController = nil }
        for there in [60, 120] {
            #expect(model.messages.count == there)
            // What the page still draws as it comes up isn't the earlier page's: a Mac with much to do is at it for longer.
            var still = [String: Int]()
            for _ in 0..<30 {
                still = try await CalmWatch.pictures { try await Task.sleep(for: .seconds(1)) }
                if still["row", default: 0] + still["actions", default: 0] == 0 { break }
            }
            #expect(still["row", default: 0] + still["actions", default: 0] == 0, "it never rested with \(there) there: \(still)")
            let drawn = try await CalmWatch.pictures {
                await model.loadEarlier()
                try await Task.sleep(for: .seconds(2))
            }
            #expect(model.messages.count == there + 60)
            // (The first row of what was there begins anew: it isn't the first any more.)
            for what in ["row", "actions"] { #expect((60...70).contains(drawn[what, default: 0]), "\(what) with \(there) there: \(drawn)") }
        }
    }
    /// What is handed down to the rows is the same each time the conversation is gone through: a picture in it is not drawn again as the app is left and comes back. (The
    /// control: a closure is another one each time, and whoever asks for it is drawn again.)
    @Test func theRowsAreHandedNothingNew() async throws {
        func host(_ view: some View) -> UIWindow {
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
            window.rootViewController = UIHostingController(rootView: view); window.isHidden = false; window.layoutIfNeeded()
            return window
        }
        let steps = Steps(), control = host(Hands(steps: steps))
        try await Task.sleep(for: .milliseconds(300))
        let again = try await CalmWatch.pictures { for _ in 0..<3 { steps.n += 1; try await Task.sleep(for: .milliseconds(200)) } }
        control.isHidden = true; control.rootViewController = nil
        #expect(again["hands"] == 3 && again["closure"] == 3 && again["reference"] == nil, "\(again)")

        let (model, cards) = try await conversation(.keptFiles, "alpha", code: false)
        var window: UIWindow?
        let first = try await CalmWatch.pictures { window = host(Leaves(steps: steps, page: ConversationScreen(model: model, cards: cards))); try await Task.sleep(for: .seconds(3)) }
        #expect(first["gif", default: 0] > 0, "it holds pictures: \(first)")
        let left = try await CalmWatch.pictures { for _ in 0..<2 { steps.n += 1; try await Task.sleep(for: .milliseconds(500)) } }
        #expect(left["conversation", default: 0] >= 2, "\(left)")
        #expect(left["gif"] == nil, "\(left)")
        window?.isHidden = true; window?.rootViewController = nil
    }
    /// The slow clock: every step of it once, from the one that is on, and one picture while it rests.
    @Test func theSlowClockStepsEvenly() {
        let start = Date(timeIntervalSinceReferenceDate: 1000.1)
        #expect(FewPictures(every: 0.25).entries(from: start, mode: .normal).prefix(4).map(\.timeIntervalSinceReferenceDate) == [1000, 1000.25, 1000.5, 1000.75])
        #expect(Array(FewPictures(every: 0.25, paused: true).entries(from: start, mode: .normal)) == [start])
    }

    private func conversation(_ scenario: FakeEngineClient.Scenario, _ id: String, code: Bool, draft: String = "") async throws -> (ConversationModel, CardsModel) {
        let client = FakeEngineClient(scenario: scenario)
        let source: ConversationModel.Source = code ? .session(try #require(SampleData.sessions.first { $0.id == id })) : .bot(try #require(SampleData.bots.first { $0.id == id }))
        let model = ConversationModel(source: source, client: client), cards = CardsModel(client: client, app: code ? .code : .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load(); await model.loadComposer(); await cards.load()
        if !draft.isEmpty { model.draft = draft }
        return (model, cards)
    }
    private static let pages: [(String, FakeEngineClient.Scenario, String, Bool, String)] = [
        ("a chat", .quiet, "alpha", false, ""), ("a chat, written in", .quiet, "ember", false, "A short note\nof two lines"), ("a bot's question", .everything, "luna", false, ""),
        ("a bot's card", .pictureCard, "alpha", false, ""), ("a tall card", .tallCardChat, "alpha", false, ""), ("a secret", .privateEntry, "alpha", false, ""),
        ("a session", .quiet, "c2", true, ""), ("a session, written in", .quiet, "c2", true, "A short note\nof two lines"), ("a plan", .codePlan, "c1", true, ""),
        ("a session's question", .everything, "c2", true, ""), ("how things stand", .closingCard, "c1", true, ""), ("a session's card", .everything, "c1", true, ""),
    ]
    /// (All twelve sizes were looked at once, on 2027-01-02: none of these pages did anything at any of them.)
    @Test(arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility5], [0, 1]) func aPageRests(letters: DynamicTypeSize, phone: Int) async throws {
        let phone = Self.phones[phone]
        var all: [(String, AnyView)] = []
        for (name, scenario, id, code, draft) in Self.pages {
            let (model, cards) = try await conversation(scenario, id, code: code, draft: draft)
            all.append((name, AnyView(ConversationScreen(model: model, cards: cards).environment(\.dynamicTypeSize, letters)
                .environment(\.pageBounds, CGRect(x: 0, y: phone.bars.top, width: phone.size.width, height: phone.size.height - phone.bars.top - phone.bars.bottom)))))
        }
        for (name, drawn, did) in try await work(all, on: phone) {
            #expect(drawn > 0, "\(name) was never laid out")
            #expect(did == 0, "\(name) on \(phone.name) at \(letters) never rests")
        }
    }
}

@MainActor @Observable private final class Steps { var n = 0 }
private extension EnvironmentValues {
    @Entry var handedClosure: ((Int) -> Void)? = nil
    @Entry var handedReference: Steps? = nil
}
/// A page of an app that is left and comes back.
private struct Leaves: View {
    let steps: Steps, page: ConversationScreen
    var body: some View { page.environment(\.scenePhase, steps.n.isMultiple(of: 2) ? .inactive : .active) }
}
/// Hands a closure and a reference down to two views that read nothing else.
private struct Hands: View {
    let steps: Steps
    private struct Closure: View, Equatable {
        @Environment(\.handedClosure) private var handed
        nonisolated static func == (a: Self, b: Self) -> Bool { true }
        var body: some View { let _ = CalmWatch.drew("closure"); Text(verbatim: handed == nil ? "-" : "1") }
    }
    private struct Reference: View, Equatable {
        @Environment(\.handedReference) private var handed
        nonisolated static func == (a: Self, b: Self) -> Bool { true }
        var body: some View { let _ = CalmWatch.drew("reference"); Text(verbatim: handed == nil ? "-" : "1") }
    }
    var body: some View {
        let _ = CalmWatch.drew("hands")
        let n = steps.n
        VStack { Closure().equatable(); Reference().equatable() }.environment(\.handedClosure) { steps.n = n + $0 }.environment(\.handedReference, steps)
    }
}
