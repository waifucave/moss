import Foundation
import SwiftUI
import Testing
import UIKit
@testable import MossPhoneKit

/// Connectors' pages on the iPhone (`PageRules`): what a page's web view may load, where its frames may go, and what it is told of its place.
struct ConnectorPagesTests {
    private let csp = "default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.example.com; connect-src https://api.example.com https://*.tiles.example.com"

    @Test func aPagesNetworkIsWhatItsServerDeclared() throws {
        #expect(PageRules.origins(csp) == ["https://cdn.example.com", "https://api.example.com", "https://*.tiles.example.com"])
        let rules = try #require(JSONSerialization.jsonObject(with: Data(PageRules.blockList(csp).utf8)) as? [[String: [String: Any]]])
        #expect(rules.first?["action"]?["type"] as? String == "block")
        let open = rules.dropFirst().compactMap { $0["trigger"]?["url-filter"] as? String }
        func loads(_ url: String) -> Bool { open.contains { url.range(of: $0, options: .regularExpression) != nil } }
        #expect(["https://api.example.com/v1", "https://a.tiles.example.com/1.png", "moss-page://x/view"].allSatisfy(loads))
        #expect(!["https://other.example/", "http://api.example.com/", "https://api.example.com.other.example/"].contains(where: loads))
    }

    @Test func aSingleEmbeddedFileHasOnlyASuggestedName() throws {
        func file(_ resource: [String: Any]) -> PageFile? {
            PageFile(["contents": [["type": "resource", "resource": resource]]])
        }
        let text = try #require(file(["uri": "ui://walks/Week%201.txt?day=1", "text": "八"]))
        #expect(text.name == "Week 1.txt" && text.bytes.count == 3)
        #expect(file(["uri": "ui://walks/week.bin", "blob": "AAEC"])?.bytes == Data([0, 1, 2]))
        #expect(file(["uri": "ui://walks/week.txt"]) == nil)
        #expect(file(["uri": "ui://walks/week.txt", "text": "", "blob": "AAEC"]) == nil)
    }

    @Test func aQuestionShowsAllTheTextForOneDecision() {
        var p: [String: Any] = ["systemPrompt": "Hint", "maxTokens": 50, "messages": [
            ["role": "user", "content": [["type": "text", "text": "One"], ["type": "text", "text": "Two"]]]]]
        #expect(PageRules.question(p) == "Hint\n\nOne\n\nTwo")
        p["systemPrompt"] = String(repeating: "a", count: 2000)
        #expect(PageRules.question(p) == nil)
        p["systemPrompt"] = nil
        p["tools"] = [String]()
        #expect(PageRules.question(p) == nil)
    }

    @Test func aPageStaysAtItsPlace() {
        func go(_ to: String, main: Bool, from: String?) -> Bool { PageRules.mayGo(to: URL(string: to), id: "p1", main: main, from: from.flatMap(URL.init(string:))) }
        #expect(go("moss-page://p1/", main: true, from: nil) && go("moss-page://p1/view", main: false, from: nil))
        #expect(!go("https://example.com/", main: true, from: "moss-page://p1/") && !go("https://example.com/", main: false, from: "moss-page://p1/view") && !go("moss-page://p2/view", main: false, from: nil))
        #expect(go("https://maps.example.com/", main: false, from: "about:blank"))
    }

    @Test func aPageIsToldItsPlaceInTheAnswerToItsStart() throws {
        let answer = #"{"jsonrpc":"2.0","id":1,"result":{"hostContext":{"platform":"desktop","toolInfo":{}}}}"#
        let context = try #require((PageRules.json(PageRules.placed(answer, startedBy: "n1", ["platform": "mobile", "theme": "dark"]))?["result"] as? [String: Any])?["hostContext"] as? [String: Any])
        #expect(context["platform"] as? String == "mobile" && context["theme"] as? String == "dark" && context["toolInfo"] != nil)
        #expect(PageRules.placed(answer, startedBy: "n2", [:]) == answer)
    }
}

/// A page that is in sight when its conversation opens is opened with it: nobody has to touch or scroll first, on an iPhone and on an iPad.
@MainActor
struct ConnectorPageInSightTests {
    private static let sizes: [(name: String, size: CGSize, wide: UIUserInterfaceSizeClass)] = [("iPhone", CGSize(width: 402, height: 874), .compact), ("iPad", CGSize(width: 834, height: 1210), .regular)]

