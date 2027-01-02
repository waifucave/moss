import SwiftUI
import XCTest
@testable import MossPhoneKit

/// Going on from an answer in a new session: the desktop's rules, with what the environment says of the session's agent.
@MainActor
final class BranchesTests: XCTestCase {
    private func model(_ id: String, _ client: FakeEngineClient, opens: Bool = true) async throws -> ConversationModel {
        let row = try await client.sessions().first { $0.id == id }
        let model = ConversationModel(source: .session(try XCTUnwrap(row)), client: client)
        model.opensSessions = opens
        await model.load()
        await model.loadComposer()
        await model.boxTask?.value
        return model
    }
    private func offered(_ m: ConversationModel) -> [String] { m.messages.filter(m.canBranch).map(\.id) }

    /// The desktop's rows (`beside.test.tsx`).
    func testWhichAnswersANewSessionCanGoOnFrom() {
        // "b" is the line that says a turn began. In the second turn the person wrote while it answered ("u3"), and it said more.
        let all = [("u1", 1), ("b", 2), ("a1", 3), ("u2", 5), ("b", 6), ("a2", 7), ("u3", 8), ("a3", 9)].map { t, n in
            t == "b" ? ChatMessage.quiet(.began, id: "c#\(n)", at: 0) : ChatMessage(id: "c#\(n)", role: t.hasPrefix("u") ? .user : .agent, text: t, at: 0)
        }
        func can(_ running: Bool, _ from: BranchesFrom) -> [String] {
            let places = Branches.places(in: all, running: running, from: from) { EarlierShown.seq(ofMessage: $0.id) }
            return all.filter { places.contains($0.id) }.map(\.text)
        }
        XCTAssertEqual(can(false, .answer), ["a1", "a3"], "a reply the turn went on after is no place to go on from")
        XCTAssertEqual(can(true, .answer), ["a1"], "a running turn's own aren't finished")
        XCTAssertEqual(can(false, .end), ["a3"], "one that copies its conversation as it stands goes on from its end")
        XCTAssertEqual(can(true, .end), [])
    }

    func testWhereItWorksIsAskedOnlyWhereThereIsAChoice() async throws {
        let rows = try await FakeEngineClient(scenario: .branches).sessions()
        func places(_ id: String, _ from: BranchesFrom) -> [BranchPlace] { Branches.places(rows.first { $0.id == id }!, from: from) }
        XCTAssertEqual(places("c2", .answer), [.folder, .worktree])
        XCTAssertEqual(places("c2", .end), [.folder]); XCTAssertEqual(places("c3", .answer), [.folder])
    }

    func testWhatIsOfferedComesFromTheEnvironment() async throws {
        let c = FakeEngineClient(scenario: .branches)
        let any = try await model("c2", c), end = try await model("c6", c), none = try await model("c5", c)
        XCTAssertEqual(offered(any), ["c2#4", "c2#10", "c2#16"])
        XCTAssertEqual(offered(end), ["c6#16"])
        XCTAssertNil(none.branches); XCTAssertEqual(offered(none), [])
        let asked = await c.asked
        XCTAssertEqual(asked, [SampleData.computerName, SampleData.computerName, SampleData.computerName], "the environment the session runs on")
        // Shown beside a bot's conversation there is no way to another session: nothing is offered.
        let beside = try await model("c2", c, opens: false)
        XCTAssertNil(beside.branches); XCTAssertFalse(beside.commands.contains { $0.name == "fork" })
    }

    /// VoiceOver's actions of an answer and of the person's words hold the same as the menus do, asked in views of their own.
    func testAnAnswersActionsForVoiceOver() async throws {
        let m = try await model("c2", FakeEngineClient(scenario: .branches)), answers = m.messages.filter { $0.role == .agent && !$0.text.isEmpty }
        m.marks(m.rowMarksNow)
        func names(_ o: NSObject, _ deep: Int = 0) -> [String] {
            var out = (o.accessibilityCustomActions ?? []).map(\.name)
            guard deep < 30 else { return out }
            let count = o.accessibilityElementCount()
            if count != NSNotFound, count > 0 { for i in 0..<count { if let e = o.accessibilityElement(at: i) as? NSObject { out += names(e, deep + 1) } } }
            else { for e in o.accessibilityElements ?? [] { if let e = e as? NSObject { out += names(e, deep + 1) } } }
            if let v = o as? UIView { for s in v.subviews { out += names(s, deep + 1) } }
            return out
        }
        func said(_ view: some View) async throws -> Set<String> {
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
            window.rootViewController = UIHostingController(rootView: view); window.isHidden = false; window.layoutIfNeeded()
            defer { window.isHidden = true; window.rootViewController = nil }
            try await Task.sleep(for: .milliseconds(300))
            return Set(names(window))
        }
        let plain = try await said(Text(verbatim: "Words").accessibilityActions { Button("One") {} })
        print("IW ACTIONS plain \(plain)")
        for a in answers {
            let there = try await said(Text(verbatim: a.text).modifier(MessageActions(message: a, model: m)))
            print("IW ACTIONS \(a.id) can \(m.canBranch(a)): \(there)")
            if !plain.isEmpty { XCTAssertEqual(there.contains(Branches.title), m.canBranch(a), a.id) }
        }
    }

