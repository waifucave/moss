import XCTest
@testable import MossPhoneKit

@MainActor
final class ComposerControlsTests: XCTestCase {
    func testAStoredPolicyIsTheLevelItMeansAndTheInternalChatValueIsNeverALevel() {
        XCTAssertEqual(PermissionLevel.of(policy: "plan"), .readOnly)
        XCTAssertEqual(PermissionLevel.of(policy: "ask"), .ask)
        XCTAssertEqual(PermissionLevel.of(policy: "auto"), .askRisky)
        XCTAssertEqual(PermissionLevel.of(policy: "accept-edits"), .acceptEdits)
        XCTAssertEqual(PermissionLevel.of(policy: "bypass"), .automatic)
        XCTAssertNil(PermissionLevel.of(policy: "chat"), "a chat session's internal policy is not a level")
        XCTAssertNil(PermissionLevel.of(policy: nil))
        XCTAssertNil(PermissionLevel.of(policy: "something-newer"))
    }

    func testThePhoneCannotSetTheApprovalLevelYet() {
        XCTAssertFalse(ComposerControls.phoneMaySetPermission, "one flag, off until the controller rules on session.setPolicy for phones")
        XCTAssertFalse(ComposerControls.permissionReadOnlyLine.isEmpty)
    }

    func testTheSliderHasOneStopPerLevelTheModelOffersInItsOrder() {
        // Six levels (the last "persistent"): a touch at each stop's place means that stop; past either end it clamps.
        let width: CGFloat = 330, knob: CGFloat = 40, step = (width - 12 - knob) / 5
        for i in 0..<6 { XCTAssertEqual(EffortSlider.stop(at: 6 + knob / 2 + step * CGFloat(i), width: width, count: 6), i) }
        XCTAssertEqual(EffortSlider.stop(at: -50, width: width, count: 6), 0)
        XCTAssertEqual(EffortSlider.stop(at: 9_999, width: width, count: 6), 5)
        XCTAssertEqual(EffortSlider.stop(at: 100, width: width, count: 1), 0, "one level: nothing to choose")
        XCTAssertEqual(EffortSlider.stop(at: 100, width: width, count: 0), 0)
    }

    func testTheSessionsPolicyFollowsWhatTheComputerSaysAndAChangeDuringATurnSaysWhenItTakesEffect() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let row = SampleData.sessions.first { $0.id == "c2" }!
        let m = ConversationModel(source: .session(row), client: c)
        XCTAssertEqual(m.policy, "auto")
        await m.loadComposer()
        XCTAssertEqual(m.offers?.model, "astra-6-3")
        XCTAssertEqual(m.offers?.efforts, ["none", "low", "medium", "high", "xhigh", "persistent"], "the stops are the model's own, in its own order")
        // Another device switched the session to a model with two levels and raised its level: the computer's row says so.
        var changed = row; changed.policy = "bypass"; changed.model = "kimi-k3"
        m.apply(.sessionChanged(changed))
        XCTAssertEqual(m.policy, "bypass")
        XCTAssertEqual(m.offers?.model, "kimi-k3")
        XCTAssertEqual(m.offers?.efforts, ["medium", "high"], "a model with other levels has other stops")
        changed.model = "astra-6-3"
        m.apply(.sessionChanged(changed))
        XCTAssertEqual(m.offers?.efforts.count, 6)
        await m.setEffort("xhigh")
        XCTAssertNil(m.changeNote, "idle: it takes effect at once, nothing to say")
        m.apply(.statusLine(subject: "c2", line: "Working"))
        await m.setEffort("low")
        XCTAssertEqual(m.changeNote, "Takes effect from the next message.")
        XCTAssertEqual(m.offers?.effort, "low")
    }
}
