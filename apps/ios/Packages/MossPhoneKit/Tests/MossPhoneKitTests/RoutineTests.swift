import XCTest
@testable import MossPhoneKit

/// A bot's routines on the phone: read, run, paused and edited by the engine's own calls. Android's `RoutineTest` has the same rows.
@MainActor
final class RoutineTests: XCTestCase {
    private let bot = SampleData.bots.first { $0.id == "alpha" }!
    private func loaded(_ fake: FakeEngineClient) async -> RoutinesModel {
        let m = RoutinesModel(bot: bot, client: fake)
        await m.load()
        return m
    }

    func testAScheduleIsReadInWordsAndWrittenBackAsTheSameLine() {
        let gb = Locale(identifier: "en_GB")
        for (line, words) in [("every 6h", "Every 6 hours"), ("every 1h", "Every hour"), ("every 15m", "Every 15 minutes"), ("every 1d", "Every day"),
                              ("0 9 * * *", "Every day at 9:00"), ("30 16 * * 1-5", "Weekdays at 16:30"), ("0 8 * * 0,6", "Weekends at 8:00"), ("5 7 * * 1,3", "Mon, Wed at 7:05")] {
            let s = RoutineSchedule(line)
            XCTAssertEqual(s.words(locale: gb), words, line)
            XCTAssertEqual(RoutineSchedule(s.spec), s, line)
            XCTAssertTrue(s.complete)
        }
        // Any other line is shown and kept as it is written.
        for line in ["*/15 * * * *", "0 9 1 * *", "every 30s", "0 9 * * 1-5/2", "Fridays at four", "0 9 * *", "61 9 * * *"] {
            XCTAssertEqual(RoutineSchedule(line), .written(line))
            XCTAssertEqual(RoutineSchedule(line).words(), line); XCTAssertEqual(RoutineSchedule(line).spec, line)
        }
        XCTAssertEqual(RoutineSchedule("0 9 * * 7"), .at(hour: 9, minute: 0, days: [0]), "7 is Sunday too")
        XCTAssertFalse(RoutineSchedule.at(hour: 9, minute: 0, days: []).complete)
    }

    func testOneThatRunsOnceIsItsMomentInWordsAndBack() {
        let line = "at 2026-12-27T08:00:00Z", s = RoutineSchedule(line)
        XCTAssertEqual(s, .once(Date(timeIntervalSince1970: 1_798_358_400)))
        XCTAssertEqual(s.spec, line)
        XCTAssertEqual(RoutineSchedule("at 2026-12-27T08:00:00.000Z"), s)
        XCTAssertTrue(s.words(locale: Locale(identifier: "en_GB")).hasPrefix("Once, "))
        XCTAssertEqual(RoutineSchedule("at noon"), .written("at noon"))
        XCTAssertFalse(RoutineSchedule.once(.distantPast).complete)
    }

