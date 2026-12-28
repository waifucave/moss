package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.HostCalls
import com.waifucave.moss.phone.model.RoutinePatch
import com.waifucave.moss.phone.model.RoutineSchedule
import com.waifucave.moss.phone.model.RoutineThread
import com.waifucave.moss.phone.ui.RoutineKind
import com.waifucave.moss.phone.ui.builtLine
import com.waifucave.moss.phone.ui.routineCards
import com.waifucave.moss.phone.vm.RoutineEditModel
import com.waifucave.moss.phone.vm.RoutinesModel
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.Locale

/** A bot's routines on the phone: read, run, paused and edited by the engine's own calls. The iPhone's `RoutineTests` has the same rows. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RoutineTest {
    private val bot = SampleData.bots.first { it.id == "alpha" }
    private suspend fun loaded(fake: FakeEngineClient) = RoutinesModel(bot, fake).also { it.load() }

    @Test fun aScheduleIsReadInWordsAndWrittenBackAsTheSameLine() {
        for ((line, words) in listOf("every 6h" to "Every 6 hours", "every 1h" to "Every hour", "every 15m" to "Every 15 minutes", "every 1d" to "Every day",
            "0 9 * * *" to "Every day at 09:00", "30 16 * * 1-5" to "Weekdays at 16:30", "0 8 * * 0,6" to "Weekends at 08:00", "5 7 * * 1,3" to "Mon, Wed at 07:05")) {
            val s = RoutineSchedule.of(line)
            assertEquals(line, words, s.words(Locale.UK))
            assertEquals(line, s, RoutineSchedule.of(s.spec))
            assertTrue(s.complete)
        }
        // Any other line is shown and kept as it is written.
        for (line in listOf("*/15 * * * *", "0 9 1 * *", "every 30s", "0 9 * * 1-5/2", "Fridays at four", "0 9 * *", "61 9 * * *")) {
            val s = RoutineSchedule.of(line)
            assertEquals(RoutineSchedule.Written(line), s); assertEquals(line, s.words()); assertEquals(line, s.spec)
        }
        assertEquals("7 is Sunday too", RoutineSchedule.At(9, 0, setOf(0)), RoutineSchedule.of("0 9 * * 7"))
        assertFalse(RoutineSchedule.At(9, 0, emptySet()).complete)
    }

    @Test fun oneThatRunsOnceIsItsMomentInWordsAndBack() {
        val line = "at 2026-12-27T08:00:00Z"
        val s = RoutineSchedule.of(line)
        assertEquals(RoutineSchedule.Once(1_798_358_400_000), s)
        assertEquals(line, s.spec)
        assertEquals(s, RoutineSchedule.of("at 2026-12-27T08:00:00.000Z"))
        assertTrue(s.words(Locale.UK).startsWith("Once, "))
        assertEquals(RoutineSchedule.Written("at noon"), RoutineSchedule.of("at noon"))
        assertFalse(RoutineSchedule.Once(0).complete)
    }

    @Test fun aRemovedOneIsGone() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val m = loaded(fake)
        m.remove(m.routines!![1])
        assertEquals(listOf("morning"), m.routines!!.map { it.id })
        assertEquals("routine.remove", fake.hostCalls.last().first)
    }

    @Test fun oneMadeByHandIsKeptWhole() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val m = loaded(fake)
        val e = RoutineEditModel.newIn(m).also { it.load() }
        assertTrue(e.isNew); assertFalse("a name and what it does are missing", e.canSave)
        assertEquals("every day at nine to begin with", RoutineSchedule.At(9, 0, RoutineSchedule.EVERY_DAY), e.schedule)
        e.name = "Evening walk "; e.instructions = "Say when the rain stops."; e.days = RoutineSchedule.WEEKDAYS; e.hour = 18
        assertTrue(e.canSave)
        assertTrue(e.save())
        assertEquals("routine.create", fake.hostCalls.last().first)
        val made = m.routines!!.last()
        assertEquals(listOf("Evening walk", "0 18 * * 1-5", "active", "alpha"), listOf(made.name, made.schedule, made.state, made.bot))
        // One that doesn't read says so, and what was written stays.
        val bad = RoutineEditModel.newIn(m).also { it.load(); it.name = "x"; it.instructions = "y"; it.form = RoutineEditModel.Form.written; it.line = "whenever" }
        assertFalse(bad.save())
        assertEquals("the schedule \u201Cwhenever\u201D doesn't read" to "x", bad.why to bad.name)
        // An older MOSS doesn't make one from here.
        val old = RoutineEditModel.newIn(loaded(fake.also { it.offersHostPages = false })).also { it.load(); it.name = "x"; it.instructions = "y" }
        assertFalse(old.save())
        assertEquals("Update MOSS on ${bot.computer} to make a routine here. Until then, ask Alpha.", old.why)
    }

    @Test fun everyBotHasItsCardAndTheTabsAndTheSearchNarrowThem() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val models = listOf("luna", "alpha", "pip").map { id -> RoutinesModel(SampleData.bots.first { it.id == id }, fake).also { it.load() } }
        fun cards(kind: RoutineKind, words: String = "") = routineCards(models, kind, words).map { (m, rows) -> m.bot.id to rows.map { it.id } }
        assertEquals("one without any has its card too", listOf("luna" to listOf("receipts", "statement"), "alpha" to listOf("morning", "week"), "pip" to emptyList()), cards(RoutineKind.All))
        assertEquals(listOf("alpha" to listOf("week")), cards(RoutineKind.Paused))
        assertEquals("a bot's name finds all of its own", listOf("luna" to listOf("receipts", "statement")), cards(RoutineKind.All, "lun"))
        assertEquals("when it runs is found too", listOf("luna" to listOf("statement")), cards(RoutineKind.All, "Mon"))
    }

    @Test fun anEnvironmentThatIsOffIsNamedUnderTheList() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        assertNull(loaded(fake).away)
        fake.routinesAway = listOf("Laptop")
        assertEquals("Laptop is off. Its routines aren’t shown here.", loaded(fake).away)
        fake.routinesAway = listOf("Laptop", "Server")
        assertEquals("Laptop and Server are off. Their routines aren’t shown here.", loaded(fake).away)
    }

    @Test fun runPauseAndResumeAreTheEnginesOwnCalls() = runTest {
        val m = loaded(FakeEngineClient(Scenario.quiet))
        assertEquals(listOf("Morning brief", "Weekly review"), m.routines!!.map { it.name })
        m.run(m.routines!![0])
        assertEquals("Running now. Alpha tells you when it's done.", m.notes["morning"])
        m.pause(m.routines!![0], true)
        assertEquals("paused", m.routines!![0].state); assertNull(m.notes["morning"])
        m.pause(m.routines!![0], false)
        assertEquals("active", m.routines!![0].state)
        // The engine's own words where it refuses.
        m.run(m.routines!![1])
        assertEquals("the routine is paused", m.notes["week"])
    }

    @Test fun onlyWhatWasChangedIsSent() = runTest {
        val m = loaded(FakeEngineClient(Scenario.quiet))
        val e = RoutineEditModel(m.routines!![0], m).also { it.load() }
        val said = "Read my calendar and the unread mail.\nWrite five lines: what is due today and what can wait."
        assertEquals(said, e.instructions)
        assertEquals(RoutineSchedule.At(9, 0, RoutineSchedule.WEEKDAYS), e.schedule)
        assertFalse("nothing is changed", e.canSave)
        e.form = RoutineEditModel.Form.every; e.count = 2; e.unit = RoutineSchedule.Unit.hours
        e.instructions += "\nBe brief."
        assertEquals(RoutinePatch(schedule = "every 2h", instructions = "$said\nBe brief."), e.patch)
        assertTrue(e.save())
        assertEquals("every 2h", m.routines!![0].schedule)
    }

    @Test fun whereItRunsIsChosenAndOnlyTheChoiceIsSent() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val m = loaded(fake)
        val e = RoutineEditModel(m.routines!![0], m).also { it.load() }
        assertEquals(RoutineThread.fork, e.thread)
        e.thread = RoutineThread.main
        assertEquals(RoutinePatch(thread = RoutineThread.main), e.patch)
        assertEquals("""{"thread":"main"}""", e.patch.json.toString())
        assertTrue(e.save())
        assertEquals(RoutineThread.main, m.routines!![0].thread)
        // A new one runs on the side with what the chat says, until another is chosen.
        val made = RoutineEditModel.newIn(m).also { it.load(); it.name = "Tide"; it.instructions = "Say when it turns." }
        assertEquals(RoutineThread.fork, made.thread)
        made.thread = RoutineThread.new
        assertTrue(made.save())
        assertEquals(RoutineThread.new, m.routines!!.last().thread)
    }

    /** Nobody paused it: it says why it didn't run, has nothing to resume, and runs again at a new time. */
    @Test fun oneThatDidntRunSaysWhyAndIsOnAgainAtANewTime() = runTest {
        val juniper = SampleData.bots.first { it.id == "juniper" }
        val m = RoutinesModel(juniper, FakeEngineClient(Scenario.quiet)).also { it.load() }
        val passport = m.routines!!.first { it.id == "passport" }
        assertTrue(passport.didntRun)
        assertEquals("It didn't run: its environment was asleep. Its bot is told as soon as it can work.", passport.pausedWhy)
        assertEquals(RoutineKind.Done, RoutineKind.of(passport))
        val e = RoutineEditModel(passport, m).also { it.load() }
        assertEquals(RoutineEditModel.Form.once, e.form)
        e.moment = System.currentTimeMillis() / 60_000 * 60_000 + 86_400_000
        assertTrue(e.save())
        val now = m.routines!!.first { it.id == "passport" }
        assertFalse(now.didntRun); assertEquals("active", now.state)
        // Every other one that is paused was paused by somebody.
        assertEquals(RoutineKind.Paused, RoutineKind.of(m.routines!!.first { it.id == "visa" }))
    }

    @Test fun aTimeInAnotherZoneSaysWhichUntilAnotherIsChosen() = runTest {
        val m = RoutinesModel(SampleData.bots.first { it.id == "juniper" }, FakeEngineClient(Scenario.quiet)).also { it.load() }
        val fares = m.routines!!.first { it.id == "fares" }
        assertEquals("New York time", fares.zoneWords)
        assertNull("every so often is the same everywhere", fares.copy(schedule = "every 6h").zoneWords)
        assertNull("one moment is one moment", fares.copy(once = true).zoneWords)
        val e = RoutineEditModel(fares, m).also { it.load() }
        assertEquals("New York time", e.zoneWords)
        e.hour = 10
        assertNull(e.zoneWords)
    }

    /** An environment from before 2026-12-27 still names a model on a routine: it reads as any other, and an edit sends nothing about it. */
    @Test fun aModelAnOlderEnvironmentNamesIsPassedOver() {
        val old = """{"routine":{"id":"r_old","bot":"alpha","name":"Brief","state":"active","triggers":[{"type":"schedule","summary":"every 6h"}],"model":"openai/gpt-6.2-sol","effort":"high"}}"""
        val routine = HostCalls.editRoutine("r_old", "alpha", RoutinePatch(paused = false)).answer(old) { it }
        assertEquals(listOf("Brief", "every 6h"), listOf(routine.name, routine.schedule))
        val e = RoutineEditModel(routine, RoutinesModel(bot, FakeEngineClient(Scenario.quiet)))
        assertTrue(e.patch.isEmpty)
        assertNull("it has no choice of where it runs", e.thread)
    }

    @Test fun aRefusedEditKeepsWhatWasTypedAndSaysWhy() = runTest {
        val m = loaded(FakeEngineClient(Scenario.quiet))
        val e = RoutineEditModel(m.routines!![0], m).also { it.load() }
        e.form = RoutineEditModel.Form.written; e.line = "whenever"
        assertFalse(e.save())
        assertEquals("the schedule \u201Cwhenever\u201D doesn't read", e.why); assertEquals("whenever", e.line)
        assertEquals("0 9 * * 1-5", m.routines!![0].schedule)
    }

    /** Tansy's, which a Slack message starts. */
    private suspend fun waiting(fake: FakeEngineClient, id: String = "anna"): Pair<RoutinesModel, RoutineEditModel> {
        val m = RoutinesModel(SampleData.bots.first { it.id == "tansy" }, fake).also { it.load() }
        return m to RoutineEditModel(m.routines!!.first { it.id == id }, m).also { it.load() }
    }

    @Test fun whatAMessageStartsIsChangedInItsPluginsFieldsAndOnlyTheChangeIsSent() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val (m, e) = waiting(fake)
        assertEquals("When a Slack message comes", e.trigger?.title)
        assertEquals(listOf("in", "from", "words", "every"), e.trigger?.form?.map { it.key })
        assertEquals("whom it waits for by name, not by the id", mapOf("in" to "Anna Example"), e.values)
        assertTrue("how it works now, in the plugin's words", e.trigger!!.note!!.startsWith("MOSS looks by itself."))
        assertFalse("nothing is changed", e.canSave)
        e.values = e.values + ("from" to "  ")
        assertFalse("an empty field that was empty is no change", e.canSave)
        e.values = e.values + ("words" to " parcel ")
        assertEquals(RoutinePatch(trigger = RoutinePatch.Trigger("slack", mapOf("words" to "parcel"))), e.patch)
        assertEquals("{\"trigger\":{\"type\":\"slack\",\"fields\":{\"words\":\"parcel\"}}}", e.patch.json.toString())
        assertTrue(e.save())
        assertEquals(listOf("When Anna Example writes to you in Slack (\u201Cparcel\u201D), looked at every 15 minutes"), m.routines!!.first { it.id == "anna" }.whens)
        // One that is taken out goes as an empty one; one the plugin needs can't be.
        val (_, again) = waiting(fake)
        assertEquals("parcel", again.values["words"])
        again.values = again.values + ("words" to "")
        assertEquals(mapOf("words" to ""), again.patch.trigger?.fields)
        again.values = again.values + ("in" to "")
        assertFalse(again.canSave)
    }

    @Test fun aNameThatIsWrittenGoesAsItIsAndComesBackAsWhomItMeant() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val (_, e) = waiting(fake)
        e.values = e.values + ("in" to "Ben Sample")
        assertEquals(RoutinePatch(trigger = RoutinePatch.Trigger("slack", mapOf("in" to "Ben Sample"))), e.patch)
        assertTrue(e.save())
        val (_, again) = waiting(fake)
        assertEquals("U0BEN000002", again.trigger?.fields?.get("in")); assertEquals("Ben Sample", again.values["in"])
        assertFalse(again.canSave)
        // An older environment names nobody: the id, as it was.
        val old = com.waifucave.moss.phone.model.RoutineTrigger.of(org.json.JSONObject("""{"type":"slack","title":"When a Slack message comes","fields":{"in":"U0ANNA00001"},"form":[{"key":"in","title":"Channel or person"}]}"""))
        assertEquals(mapOf("in" to "U0ANNA00001"), old?.shown)
        assertNull(old?.note)
    }

    @Test fun whatACallStartsShowsItsAddressOrThatThereIsNone() = runTest {
        val m = RoutinesModel(SampleData.bots.first { it.id == "ember" }, FakeEngineClient(Scenario.quiet)).also { it.load() }
        suspend fun open(id: String) = RoutineEditModel(m.routines!!.first { it.id == id }, m).also { it.load() }
        val orders = open("orders")
        assertEquals("https://hooks.example.com/t0sample/orders", orders.webhook?.url)
        assertFalse("there is nothing to save", orders.canSave)
        assertFalse("never written out with the rest", "example.com" in orders.webhook.toString())
        val door = open("door")
        assertNotNull(door.webhook); assertNull(door.webhook?.url)
        // An older environment says nothing of it.
        assertNull(HostCalls.routine("r", "ember").answer("""{"routine":{"id":"r","bot":"ember","name":"Old","state":"active","triggers":[{"type":"webhook","summary":"a webhook URL"}]},"instructions":"Look."}""") { it }.webhook)
    }

    @Test fun aPluginsRefusalIsShownInItsWordsAndWhatWasTypedStays() = runTest {
        val (m, e) = waiting(FakeEngineClient(Scenario.quiet))
        e.values = e.values + ("in" to "Anna")
        assertFalse(e.save())
        assertTrue(e.why, e.why!!.startsWith("Slack finds several for \u201CAnna\u201D: Anna Example (U0ANNA00001), Anna Sample"))
        assertEquals("Anna", e.values["in"]); assertFalse(e.checking)
        assertNull(m.notes["anna"])
    }

    @Test fun aChangeThatIsStillCheckedSaysSoAndItsFormCanBeClosed() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        for ((typed, note) in listOf("C0GENERAL01" to null, "Clara" to "neither a person nor a channel called")) {
            val (m, e) = waiting(fake)
            e.values = e.values + ("in" to typed)
            val held = kotlinx.coroutines.CompletableDeferred<Unit>().also { fake.checksHeld = it }
            val save = async { e.save() }
            testScheduler.runCurrent()
            assertTrue(e.checking); assertFalse("it is sent once", e.canSave)
            e.close()
            assertEquals("Checking the change.", m.notes["anna"]); assertEquals("anna", m.busy)
            held.complete(Unit)
            assertFalse("the form is gone already", save.await())
            assertNull(m.busy)
            // What came of it stands beside the routine.
            if (note == null) assertNull(m.notes["anna"]) else assertTrue(m.notes["anna"], note in m.notes["anna"]!!)
        }
    }

    @Test fun anEnvironmentWithoutTheFieldShowsWhatStartsItAndANewOneOffersNone() = runTest {
        val (m, e) = waiting(FakeEngineClient(Scenario.quiet), "tickets")
        assertNull(e.trigger); assertNull(e.routine.schedule)
        assertEquals(listOf("When example.com/tickets changes, looked at every 15 minutes"), e.routine.whens)
        e.name = "Tickets"
        assertEquals(RoutinePatch(name = "Tickets"), e.patch)
        assertNull(RoutineEditModel.newIn(m).also { it.load() }.trigger)
        // One in a form this app doesn't read is as one that isn't there.
        val odd = """{"routine":{"id":"r","bot":"alpha","name":"Odd","state":"active","triggers":[{"type":"slack","summary":"When a message comes"}]},"instructions":"Look.","trigger":{"type":"slack","form":"?"}}"""
        val got = HostCalls.routine("r", "alpha").answer(odd) { it }
        assertNull(got.trigger); assertEquals("Look.", got.instructions)
    }

    @Test fun anOlderEnvironmentIsAskedThroughTheBot() = runTest {
        val fake = FakeEngineClient(Scenario.quiet).also { it.offersHostPages = false }
        val m = loaded(fake)
        m.pause(m.routines!![0], true)
        assertTrue(m.asks)
        assertEquals("Update MOSS on ${bot.computer} to do this here. Until then, ask Alpha.", m.notes["morning"])
        assertTrue(m.ask(m.routines!![0], "pause"))
        assertEquals("Please pause the routine named \"Morning brief\".", fake.sent.last().second)
    }

    @Test fun settingsSaysWhenTheAppWasBuiltAndFromWhichCommit() {
        assertTrue(builtLine(1_797_987_249, "83e38dfb")!!.endsWith(" \u00B7 83e38dfb"))
        assertEquals("83e38dfb", builtLine(null, "83e38dfb"))
        assertNull(builtLine(null, ""))
    }
}
