import Foundation
import Testing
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