    func testARemovedOneIsGoneAndOneItsBotMadeSaysWhy() async throws {
        let fake = FakeEngineClient(scenario: .quiet), m = await loaded(fake)
        await m.remove(m.routines![1])
        XCTAssertEqual(m.routines?.map(\.id), ["morning"])
        let calls = await fake.hostCalls
        XCTAssertEqual(calls.last?.method, "routine.remove"); XCTAssertEqual(calls.last?.params, #"{"bot":"alpha","id":"weekly"}"#)
        let own = try JSONDecoder().decode(PhoneRoutine.self, from: Data(#"{"id":"r","bot":"alpha","name":"Parcel","state":"active","triggers":[],"own":"You wait for it","lately":{"runs":9,"brought":2}}"#.utf8))
        XCTAssertEqual(own.own, "You wait for it"); XCTAssertEqual(own.lately, .init(runs: 9, brought: 2))
    }

    func testAnEnvironmentThatIsOffIsNamedUnderTheList() async {
        let fake = FakeEngineClient(scenario: .quiet)
        let all = await loaded(fake)
        XCTAssertNil(all.away)
        await fake.setRoutinesAway(["Laptop"])
        let one = await loaded(fake)
        XCTAssertEqual(one.away, "Laptop is off. Its routines aren't shown here.")
        XCTAssertEqual(one.routines?.count, 2)
        await fake.setRoutinesAway(["Laptop", "Server"])
        let two = await loaded(fake)
        XCTAssertEqual(two.away, "Laptop and Server are off. Their routines aren't shown here.")
    }

    func testRunPauseAndResumeAreTheEnginesOwnCalls() async {
        let fake = FakeEngineClient(scenario: .quiet)
        let m = await loaded(fake)
        XCTAssertEqual(m.routines?.map(\.name), ["Morning summary", "Weekly review"])
        await m.run(m.routines![0])
        XCTAssertEqual(m.notes["morning"], "Running now. Alpha tells you when it's done.")
        await m.pause(m.routines![0], true)
        XCTAssertEqual(m.routines![0].state, "paused"); XCTAssertNil(m.notes["morning"])
        await m.pause(m.routines![0], false)
        XCTAssertEqual(m.routines![0].state, "active")
        let calls = await fake.hostCalls
        XCTAssertEqual(calls.map(\.method), ["routine.runNow", "routine.edit", "routine.edit"])
        XCTAssertEqual(calls[1].params, #"{"bot":"alpha","id":"morning","patch":{"paused":true}}"#)
        // The engine's own words where it refuses.
        await m.run(m.routines![1])
        XCTAssertEqual(m.notes["weekly"], "the routine is paused")
    }

    func testOnlyWhatWasChangedIsSent() async {
        let fake = FakeEngineClient(scenario: .quiet)
        let m = await loaded(fake)
        let e = RoutineEditModel(m.routines![0], in: m)
        await e.load()
        XCTAssertEqual(e.instructions, "Read my calendar and the unread mail.\nWrite five lines: what is due today and what can wait.")
        XCTAssertEqual(e.schedule, .at(hour: 9, minute: 0, days: RoutineSchedule.weekdays))
        XCTAssertFalse(e.canSave, "nothing is changed")
        e.form = .every; e.count = 2; e.unit = .hours
        e.instructions += "\nBe brief."
        XCTAssertEqual(e.patch, RoutinePatch(schedule: "every 2h", instructions: "Read my calendar and the unread mail.\nWrite five lines: what is due today and what can wait.\nBe brief."))
        let saved = await e.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(m.routines![0].schedule, "every 2h")
        let last = await fake.hostCalls.last
        XCTAssertEqual(last?.params, #"{"bot":"alpha","id":"morning","patch":{"instructions":"Read my calendar and the unread mail.\nWrite five lines: what is due today and what can wait.\nBe brief.","schedule":"every 2h"}}"#)
    }

    /// An environment from before 2026-12-27 still names a model on a routine: it reads as any other, and an edit sends nothing about it.
    func testAModelAnOlderEnvironmentNamesIsPassedOver() throws {
        let old = #"{"id":"r_old","bot":"alpha","name":"Brief","state":"active","triggers":[{"type":"schedule","summary":"every 6h"}],"model":"openai/gpt-6.2-sol","effort":"high"}"#
        let routine = try JSONDecoder().decode(PhoneRoutine.self, from: Data(old.utf8))
        XCTAssertEqual([routine.name, routine.schedule], ["Brief", "every 6h"])
        XCTAssertTrue(RoutineEditModel(routine, in: RoutinesModel(bot: bot, client: FakeEngineClient(scenario: .quiet))).patch.isEmpty)
    }

    func testARefusedEditKeepsWhatWasTypedAndSaysWhy() async {
        let m = await loaded(FakeEngineClient(scenario: .quiet))
        let e = RoutineEditModel(m.routines![0], in: m)
        await e.load()
        e.form = .written; e.line = "whenever"
        let saved = await e.save()
        XCTAssertFalse(saved)
        XCTAssertEqual(e.why, "the schedule \u{201C}whenever\u{201D} doesn't read"); XCTAssertEqual(e.line, "whenever")
        XCTAssertEqual(m.routines![0].schedule, "0 9 * * 1-5")
    }

    func testOneMadeByHandIsTheEnginesOwnCallAndStandsWithTheOthers() async {
        let fake = FakeEngineClient(scenario: .quiet)
        let m = await loaded(fake)
        let e = RoutineEditModel(newIn: m)
        await e.load()
        XCTAssertEqual(e.schedule, .at(hour: 9, minute: 0, days: RoutineSchedule.everyDay))
        XCTAssertFalse(e.canSave, "it needs a name and what it does")
        e.name = "Water the plants"; e.instructions = "Remind me."
        XCTAssertTrue(e.canSave)
        let saved = await e.save()
        XCTAssertTrue(saved)
        let last = await fake.hostCalls.last
        XCTAssertEqual(last?.method, "routine.create")
        XCTAssertEqual(last?.params, #"{"bot":"alpha","instructions":"Remind me.","name":"Water the plants","schedule":"0 9 * * *"}"#)
        XCTAssertEqual(m.routines?.map(\.name), ["Morning summary", "Weekly review", "Water the plants"])
        // An environment whose MOSS doesn't make one from here yet says so in the form, which keeps what was written.
        await fake.setOlderSettings(true)
        let late = RoutineEditModel(newIn: m)
        await late.load(); late.name = "Later"; late.instructions = "Do it."
        let refused = await late.save()
        XCTAssertFalse(refused)
        XCTAssertEqual(late.why, "Update MOSS on Studio to make a routine here. Until then, ask Alpha."); XCTAssertEqual(late.name, "Later")
    }

    func testAnOlderEnvironmentIsAskedThroughTheBot() async {
        let fake = FakeEngineClient(scenario: .quiet)
        await fake.setOlderSettings(true)
        let m = await loaded(fake)
        await m.pause(m.routines![0], true)
        XCTAssertTrue(m.asks)
        XCTAssertEqual(m.notes["morning"], "Update MOSS on Studio to do this here. Until then, ask Alpha.")
        let sent = await m.ask(m.routines![0], "pause")
        XCTAssertTrue(sent)
        let text = await fake.sent.last?.text
        XCTAssertEqual(text, #"Please pause the routine named "Morning summary"."#)
    }
}
