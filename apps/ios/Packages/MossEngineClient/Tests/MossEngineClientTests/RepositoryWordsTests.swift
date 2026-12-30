import Foundation
@testable import MossPhoneKit
import XCTest
@testable import MossEngineClient

/// Why a branch wasn't switched, a pull request wasn't made or files didn't go back: the environment's own sentence.
final class RepositoryWordsTests: XCTestCase {
    func testARefusalInTheRepositoryComesInTheEnvironmentsWords() async throws {
        let conn = FakeConnection()
        let core = FakeCore(conn, computers: [LinkComputer(id: "c1", name: "Studio", app: .code, pairedAt: 1)])
        let client = CoreEngineClient(factory: CoreFactory(make: { core }, wipeStore: {}, visible: { $0 }), app: .code)
        _ = await client.pairedComputer
        let said = "The commits made here are on no branch: to keep them, make a new branch here first, then switch."
        conn.hostRefusal = LinkError.rpc(code: -32600, words: said, dataJSON: nil)
        let acts: [RepositoryAction] = [.branch("main", create: false), .createPR(title: nil, body: "", base: nil, draft: false), .restore(point: "p", now: "n")]
        for act in acts {
            do { try await client.repositoryAction("c1", act); XCTFail("refused") }
            catch { XCTAssertEqual(error as? EnvironmentRefused, EnvironmentRefused(words: said)) }
        }
        do { _ = try await client.restorePreview("c1", point: "p"); XCTFail("refused") }
        catch { XCTAssertEqual(error as? EnvironmentRefused, EnvironmentRefused(words: said)) }
        // None sent: the phone's own words are the ones then.
        conn.hostRefusal = LinkError.rpc(code: -32603, words: "", dataJSON: nil)
        do { try await client.repositoryAction("c1", .branch("main", create: false)); XCTFail("refused") }
        catch { XCTAssertNil(error as? EnvironmentRefused) }
    }
}
