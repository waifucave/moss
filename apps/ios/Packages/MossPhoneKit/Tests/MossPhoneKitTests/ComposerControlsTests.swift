import XCTest
@testable import MossPhoneKit

@MainActor
final class ComposerControlsTests: XCTestCase {
    func testASessionsLevelIsTheLevelItNamesAndAnAbsentOrUnknownOneIsNone() {
        XCTAssertEqual(PermissionLevel.of(level: "read-only"), .readOnly)
        XCTAssertEqual(PermissionLevel.of(level: "ask"), .ask)
        XCTAssertEqual(PermissionLevel.of(level: "ask-risky"), .askRisky)
        XCTAssertEqual(PermissionLevel.of(level: "accept-edits"), .acceptEdits)
        XCTAssertEqual(PermissionLevel.of(level: "automatic"), .automatic)
        XCTAssertNil(PermissionLevel.of(level: nil), "absent: the session follows its environment's level")
        XCTAssertNil(PermissionLevel.of(level: "something-newer"), "an unknown value is treated as absent")
        XCTAssertNil(PermissionLevel.of(level: "bypass"), "the old policy names are not levels")
    }

    /// A session with no level of its own says whose it follows, and a level picked there becomes its own.
    func testWithoutALevelTheSheetNamesTheEnvironmentsAndPickingOneSetsIt() async {
        var row = SampleData.sessions.first { $0.id == "c2" }!
        row.level = nil
        let m = ConversationModel(source: .session(row), client: FakeEngineClient(scenario: .composerControls))
        XCTAssertNil(PermissionLevel.of(level: m.level))
        XCTAssertEqual(m.computerName, row.computer)
        XCTAssertEqual(ComposerControls.followsLine("Studio"), "Same as Studio")
        XCTAssertEqual(ComposerControls.followsLine(nil), "Same as your environment")
        await m.setPermission(.acceptEdits, confirmed: false)
        XCTAssertEqual(PermissionLevel.of(level: m.level), .acceptEdits)
        XCTAssertNil(m.permissionNote)
        row.level = "ask"
        let known = ConversationModel(source: .session(row), client: FakeEngineClient(scenario: .composerControls))
        XCTAssertEqual(PermissionLevel.of(level: known.level), .ask)
    }

    func testTheSliderHasOneStopPerLevelTheModelOffersInItsOrder() {
        let levels = ["none", "low", "medium", "high", "xhigh", "persistent"]
        for (i, level) in levels.enumerated() {
            XCTAssertEqual(EffortSlider.level(at: Double(i), in: levels), level)
        }
        XCTAssertEqual(EffortSlider.level(at: -50, in: levels), "none")
        XCTAssertEqual(EffortSlider.level(at: 9_999, in: levels), "persistent")
        XCTAssertEqual(EffortSlider.level(at: 1.6, in: levels), "medium")
        XCTAssertEqual(EffortSlider.level(at: 100, in: ["high"]), "high")
        XCTAssertNil(EffortSlider.level(at: 100, in: []))
    }

    func testAnEffortIsShownAsAWordAndOnlyThePersistentOneSaysItCanCostMore() {
        XCTAssertEqual(EffortWord.label("xhigh"), "Extra high")
        XCTAssertEqual(EffortWord.label("persistent"), "Persistent")
        XCTAssertEqual(EffortWord.label("medium"), "Medium")
        XCTAssertEqual(EffortWord.label("none"), "None")
        XCTAssertTrue(EffortWord.costsMore("persistent"))
        for level in ["none", "low", "medium", "high", "xhigh", "max"] { XCTAssertFalse(EffortWord.costsMore(level), level) }
        XCTAssertFalse(EffortWord.costsMore(nil))
    }

    func testProviderEffortsHaveHelpWithoutChangingTheirIds() {
        for level in ["auto", "none", "ultra", "adaptive", "persistent", "provider-custom"] {
            XCTAssertFalse(ModelEffortSheet.explanation(level)?.isEmpty ?? true)
        }
        XCTAssertNil(ModelEffortSheet.explanation(nil))
    }

    func testTheOpenComposersHintSaysWhereTheWorkHappens() {
        XCTAssertEqual(ComposerControls.workHint(computer: "Studio"), "Work on Studio")
        XCTAssertNil(ComposerControls.workHint(computer: nil), "no computer known: the plain hint")
        XCTAssertNil(ComposerControls.workHint(computer: ""))
    }

    func testOnlyTheWidestLevelIsDrawnAsARisk() {
        XCTAssertEqual(PermissionLevel.allCases.filter(\.isWidest), [.automatic])
        XCTAssertEqual(PermissionLevel.allCases.last, .automatic, "the widest is the last, most careful first")
    }

    func testTheSessionsPolicyFollowsWhatTheComputerSaysAndAChangeDuringATurnSaysWhenItTakesEffect() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let row = SampleData.sessions.first { $0.id == "c2" }!
        let m = ConversationModel(source: .session(row), client: c)
        XCTAssertEqual(m.level, "ask-risky")
        await m.loadComposer()
        XCTAssertEqual(m.offers?.model, "astra-6-3")
        XCTAssertEqual(m.offers?.efforts, ["none", "low", "medium", "high", "xhigh", "persistent"], "the stops are the model's own, in its own order")
        // Another device switched the session to a model with two levels and raised its level: the computer's row says so.
        var changed = row; changed.level = "automatic"; changed.model = "kimi-k3"
        m.apply(.sessionChanged(changed))
        XCTAssertEqual(m.level, "automatic")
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

@MainActor
final class PermissionChangeTests: XCTestCase {
    private func model(_ c: FakeEngineClient) -> ConversationModel {
        ConversationModel(source: .session(SampleData.sessions.first { $0.id == "c2" }!), client: c)
    }

