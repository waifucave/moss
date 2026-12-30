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

    func testARemovedOneIsGoneAndAnotherSaysHowOftenItBroughtSomething() async throws {
        let fake = FakeEngineClient(scenario: .quiet), m = await loaded(fake)
        await m.remove(m.routines![1])
        XCTAssertEqual(m.routines?.map(\.id), ["morning"])
        let calls = await fake.hostCalls
        XCTAssertEqual(calls.last?.method, "routine.remove"); XCTAssertEqual(calls.last?.params, #"{"bot":"alpha","id":"weekly"}"#)
        let parcel = try JSONDecoder().decode(PhoneRoutine.self, from: Data(#"{"id":"r","bot":"alpha","name":"Parcel","state":"active","triggers":[],"lately":{"runs":9,"brought":2},"thread":"main"}"#.utf8))
        XCTAssertEqual(parcel.lately, .init(runs: 9, brought: 2)); XCTAssertEqual(parcel.thread, .main)
        XCTAssertNil(parcel.madeWords, "of one the person made in a window nothing is said")
        // Who made it, and when: on its own time, or while the person talked.
        func made(_ json: String) throws -> String? { try JSONDecoder().decode(PhoneRoutine.self, from: Data(#"{"id":"r","bot":"alpha","name":"Parcel","state":"active","triggers":[],"made":\#(json)}"#.utf8)).madeWords }
        XCTAssertEqual(try made(#"{"by":"itself"}"#), "Made on its own")
        XCTAssertTrue(try XCTUnwrap(made(#"{"by":"itself","at":1798358400000}"#)).hasPrefix("Made on its own, "))
        XCTAssertTrue(try XCTUnwrap(made(#"{"by":"conversation","at":1798358400000}"#)).hasPrefix("Made while you talked, "))
    }

    func testWhereItRunsIsChosenAndOnlyTheChoiceIsSent() async {
        let fake = FakeEngineClient(scenario: .quiet), m = await loaded(fake)
        let e = RoutineEditModel(m.routines![0], in: m)
        await e.load()
        XCTAssertEqual(e.thread, .fork)
        e.thread = .main
        XCTAssertEqual(e.patch, RoutinePatch(thread: .main))
        let saved = await e.save()
        XCTAssertTrue(saved)
        let last = await fake.hostCalls.last
        XCTAssertEqual(last?.params, #"{"bot":"alpha","id":"morning","patch":{"thread":"main"}}"#)
        XCTAssertEqual(m.routines![0].thread, .main)
        // A new one runs on the side with what the chat says, until another is chosen.
        let made = RoutineEditModel(newIn: m)
        await made.load(); made.name = "Tide"; made.instructions = "Say when it turns."
        XCTAssertEqual(made.thread, .fork)
        made.thread = .new
        let kept = await made.save()
        XCTAssertTrue(kept)
        XCTAssertEqual(m.routines!.last?.thread, .new)
    }

    /// Nobody paused it: it says why it didn't run, has nothing to resume, and runs again at a new time.
    func testOneThatDidntRunSaysWhyAndIsOnAgainAtANewTime() async {
        let ember = SampleData.bots.first { $0.id == "ember" }!, m = RoutinesModel(bot: ember, client: FakeEngineClient(scenario: .everything))
        await m.load()
        let cake = m.routines!.first { $0.id == "ember-cake" }!
        XCTAssertTrue(cake.didntRun)
        XCTAssertEqual(cake.pausedWhy, "It didn't run: its environment was asleep. Its bot is told as soon as it can work.")
        let e = RoutineEditModel(cake, in: m)
        await e.load()
        XCTAssertEqual(e.form, .once)
        e.moment = Date(timeIntervalSinceNow: 86_400)
        let saved = await e.save()
        XCTAssertTrue(saved)
        let now = m.routines!.first { $0.id == "ember-cake" }!
        XCTAssertFalse(now.didntRun); XCTAssertEqual(now.state, "active")
    }

    func testATimeInAnotherZoneSaysWhichUntilAnotherIsChosen() async {
        func one(_ when: String, once: Bool? = nil, zone: String = "America/New_York") -> PhoneRoutine { PhoneRoutine(id: "r", bot: "alpha", name: "Fares", state: "active", triggers: [.init(summary: when)], once: once, thread: .fork, zone: zone) }
        let expected: String? = TimeZone.current.identifier == "America/New_York" ? nil : "New York time"
        XCTAssertEqual(one("0 7 * * *").zoneWords, expected)
        XCTAssertNil(one("every 6h").zoneWords, "every so often is the same everywhere")
        XCTAssertEqual(one("at 2026-12-27T08:00:00Z", once: true).zoneWords, one("0 7 * * *").zoneWords)
        XCTAssertNil(one("0 7 * * *", zone: TimeZone.current.identifier).zoneWords)
        XCTAssertNil(one("at 2026-12-27T08:00:00Z", once: true, zone: TimeZone.current.identifier).zoneWords)
        let e = RoutineEditModel(one("0 7 * * *"), in: RoutinesModel(bot: bot, client: FakeEngineClient(scenario: .quiet)))
        XCTAssertEqual(e.zoneWords, expected)
        e.hour = 10
        XCTAssertNil(e.zoneWords)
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
        let e = RoutineEditModel(routine, in: RoutinesModel(bot: bot, client: FakeEngineClient(scenario: .quiet)))
        XCTAssertTrue(e.patch.isEmpty)
        XCTAssertNil(e.thread, "it has no choice of where it runs")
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
        XCTAssertEqual(last?.params, #"{"bot":"alpha","instructions":"Remind me.","name":"Water the plants","schedule":"0 9 * * *","thread":"fork"}"#)
        XCTAssertEqual(m.routines?.map(\.name), ["Morning summary", "Weekly review", "Water the plants"])
        // An environment whose MOSS doesn't make one from here yet says so in the form, which keeps what was written.
        await fake.setOlderSettings(true)
        let late = RoutineEditModel(newIn: m)
        await late.load(); late.name = "Later"; late.instructions = "Do it."
        let refused = await late.save()
        XCTAssertFalse(refused)
        XCTAssertEqual(late.why, "Update MOSS on Studio to make a routine here. Until then, ask Alpha."); XCTAssertEqual(late.name, "Later")
    }

    /// Tansy's, which a Slack message starts.
    private func waiting(_ fake: FakeEngineClient, _ id: String = "tansy-anna") async -> (RoutinesModel, RoutineEditModel) {
        let m = RoutinesModel(bot: SampleData.bots.first { $0.id == "tansy" }!, client: fake)
        await m.load()
        let e = RoutineEditModel(m.routines!.first { $0.id == id }!, in: m)
        await e.load()
        return (m, e)
    }

    func testWhatAMessageStartsIsChangedInItsPluginsFieldsAndOnlyTheChangeIsSent() async {
        let fake = FakeEngineClient(scenario: .everything), (m, e) = await waiting(fake)
        XCTAssertEqual(e.trigger?.title, "When a Slack message comes")
        XCTAssertEqual(e.trigger?.form.map(\.key), ["in", "from", "words", "every"])
        XCTAssertEqual(e.values, ["in": "Anna Example"], "whom it waits for by name, not by the id")
        XCTAssertTrue(e.trigger?.note?.hasPrefix("MOSS looks by itself.") == true, "how it works now, in the plugin's words")
        XCTAssertFalse(e.canSave, "nothing is changed")
        e.values["from"] = "  "
        XCTAssertFalse(e.canSave, "an empty field that was empty is no change")
        e.values["words"] = " parcel "
        XCTAssertEqual(e.patch, RoutinePatch(trigger: .init(type: "slack", fields: ["words": "parcel"])))
        let saved = await e.save()
        XCTAssertTrue(saved)
        let last = await fake.hostCalls.last
        XCTAssertEqual(last?.params, #"{"bot":"tansy","id":"tansy-anna","patch":{"trigger":{"fields":{"words":"parcel"},"type":"slack"}}}"#)
        XCTAssertEqual(m.routines!.first { $0.id == "tansy-anna" }!.triggers[0].words, "When Anna Example writes to you in Slack (\u{201C}parcel\u{201D}), looked at every 15 minutes")
        // One that is taken out goes as an empty one; one the plugin needs can't be.
        let (_, again) = await waiting(fake)
        XCTAssertEqual(again.values["words"], "parcel")
        again.values["words"] = ""
        XCTAssertEqual(again.patch.trigger?.fields, ["words": ""])
        again.values["in"] = ""
        XCTAssertFalse(again.canSave)
    }

    func testANameThatIsWrittenGoesAsItIsAndComesBackAsWhomItMeant() async {
        let fake = FakeEngineClient(scenario: .everything), (_, e) = await waiting(fake)
        e.values["in"] = "Ben Sample"
        XCTAssertEqual(e.patch, RoutinePatch(trigger: .init(type: "slack", fields: ["in": "Ben Sample"])))
        let saved = await e.save()
        XCTAssertTrue(saved)
        let (_, again) = await waiting(fake)
        XCTAssertEqual(again.trigger?.fields["in"], "U0BEN000002"); XCTAssertEqual(again.values["in"], "Ben Sample")
        XCTAssertFalse(again.canSave)
        // An older environment names nobody: the id, as it was.
        let old = Data(#"{"type":"slack","title":"When a Slack message comes","fields":{"in":"U0ANNA00001"},"form":[{"key":"in","title":"Channel or person"}]}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(RoutineTrigger.self, from: old).shown, ["in": "U0ANNA00001"])
        XCTAssertNil(try JSONDecoder().decode(RoutineTrigger.self, from: old).note)
    }

    func testWhatACallStartsShowsItsAddressOrThatThereIsNone() async throws {
        let m = RoutinesModel(bot: SampleData.bots.first { $0.id == "pip" }!, client: FakeEngineClient(scenario: .everything))
        await m.load()
        let orders = RoutineEditModel(m.routines!.first { $0.id == "pip-orders" }!, in: m), door = RoutineEditModel(m.routines!.first { $0.id == "pip-door" }!, in: m)
        await orders.load(); await door.load()
        XCTAssertEqual(orders.webhook?.url, "https://hooks.example.com/t0sample/pip-orders")
        XCTAssertFalse(orders.canSave, "there is nothing to save")
        XCTAssertNotNil(door.webhook); XCTAssertNil(door.webhook?.url)
        // An older environment says nothing of it.
        let old = #"{"routine":{"id":"r","bot":"pip","name":"Old","state":"active","triggers":[{"type":"webhook","summary":"a webhook URL"}]},"instructions":"Look."}"#
        XCTAssertNil(try HostRequest<RoutineText>.routine("r", bot: "pip").answer(old, visible: { $0 }).webhook)
    }

    func testAPluginsRefusalIsShownInItsWordsAndWhatWasTypedStays() async {
        let (m, e) = await waiting(FakeEngineClient(scenario: .everything))
        e.values["in"] = "Anna"
        let saved = await e.save()
        XCTAssertFalse(saved)
        XCTAssertTrue(e.why?.hasPrefix("Slack finds several for \u{201C}Anna\u{201D}: Anna Example (U0ANNA00001), Anna Sample") == true)
        XCTAssertEqual(e.values["in"], "Anna"); XCTAssertFalse(e.checking)
        XCTAssertNil(m.notes["tansy-anna"])
    }

    func testAChangeThatIsStillCheckedSaysSoAndItsFormCanBeClosed() async {
        let fake = FakeEngineClient(scenario: .everything)
        await fake.holdChecks(true)
        for (typed, note) in [("C0GENERAL01", nil), ("Clara", "neither a person nor a channel called")] as [(String, String?)] {
            let (m, e) = await waiting(fake)
            e.values["in"] = typed
            await fake.holdChecks(true)
            let save = Task { await e.save() }
            while !e.checking { await Task.yield() }
            XCTAssertFalse(e.canSave, "it is sent once")
            e.close()
            XCTAssertEqual(m.notes["tansy-anna"], "Checking the change."); XCTAssertEqual(m.busy, "tansy-anna")
            await fake.holdChecks(false)
            let closes = await save.value
            XCTAssertFalse(closes, "the form is gone already")
            XCTAssertNil(m.busy)
            // What came of it stands beside the routine.
            if let note { XCTAssertTrue(m.notes["tansy-anna"]?.contains(note) == true) } else { XCTAssertNil(m.notes["tansy-anna"]) }
        }
    }

    func testAnEnvironmentWithoutTheFieldShowsWhatStartsItAndANewOneOffersNone() async throws {
        let (m, e) = await waiting(FakeEngineClient(scenario: .everything), "tansy-tickets")
        XCTAssertNil(e.trigger); XCTAssertNil(e.routine.schedule)
        XCTAssertEqual(e.routine.triggers.map(\.words), ["When example.com/tickets changes, looked at every 15 minutes"])
        e.name = "Tickets"
        XCTAssertEqual(e.patch, RoutinePatch(name: "Tickets"))
        let made = RoutineEditModel(newIn: m)
        await made.load()
        XCTAssertNil(made.trigger)
        // One in a form this app doesn't read is as one that isn't there.
        let odd = Data(#"{"routine":{"id":"r","bot":"alpha","name":"Odd","state":"active","triggers":[{"type":"slack","summary":"When a message comes"}]},"instructions":"Look.","trigger":{"type":"slack","form":"?"}}"#.utf8)
        let got = try HostRequest<RoutineText>.routine("r", bot: "alpha").answer(String(decoding: odd, as: UTF8.self), visible: { $0 })
        XCTAssertNil(got.trigger); XCTAssertEqual(got.instructions, "Look.")
    }

    /// A new one of Alpha's, with a name and what it does.
    private func fresh(_ fake: FakeEngineClient) async -> (RoutinesModel, RoutineEditModel) {
        let m = await loaded(fake), e = RoutineEditModel(newIn: m)
        await e.load()
        e.name = "Mail"; e.instructions = "Tell me."
        return (m, e)
    }

    func testANewOneStartsByATimeOrAnythingItsEnvironmentOffers() async {
        let made: [(String, [String: String], String)] = [
            ("slack", ["in": "#general", "words": " invoice "], #"{"fields":{"in":"C0GENERAL01","words":"invoice"},"type":"slack"}"#),
            ("page", ["url": "https://example.com/tickets", "part": "Tickets"], #"{"fields":{"part":"Tickets","url":"https:\/\/example.com\/tickets"},"type":"page"}"#),
            ("gmail", ["from": "anna@example.com"], #"{"fields":{"from":"anna@example.com"},"type":"gmail"}"#),
            ("calendar", ["before": "1h"], #"{"fields":{"before":"1h"},"type":"calendar"}"#),
            ("calendar", [:], #"{"fields":{},"type":"calendar"}"#), ("webhook", [:], #"{"fields":{},"type":"webhook"}"#)]
        for (type, typed, sent) in made {
            let fake = FakeEngineClient(scenario: .quiet)
            await fake.connectService("moss/google"); await fake.connectService("moss/mac-calendar")
            let (m, e) = await fresh(fake)
            XCTAssertEqual(e.starts.map(\.type), ["slack", "page", "gmail", "calendar", "webhook"]); XCTAssertEqual(e.kind, "schedule"); XCTAssertNil(e.trigger)
            e.start(by: type)
            XCTAssertEqual(e.trigger?.form.map(\.key), e.starts.first { $0.type == type }?.form.map(\.key)); XCTAssertNil(e.connect)
            e.values = typed
            if type == "slack" { e.values["in"] = "C0GENERAL01" }
            XCTAssertTrue(e.canSave, type)
            let saved = await e.save()
            XCTAssertTrue(saved, e.why ?? type)
            let last = await fake.hostCalls.last
            XCTAssertEqual(last?.method, "routine.create")
            // One start alone: no schedule goes with it.
            XCTAssertEqual(last?.params, #"{"bot":"alpha","instructions":"Tell me.","name":"Mail","thread":"fork","trigger":"# + sent + "}")
            XCTAssertEqual(m.routines?.last?.triggers.map(\.type), [type])
        }
    }

    func testAPageNeedsItsAddressAndGoingBackToATimeSendsTheTimeAlone() async {
        let fake = FakeEngineClient(scenario: .quiet), (_, e) = await fresh(fake)
        e.start(by: "page")
        XCTAssertFalse(e.canSave)
        e.values["url"] = "https://example.com"
        XCTAssertTrue(e.canSave)
        // Each kind keeps what was typed for it.
        e.start(by: "slack")
        XCTAssertEqual(e.values, [:])
        e.start(by: "page")
        XCTAssertEqual(e.values, ["url": "https://example.com"])
        e.start(by: RoutineEditModel.time)
        XCTAssertNil(e.trigger); XCTAssertTrue(e.canSave)
        let saved = await e.save()
        XCTAssertTrue(saved)
        let last = await fake.hostCalls.last
        XCTAssertEqual(last?.params, #"{"bot":"alpha","instructions":"Tell me.","name":"Mail","schedule":"0 9 * * *","thread":"fork"}"#)
    }

    func testAnOlderMossOffersATimeWithoutAWordAndTheRoutineIsMadeAsBefore() async {
        let fake = FakeEngineClient(scenario: .quiet)
        await fake.setKnowsStarts(false)
        let (_, e) = await fresh(fake)
        let asked = await fake.hostCalls.last?.method
        XCTAssertEqual(asked, "routine.starts")
        XCTAssertEqual(e.starts, []); XCTAssertNil(e.why); XCTAssertFalse(e.missing); XCTAssertTrue(e.canSave)
        let saved = await e.save()
        XCTAssertTrue(saved)
        let last = await fake.hostCalls.last
        XCTAssertEqual(last?.params, #"{"bot":"alpha","instructions":"Tell me.","name":"Mail","schedule":"0 9 * * *","thread":"fork"}"#)
    }

    func testAServiceThatIsntConnectedLeadsToItsPageAndTheFormGoesOnOnceItIs() async {
        let fake = FakeEngineClient(scenario: .quiet), (_, e) = await fresh(fake)
        XCTAssertEqual(e.starts.map(\.type), ["slack", "page", "webhook", "gmail", "calendar"], "what can be used now comes first")
        e.start(by: "gmail")
        XCTAssertEqual(e.connect, .init(plugin: "moss/google", name: "Google")); XCTAssertEqual(e.startsOn, "Studio"); XCTAssertFalse(e.canSave)
        let place = await e.connectPlace()
        XCTAssertEqual(place, SetUpPlace(plugin: "moss/google", there: nil))
        // One of the Mac's own apps is connected at the environment.
        e.start(by: "calendar")
        XCTAssertEqual(e.connect?.card, true)
        let none = await e.connectPlace()
        XCTAssertNil(none)
        e.start(by: "gmail")
        await fake.connectService("moss/google")
        await e.look()
        XCTAssertNil(e.connect); XCTAssertEqual(e.name, "Mail"); XCTAssertEqual(e.instructions, "Tell me."); XCTAssertEqual(e.kind, "gmail"); XCTAssertTrue(e.canSave)
    }

    func testWhatTheEngineRefusesStandsAtTheFormWhichStaysAsItWasTyped() async {
        let fake = FakeEngineClient(scenario: .quiet)
        await fake.connectService("moss/google")
        let (m, e) = await fresh(fake)
        e.start(by: "gmail"); e.values["every"] = "1m"
        let saved = await e.save()
        XCTAssertFalse(saved)
        XCTAssertEqual(e.why, "MOSS looks every 10 minutes at the closest"); XCTAssertEqual(e.values["every"], "1m"); XCTAssertEqual(e.name, "Mail"); XCTAssertTrue(e.canSave); XCTAssertNil(m.notMade)
        // Closed while it is checked: the bot's card says it, until the next form.
        await fake.holdChecks(true)
        let save = Task { await e.save() }
        while !e.checking { await Task.yield() }
        XCTAssertFalse(e.canSave, "it is sent once")
        e.close()
        XCTAssertNil(m.busy)
        await fake.holdChecks(false)
        let closes = await save.value
        XCTAssertFalse(closes)
        XCTAssertEqual(m.notMade, "Mail: MOSS looks every 10 minutes at the closest"); XCTAssertEqual(m.routines?.count, 2)
        let next = RoutineEditModel(newIn: m)
        await next.load()
        XCTAssertNil(m.notMade)
    }

    func testTheBotsSignInIsASwitchInANewOneAndInOneThatIsThere() async throws {
        let fake = FakeEngineClient(scenario: .quiet)
        for on in [true, false] {
            let (_, e) = await fresh(fake)
            e.name = on ? "With" : "Without"
            e.start(by: "page"); e.values["url"] = "https://example.com"
            XCTAssertEqual(e.trigger?.form.first { $0.only != nil }?.key, "browser")
            e.values["browser"] = "bot"
            if !on { e.values["browser"] = "" }
            let saved = await e.save()
            XCTAssertTrue(saved)
            let last = await fake.hostCalls.last?.params ?? ""
            XCTAssertEqual(last.contains(#""browser":"bot""#), on); XCTAssertEqual(last.contains("browser"), on)
        }
        let m = await loaded(fake)
        for (name, had, next) in [("With", "bot", ""), ("Without", nil, "bot")] as [(String, String?, String)] {
            let e = RoutineEditModel(m.routines!.first { $0.name == name }!, in: m)
            await e.load()
            XCTAssertEqual(e.values["browser"], had); XCTAssertFalse(e.canSave)
            e.values["browser"] = next
            XCTAssertEqual(e.patch, RoutinePatch(trigger: .init(type: "page", fields: ["browser": next])))
            let saved = await e.save()
            XCTAssertTrue(saved)
        }
        // An older environment says nothing of a switch: a field to write in, as before.
        let old = Data(#"{"type":"page","title":"When a web page changes","fields":{},"form":[{"key":"browser","title":"Use the bot’s sign-in (bot)","example":"bot","max":3}]}"#.utf8)
        XCTAssertNil(try JSONDecoder().decode(RoutineTrigger.self, from: old).form[0].only)
    }

    func testARoutineWhoseServiceIsntConnectedSaysSoOnItsBotsEnvironmentAlone() async throws {
        let read = #"{"computer":"Studio","starts":[{"type":"slack","title":"When a Slack message comes","form":[],"connect":{"plugin":"moss/slack","name":"Slack"}},{"type":"odd"},{"type":"webhook","title":"Web address","form":[]}]}"#
        let got = try HostRequest<RoutineStarts>.routineStarts(bot: "alpha").answer(read, visible: { $0 })
        XCTAssertEqual(got.starts.map(\.type), ["slack", "webhook"], "one this app can't read is left out")
        let fake = FakeEngineClient(scenario: .quiet), m = await loaded(fake)
        for (computer, said) in [("Studio", "Google"), ("Attic", nil), (nil, "Google")] as [(String?, String?)] {
            let e = RoutineEditModel(PhoneRoutine(id: "r", bot: "alpha", name: "Post", state: "active", triggers: [.init(summary: "When a mail comes", type: "gmail")], computer: computer), in: m)
            await e.look()
            XCTAssertEqual(e.connect?.name, said)
        }
    }

    func testEveryKindAndFieldIsSaidInJapaneseWithTheDesktopsWords() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<7 { root = root.deletingLastPathComponent() }
        let words = try DesktopWords(root: root)
        try words.check("moss.bots.routine.starts", "What starts it")
        try words.check("moss.bots.routine.unavailable", "This trigger is no longer available here.")
        try words.check("moss.bots.trigger.page.browser", "Use the bot’s sign-in")
        try words.check("moss.bots.trigger.page.browserOlder", "Use the bot’s sign-in (bot)")
        let store = try XCTUnwrap(UserDefaults(suiteName: "routine-starts-words"))
        defer { store.removePersistentDomain(forName: "routine-starts-words") }
        let ja = PhoneWords(defaults: store)
        ja.choose("ja")
        for word in SampleData.starts.flatMap({ [$0.title] + $0.form.map(\.title) }) { XCTAssertNotEqual(ja.text(word), word, "not said in Japanese") }
        XCTAssertEqual(ja.text("Connect {0} on {1} to use this.", ["Google", "Studio"]), "利用するには、環境「Studio」でGoogleに接続してください。")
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