    /// Each answer's row has a mark of its own, which hears only what changed for it.
    func testARowHearsOnlyWhatChangedForIt() async throws {
        let m = try await model("c2", FakeEngineClient(scenario: .branches)), ids = ["c2#4", "c2#10", "c2#16"]
        XCTAssertEqual(ids.map { m.mark(of: $0).branches }, [false, false, false], "nobody looked yet")
        m.marks(m.rowMarksNow)
        XCTAssertEqual(ids.map { m.mark(of: $0).branches }, [true, true, true])
        XCTAssertEqual(m.messages.filter { m.mark(of: $0.id).branches }.map(\.id), ids)
        final class Heard: @unchecked Sendable { var of: [String] = [] }
        let heard = Heard()
        for id in ids { withObservationTracking { _ = m.mark(of: id).branches } onChange: { heard.of.append(id) } }
        m.marks(.init(branches: ["c2#4", "c2#10"]))
        XCTAssertEqual(heard.of, ["c2#16"])
        XCTAssertEqual(ids.map { m.mark(of: $0).branches }, [true, true, false])
    }

    func testForkIsInTheSlashListAndSaysWhereItCant() async throws {
        let c = FakeEngineClient(scenario: .branches)
        let m = try await model("c2", c)
        XCTAssertEqual(m.commands.map(\.name).firstIndex(of: "fork"), m.commands.map(\.name).firstIndex(of: "btw").map { $0 + 1 })
        m.draft = "/fork"
        let went = await m.send()
        XCTAssertTrue(went); XCTAssertNotNil(m.branching); XCTAssertNil(m.branching?.seq); XCTAssertEqual(m.draft, "")
        let sent = await c.sent
        XCTAssertTrue(sent.isEmpty, "it is no message")
        let cannot = try await model("c5", c), words = "Gemini can't copy its conversation, so a new session can't go on from here."
        XCTAssertEqual(cannot.commands.first { $0.name == "fork" }?.off, words)
        cannot.draft = "/fork"
        _ = await cannot.send()
        XCTAssertEqual(cannot.errorText, words); XCTAssertEqual(cannot.draft, "/fork"); XCTAssertNil(cannot.branching)
    }

    func testTheNewSessionHasTheConversationUpToThatAnswer() async throws {
        let c = FakeEngineClient(scenario: .branches)
        let b = BranchModel(session: "c2", seq: 4, places: [.folder, .worktree], client: c)
        let id = await b.go(.worktree)
        let acts = await c.acts
        XCTAssertEqual(acts, [.branch(4, .worktree)])
        let rows = try await c.sessions(), made = try XCTUnwrap(rows.first { $0.id == id })
        XCTAssertEqual(made.branchOf, "c2"); XCTAssertEqual(made.title, "Move the settings page to the new form (branch)")
        let said = try await c.history(session: made.id, before: nil, limit: 50).messages
        // (Between the two the turn begins, which a chat doesn't show.)
        XCTAssertEqual(said.map(\.role), [.user, .note, .agent])
        // In the list it stands under the session it goes on from.
        XCTAssertEqual(SessionNest.upper(of: made, in: rows)?.id, "c2")
    }

    /// A version of a chat names the one it goes on from too: the lists show the two as one chat, and nothing under it.
    func testAVersionOfAChatStandsWhereTheChatStood() async throws {
        let rows = try await FakeEngineClient(scenario: .chatVersions).sessions()
        XCTAssertEqual(rows.first { $0.id == "chat1b" }?.branchOf, "chat1")
        for shown in ["chat1", "chat1b"] {
            let listed = ChatVersions.oneOfEach(rows, shown: shown), nest = SessionNest(listed)
            XCTAssertEqual(nest.tops.count, listed.count); XCTAssertEqual(listed.filter(\.chat).map(\.id).sorted(), [shown, "chat2"].sorted())
        }
    }

    func testARefusalIsSaidInTheEnvironmentsWordsAndCanBeTriedAgain() async throws {
        let c = FakeEngineClient(scenario: .branches)
        await c.refuseStarts("A new session from an answer is made at one of your computers.")
        let b = BranchModel(session: "c3", seq: nil, places: [.folder], client: c)
        let none = await b.go(.folder)
        XCTAssertNil(none); XCTAssertEqual(b.note, "A new session from an answer is made at one of your computers."); XCTAssertNil(b.going)
        await c.refuseStarts(nil)
        let id = await b.go(.folder)
        XCTAssertNotNil(id); XCTAssertNil(b.note)
        await c.setBox(nil)
        _ = await b.go(.folder)
        XCTAssertEqual(b.note, Branches.older)
    }
}