    /// While it plans the level names the one it goes on with; the plan's box changes that, and fully automatic only once confirmed.
    func testASessionThatPlansKeepsTheLevelItGoesOnWith() async throws {
        let c = FakeEngineClient(scenario: .composerControls)
        let m = model(c)
        await m.setPermission(.ask)
        await m.setPermission(.plan)
        XCTAssertEqual(PermissionLevel.of(level: m.level), .plan)
        XCTAssertEqual(PermissionLevel.then(level: m.level), .ask)
        await m.setPlanThen(.automatic)
        XCTAssertEqual(PermissionLevel.then(level: m.level), .ask)
        await m.setPlanThen(.automatic, confirmed: true)
        XCTAssertEqual(PermissionLevel.then(level: m.level), .automatic)
        XCTAssertNil(PermissionLevel.then(level: "ask"))
    }

    /// A finished plan is answered as any question is, and says in a word what came of it.
    func testAPlanSaysWhatCameOfIt() throws {
        let part = try XCTUnwrap(SampleData.codePlan.compactMap(\.question).first?.parts.first)
        XCTAssertEqual(part.plan?.hasPrefix("## Dark mode"), true)
        XCTAssertEqual(["Start", "Keep planning", "Look at the charts too."].map(part.given), ["Started", "Kept planning", "Look at the charts too."])
    }

    func testEveryLevelHasItsPolicyAndOnlyFullyAutomaticAsksFirst() {
        XCTAssertEqual(PermissionLevel.allCases.map(\.level), ["plan", "read-only", "ask", "ask-risky", "accept-edits", "automatic"])
        for level in PermissionLevel.allCases { XCTAssertEqual(PermissionLevel.of(level: level.level), level) }
        XCTAssertEqual(PermissionLevel.allCases.filter(\.needsConfirmation), [.automatic])
    }

    func testAPhoneSetsALevelAndTheComputerShowsIt() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let m = model(c)
        await m.setPermission(.acceptEdits)
        let calls = await c.levelCalls
        XCTAssertEqual(calls.first?.session, "c2"); XCTAssertEqual(calls.first?.level, "accept-edits")
        XCTAssertEqual(m.level, "accept-edits")
        let row = try? await c.sessions().first { $0.id == "c2" }
        XCTAssertEqual(row?.level, "accept-edits", "the environment's own row says the same")
        XCTAssertNil(m.permissionNote)
    }

    /// Raising during a turn applies at the turn's end and says so; lowering applies at once and says nothing.
    func testRaisingDuringATurnSaysItAppliesWhenTheTurnEnds() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let m = model(c)                                         // c2 is at ask-risky
        try? await c.send(session: "c2", text: "go", clientMessageId: "x")      // a turn starts (status line)
        await m.setPermission(.acceptEdits)
        XCTAssertEqual(m.permissionNote, "Applies when this turn ends.")
    }

    func testLoweringDuringATurnSaysNothingAboutTheTurnsEnd() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let m = model(c)
        try? await c.send(session: "c2", text: "go", clientMessageId: "x")
        await m.setPermission(.ask)
        XCTAssertNil(m.permissionNote)
        XCTAssertEqual(m.level, "ask")
    }

    /// Fully automatic goes with `confirmed: true` only after the confirmation; without it nothing is sent; no other level carries it.
    func testFullyAutomaticIsSentConfirmedOnlyAfterTheConfirmation() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let m = model(c)
        await m.setPermission(.automatic)                       // no confirmation yet
        var calls = await c.levelCalls
        XCTAssertTrue(calls.isEmpty, "not sent before the person confirmed")
        await m.setPermission(.automatic, confirmed: true)      // after the confirmation
        calls = await c.levelCalls
        XCTAssertEqual(calls.map(\.level), ["automatic"]); XCTAssertEqual(calls.map(\.confirmed), [true])
        await m.setPermission(.ask, confirmed: true)            // a level that needs none never carries it
        calls = await c.levelCalls
        XCTAssertEqual(calls.last?.level, "ask"); XCTAssertEqual(calls.last?.confirmed, false)
    }

    func testARefusedLevelKeepsTheCurrentChoiceAndExplainsWhy() async {
        let c = FakeEngineClient(scenario: .composerControls)
        let m = model(c)
        let before = m.level
        await c.refuseNextEdit("This session is archived.")
        await m.setPermission(.automatic, confirmed: true)
        XCTAssertEqual(m.level, before)
        XCTAssertEqual(m.permissionNote, "This session is archived.")
    }

    func testAnOlderEngineSaysSoPlainlyAndNothingChanges() async {
        let c = FakeEngineClient(scenario: .composerControls)
        await c.setOlderEngine(true)
        let m = model(c)
        let before = m.level
        await m.setPermission(.readOnly)
        XCTAssertEqual(m.permissionNote, "Update MOSS on the environment to change this here.")
        XCTAssertEqual(m.level, before, "the level shown is still the one in force")
    }
}