    @Test(arguments: [0, 1], [false, true]) func aPageInSightFromTheStartIsOpened(device: Int, code: Bool) async throws {
        let shape = Self.sizes[device], client = FakeEngineClient(scenario: .quiet, replyPage: "connector-page")
        let source: ConversationModel.Source = code ? .session(try #require(SampleData.sessions.first { $0.id == "c2" })) : .bot(try #require(SampleData.bots.first { $0.id == "alpha" }))
        let model = ConversationModel(source: source, client: client), cards = CardsModel(client: client, app: code ? .code : .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await cards.load()
        let host = UIHostingController(rootView: ConversationScreen(model: model, cards: cards)), window = UIWindow(frame: CGRect(origin: .zero, size: shape.size))
        host.traitOverrides.horizontalSizeClass = shape.wide
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()
        func web(_ v: UIView) -> PressedWebView? { v as? PressedWebView ?? v.subviews.lazy.compactMap(web).first }
        let end = Date().addingTimeInterval(20)
        while web(host.view) == nil, Date() < end { try await Task.sleep(for: .milliseconds(50)) }
        #expect(web(host.view) != nil, "\(shape.name): the page's place stayed empty")
    }

    /// An answer's time stands beside its buttons, and under them where there is no room for both.
    @Test func anAnswersTimeStandsBesideItsButtonsOrUnderThem() {
        func size(_ time: CGFloat, in room: CGFloat) -> CGSize {
            UIHostingController(rootView: AnswerLine { Color.clear.frame(width: 200, height: 44); Color.clear.frame(width: time, height: 20) }).sizeThatFits(in: CGSize(width: room, height: 1_000))
        }
        #expect(size(80, in: 345) == CGSize(width: 284, height: 44) && size(141, in: 345) == CGSize(width: 345, height: 44))
        #expect(size(142, in: 345) == CGSize(width: 200, height: 66) && size(80, in: 250) == CGSize(width: 200, height: 66))
    }

    /// A page made large and put back in its place: the conversation has settled and answers. One that lays itself out again and again keeps the main
    /// thread, and no line after it would run: a thread of its own says so then.
    @Test(arguments: [0, 1], [false, true]) func aConversationAnswersAfterItsPageIsPutBack(device: Int, code: Bool) async throws {
        let shape = Self.sizes[device], client = FakeEngineClient(scenario: .quiet, replyPage: "connector-page")
        let source: ConversationModel.Source = code ? .session(try #require(SampleData.sessions.first { $0.id == "c2" })) : .bot(try #require(SampleData.bots.first { $0.id == "alpha" }))
        let model = ConversationModel(source: source, client: client), cards = CardsModel(client: client, app: code ? .code : .moss, now: { SampleData.now }, settleWait: .zero)
        await model.load()
        await cards.load()
        let host = UIHostingController(rootView: ConversationScreen(model: model, cards: cards)), window = UIWindow(frame: CGRect(origin: .zero, size: shape.size))
        host.traitOverrides.horizontalSizeClass = shape.wide
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()
        let page = model.pages.page("call_walks"), end = Date().addingTimeInterval(60)
        while !page.canGrow || page.web == nil, Date() < end { try await Task.sleep(for: .milliseconds(50)) }
        try #require(page.canGrow && page.web != nil, "\(shape.name): the page didn't open")
        let answered = DispatchSemaphore(value: 0), name = "\(code ? "MOSS Code" : "MOSS") on the \(shape.name)"
        Thread.detachNewThread { if answered.wait(timeout: .now() + 30) == .timedOut { fatalError("\(name) stands still after a page was put back in its place") } }
        page.expand(true)
        for _ in 0..<10 { window.layoutIfNeeded(); try await Task.sleep(for: .milliseconds(50)) }
        #expect(model.pages.expanded === page)
        page.expand(false)
        for _ in 0..<10 { window.layoutIfNeeded(); try await Task.sleep(for: .milliseconds(50)) }
        #expect(model.pages.expanded == nil)
        answered.signal()
    }
}
