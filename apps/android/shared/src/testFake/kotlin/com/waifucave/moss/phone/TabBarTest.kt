package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.client.manySessions
import com.waifucave.moss.phone.client.tabBarSessions
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.CodeDest
import com.waifucave.moss.phone.ui.selectOnBar
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** MOSS Code's tab bar, as the iPhone's `TabBarTests` pin it: against the fake client, case for case. */
class TabBarTest {
    private fun row(id: String, computer: String = "Studio", running: Boolean = false, started: Long = 1_000, archived: Boolean? = null, bot: String? = null, parent: String? = null, title: String? = id) =
        SessionRow(id, computer = computer, title = title, status = if (running) SessionStatus.prompting else SessionStatus.idle, startedAt = started, updatedAt = started,
            root = "home/$computer/proj", archived = archived, bot = bot, parent = parent)

    private class Rig(val fake: FakeEngineClient, val list: SessionsListModel, val bar: TabBarModel, val store: MemoryBarStore)

    private fun TestScope.rig(scenario: Scenario = Scenario.tabBar, rows: List<SessionRow>? = null, store: MemoryBarStore = MemoryBarStore(), computer: String = SampleData.computerName,
                              client: (FakeEngineClient) -> EngineClient = { it }): Rig {
        val fake = FakeEngineClient(scenario)
        rows?.let { fake.setSessions(it) }
        val list = SessionsListModel(client(fake))
        val bar = TabBarModel(client(fake), list, store, computer, backgroundScope)
        bar.start()
        settle()
        return Rig(fake, list, bar, store)
    }

    /** Runs what is ready now, background work included (`advanceUntilIdle` leaves a background scope's tasks alone). */
    private fun TestScope.settle() { testScheduler.runCurrent(); testScheduler.runCurrent() }

    private fun ids(bar: TabBarModel) = bar.items.map { it.id }

    // The bar: four running, then his own

    @Test fun untilTheFirstEditTheBarShowsTheFourWithTheLatestActivity() = runTest {
        val r = rig(rows = (1..6).map { row("r$it", started = it * 100L) } + row("arch", started = 9_000, archived = true) +
            row("bot", started = 9_000, bot = "luna") + row("kid", started = 9_000, parent = "r1"))
        assertEquals(listOf("r6", "r5", "r4", "r3"), ids(r.bar))
        assertFalse(r.bar.edited)
        // A session with newer activity joins at the front; the oldest leaves.
        r.fake.changeSession(row("r1", started = 5_000))
        settle()
        assertEquals(listOf("r1", "r6", "r5", "r4"), ids(r.bar))
    }

    @Test fun theBarNeverHoldsMoreThanFourSessions() = runTest {
        val store = MemoryBarStore()
        val rows = (1..20).map { row("s$it", started = it * 100L) }
        val r = rig(rows = rows, store = store)
        assertEquals(listOf("s20", "s19", "s18", "s17"), ids(r.bar))
        assertTrue(r.bar.isFull)
        // A fifth is refused.
        r.bar.add("s10")
        assertEquals(listOf("s20", "s19", "s18", "s17"), ids(r.bar))
        assertFalse(r.bar.isOnBar("s10"))
        assertEquals("The bar holds 4 sessions. Remove one to add another.", TabBarModel.FULL_LINE)
        // Room again: added at the end, his own list from then on, kept per computer.
        r.bar.remove("s19")
        r.bar.add("s10")
        assertTrue(r.bar.edited)
        assertEquals(listOf("s20", "s18", "s17", "s10"), ids(r.bar))
        assertEquals(listOf("s20", "s18", "s17", "s10"), store.lists[SampleData.computerName])
        r.bar.computer = "Laptop"
        assertFalse(r.bar.edited)
        r.bar.computer = SampleData.computerName
        assertEquals(listOf("s20", "s18", "s17", "s10"), ids(r.bar))
        // A longer list kept from before shows its first four and is not rewritten.
        val long = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("s1", "s2", "s3", "s4", "s5", "s6")))
        val k = rig(rows = rows, store = long)
        assertEquals(listOf("s1", "s2", "s3", "s4"), ids(k.bar))
        assertEquals(listOf("s1", "s2", "s3", "s4", "s5", "s6"), long.lists[SampleData.computerName])
        assertEquals(4, TabBarModel.MAX_ITEMS)
    }

    @Test fun addRemoveAndMoveChangeTheBarAndEachFirstEditMakesItHisOwn() = runTest {
        val r = rig()
        assertEquals(listOf("c1", "c2", "c3", "c4"), ids(r.bar))
        r.bar.move("c1", 1)
        assertEquals(listOf("c2", "c1", "c3", "c4"), ids(r.bar))
        assertTrue(r.bar.edited)
        assertFalse(r.bar.canMove("c2", -1))
        assertFalse(r.bar.canMove("c4", 1))
        r.bar.remove("c3")
        assertEquals(listOf("c2", "c1", "c4"), ids(r.bar))
        r.bar.add("c5")
        assertEquals(listOf("c2", "c1", "c4", "c5"), ids(r.bar))
        r.bar.moveTo(3, 0)
        assertEquals(listOf("c5", "c2", "c1", "c4"), ids(r.bar))
        r.bar.removeAt(0)
        assertEquals(listOf("c2", "c1", "c4"), ids(r.bar))
        assertEquals(listOf("c2", "c1", "c4"), r.store.lists[SampleData.computerName])
    }

    @Test fun reorderingKeepsAnIdThatIsNotShownNowWhereItWas() = runTest {
        // `x` is archived at the moment: the bar does not show it, but the person's list still holds it between a and b.
        val store = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("a", "x", "b", "c")))
        val r = rig(rows = listOf(row("a"), row("x", archived = true), row("b"), row("c")), store = store)
        assertEquals(listOf("a", "b", "c"), ids(r.bar))
        r.bar.move("b", -1)
        assertEquals(listOf("b", "a", "c"), ids(r.bar))
        assertEquals(listOf("b", "x", "a", "c"), store.lists[SampleData.computerName])
        r.bar.remove("c")
        assertEquals(listOf("b", "x", "a"), store.lists[SampleData.computerName])
        r.bar.add("c")
        assertEquals(listOf("b", "x", "a", "c"), store.lists[SampleData.computerName])
        // When the session comes back it is where it was.
        r.fake.changeSession(row("x"))
        settle()
        assertEquals(listOf("b", "x", "a", "c"), ids(r.bar))
    }

    @Test fun placeKeepsWhatIsNotShownWhereItWas() {
        assertEquals(listOf("b", "x", "a", "c"), TabBarModel.place(listOf("a", "x", "b", "c"), listOf("b", "a", "c")))
        assertEquals(listOf("x", "b", "a"), TabBarModel.place(listOf("x", "a", "b"), listOf("b", "a")))
    }

    @Test fun removingKeepsTheRelativeOrderOfWhatIsNotShown() = runTest {
        val store = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("a", "x", "b", "c")))
        val r = rig(rows = listOf(row("a"), row("x", archived = true), row("b"), row("c")), store = store)
        r.bar.remove("a")
        assertEquals(listOf("x", "b", "c"), store.lists[SampleData.computerName])
    }

    @Test fun aDeletedSessionDropsOutOfHisBarButNeverWhileTheListIsNotRead() = runTest {
        val store = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("c1", "gone", "c2")))
        val r = rig(store = store)
        assertEquals(listOf("c1", "c2"), ids(r.bar))
        assertEquals(listOf("c1", "c2"), store.lists[SampleData.computerName])
        // The list could not be read: nothing is dropped.
        val store2 = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("c1", "gone")))
        val fake = FakeEngineClient(Scenario.tabBar)
        fake.failNext = Exception("down")
        val list = SessionsListModel(fake)
        val bar = TabBarModel(fake, list, store2, SampleData.computerName, backgroundScope)
        bar.start(); settle()
        assertTrue(list.loadFailed)
        assertEquals(listOf("c1", "gone"), store2.lists[SampleData.computerName])
    }

    @Test fun finishingABackGestureNeverPopsAReplacementOrANewScreen() {
        val stack = mutableListOf<CodeDest>(CodeDest.Home, CodeDest.Session(SampleData.tabBarSessions.first()))
        val start = stack.toList()
        selectOnBar(stack, SampleData.tabBarSessions[1])
        com.waifucave.moss.phone.ui.finishBack(stack, start)
        assertEquals(CodeDest.Session(SampleData.tabBarSessions[1]), stack.last())
        val second = stack.toList()
        stack.add(CodeDest.Settings)
        com.waifucave.moss.phone.ui.finishBack(stack, second)
        assertEquals(CodeDest.Settings, stack.last())
        com.waifucave.moss.phone.ui.finishBack(stack, stack.toList())
        assertEquals(second, stack)
    }

    @Test fun aTapSwitchesTheShownSessionWithoutStacking() {
        val stack = mutableListOf<CodeDest>(CodeDest.Home)
        val c1 = SampleData.tabBarSessions[0]; val c2 = SampleData.tabBarSessions[1]
        selectOnBar(stack, c1)
        assertEquals(listOf(CodeDest.Home, CodeDest.Session(c1)), stack)
        selectOnBar(stack, c2)
        assertEquals(listOf(CodeDest.Home, CodeDest.Session(c2)), stack)
        selectOnBar(stack, c2)
        assertEquals(2, stack.size)
        // From the Browser (or any other screen) a tap opens the session over it.
        val other = mutableListOf<CodeDest>(CodeDest.Home, CodeDest.Settings)
        selectOnBar(other, c1)
        assertEquals(3, other.size)
    }

    @Test fun theSlotsAreAQuarterAndPastFourAFourAndAHalf() {
        assertEquals(100f, TabBarModel.slotWidth(2, 400f), 0.01f)
        assertEquals(100f, TabBarModel.slotWidth(4, 400f), 0.01f)
        assertEquals(400f / 4.5f, TabBarModel.slotWidth(5, 400f), 0.01f)
        assertEquals(400f / 4.5f, TabBarModel.slotWidth(16, 400f), 0.01f)
    }

    // The picker: hundreds of sessions

    @Test fun thePickerFindsASessionAmong300AcrossThreeComputersAndSectionsByComputerRunningFirst() = runTest {
        val computers = listOf("Studio", "Laptop", "Mac mini")
        // Five run (p7 to p11): his bar holds four of them, so p7 (on Laptop) is the one running session the picker offers.
        val rows = (1..300).map { i -> row("p$i", computer = computers[i % 3], running = i in 7..11, started = i * 10L, title = if (i == 123) "Fix the pairing flake" else "Session $i") }
        val r = rig(rows = rows, store = MemoryBarStore(mutableMapOf(SampleData.computerName to listOf("p11", "p10", "p9", "p8"))))
        assertEquals(listOf("p11", "p10", "p9", "p8"), ids(r.bar))
        val all = r.bar.pickerSections("")
        assertEquals(setOf("Studio", "Laptop", "Mac mini"), all.map { it.computer }.toSet())
        assertEquals(296, all.sumOf { it.rows.size })
        assertEquals("Laptop", all.first().computer)
        assertEquals("p7", all.first().rows.first().id)
        val hit = r.bar.pickerSections("pairing flake")
        assertEquals(listOf("p123"), hit.flatMap { it.rows }.map { it.id })
        assertEquals("Studio", hit.single().computer)
        assertTrue(r.bar.pickerSections("no such words").isEmpty())
        // What is added is not offered again (with room on the bar: one taken off first).
        r.bar.remove("p8")
        r.bar.add("p1")
        assertTrue(r.bar.pickerSections("").flatMap { it.rows }.none { it.id == "p1" })
        assertEquals(296, r.bar.pickerSections("").sumOf { it.rows.size })
    }

    // Conversations kept followed

    @Test fun aLiveAnswerWhileTheBarOpensIsNotReplacedByAnOlderPage() = runTest {
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        val r = rig(client = { fake ->
            object : EngineClient by fake {
                override suspend fun history(session: String, before: Long?, limit: Int): com.waifucave.moss.phone.client.MessagePage {
                    val page = fake.history(session, before, limit)
                    if (session == "c1") gate.await()
                    return page
                }
            }
        })
        val slow = r.bar.conversation(SampleData.tabBarSessions.first())
        r.fake.inject("c1", "After the page", "live-1")
        r.fake.inject("c2", "Independent", "live-2")
        settle()
        assertEquals("Independent", r.bar.conversation(SampleData.tabBarSessions[1]).messages.last().text)
        gate.complete(Unit); settle()
        assertEquals("After the page", slow.messages.last().text)
        assertEquals(1, slow.messages.count { it.id == "live-1" })
        assertEquals(1, r.fake.historyCalls.count { it == "c1" })
    }

    @Test fun everyBarSessionIsReadOnceAndHearsEventsWhileAnotherIsShownAndSwitchingReadsNoHistory() = runTest {
        val r = rig()
        assertEquals(listOf("c1", "c2", "c3", "c4"), r.fake.historyCalls)
        r.bar.show("c2")
        settle()
        r.fake.inject("c3", "Found it.", "n1")
        settle()
        val c3 = r.bar.conversation(SampleData.tabBarSessions[2])
        assertEquals("Found it.", c3.messages.last().text)
        // Switching to it read nothing again, and the follow order holds all four.
        assertEquals(listOf("c1", "c2", "c3", "c4"), r.fake.historyCalls)
        assertEquals(4, r.fake.follow.size)
        // The same model each time: a screen shows it, it does not read it.
        assertSame(c3, r.bar.conversation(SampleData.tabBarSessions[2]))
        assertTrue(c3.ownerDriven)
    }

    @Test fun lettingGoOfAnItemFreesItsConversationButNotTheOneShown() = runTest {
        val r = rig()
        r.bar.show("c1")
        settle()
        r.bar.remove("c1")
        r.bar.remove("c2")
        assertFalse("c2 is let go", r.bar.hasConversation("c2"))
        assertTrue("c1 is on screen", r.bar.hasConversation("c1"))
        r.bar.show(null)
        settle()
        assertFalse(r.bar.hasConversation("c1"))
        assertTrue(r.bar.hasConversation("c3"))
        // The client was told which to keep and which to let go of: c1 and c2 are no longer followed, c3 and c4 stay.
        assertEquals(listOf("c3", "c4"), r.fake.kept.last())
        assertEquals(listOf("c2", "c1"), r.fake.stoppedFollowing)
        assertTrue("c3" in r.fake.follow && "c4" in r.fake.follow)
    }

    @Test fun aSessionOffTheBarIsKeptWhileItIsShown() = runTest {
        val r = rig()
        val c5 = SampleData.tabBarSessions[4]
        val m = r.bar.conversation(c5)
        r.bar.show("c5")
        settle()
        assertTrue(r.bar.hasConversation("c5"))
        assertTrue(m.messages.isNotEmpty())
        r.bar.show(null)
        assertFalse(r.bar.hasConversation("c5"))
    }

    @Test fun catchUpAfterAReturnToFrontReattachesEveryBarSessionFromItsLastSeqInOnePassAndReadsNoHistoryAgain() = runTest {
        val r = rig()
        r.fake.inject("c1", "one", "e1")            // heard: c1's seq is 1
        settle()
        r.fake.dropLink()                            // the app was put away
        r.fake.inject("c1", "two", "e2")
        r.fake.inject("c1", "three", "e3")
        r.fake.inject("c3", "four", "e4")
        settle()
        val c1 = r.bar.conversation(SampleData.tabBarSessions[0])
        assertEquals("one", c1.messages.last().text)
        r.bar.returnedToFront()
        settle()
        assertEquals(1, r.fake.attachPasses.size)
        assertEquals(listOf("c1" to 1L, "c2" to 0L, "c3" to 0L, "c4" to 0L), r.fake.attachPasses.single())
        assertEquals(listOf("one", "two", "three"), c1.messages.takeLast(3).map { it.text })
        assertEquals("four", r.bar.conversation(SampleData.tabBarSessions[2]).messages.last().text)
        assertEquals("no conversation was read twice", listOf("c1", "c2", "c3", "c4"), r.fake.historyCalls)
        assertEquals(ConnectionState.Connected, r.list.connection)
    }

    // Icons

    @Test fun tabsIgnoreOldPicksEvenAfterAnIconChangeFromElsewhere() = runTest {
        val r = rig()
        fun first() = r.bar.items.first { it.id == "c1" }
        assertEquals("claude-code", first().tabAgent)
        assertNull(r.bar.items.first { it.id == "c2" }.tabAgent)
        r.fake.setIconElsewhere("c1", "moon")
        settle()
        assertEquals("moon", first().row.icon)
        assertEquals("claude-code", first().tabAgent)
        assertTrue(r.fake.iconCalls.isEmpty())
    }

    @Test fun bothBuiltInsAndChatsKeepTheShardAndOtherAgentsUseTheChooser() {
        for (backend in listOf(null, "moss", "moss-code")) assertNull(BarItem(row("s").copy(backend = backend)).tabAgent)
        assertEquals("orchid", BarItem(row("s").copy(backend = "orchid")).tabAgent)
    }

    @Test fun theBadgeTracksWorkAndNeedsYouWins() {
        val session = row("s")
        assertEquals(TabStatus.running, BarItem(session.copy(status = SessionStatus.prompting)).tabStatus)
        assertNull(BarItem(session).tabStatus)
        assertEquals(TabStatus.failed, BarItem(session.copy(status = SessionStatus.failed)).tabStatus)
        assertEquals(TabStatus.needsYou, BarItem(session.copy(status = SessionStatus.failed, needsYou = NeedsYou(1, 0))).tabStatus)
    }

    @Test fun aTabOpenedAfterTheFeedStartedUsesItsSnapshot() = runTest {
        val r = rig(rows = listOf(row("one")), client = { fake ->
            object : EngineClient by fake {
                override fun sessionActivity() = listOf(BotActivity("one", BotMood.done, 4))
            }
        })
        assertEquals(TabStatus.done, r.bar.items.single().tabStatus)
        r.bar.apply(EngineEvent.Activity(BotActivity("one", BotMood.idle, 5), "sessions"))
        assertNull(r.bar.items.single().tabStatus)
    }

    @Test fun doneOnlyWhileTheSessionActivitySaysDone() = runTest {
        val r = rig(rows = listOf(row("one"), row("two")))
        fun state(id: String = "one") = r.bar.items.first { it.id == id }.tabStatus
        fun activity(mood: BotMood, since: Long) {
            r.bar.apply(EngineEvent.Activity(BotActivity("one", mood, since), "sessions"))
        }
        assertNull(state())
        r.bar.apply(EngineEvent.Activity(BotActivity("one", BotMood.done, 1)))
        assertNull(state())
        activity(BotMood.done, 2)
        assertEquals(TabStatus.done, state())
        assertNull(state("two"))
        activity(BotMood.idle, 3)
        assertNull(state())
        activity(BotMood.done, 2)
        assertNull("a late snapshot cannot bring back a cleared check", state())
    }

    @Test fun theSampleDataHasWhatThePicturesShow() {
        assertEquals(7, SampleData.tabBarSessions.size)
        assertEquals(60, SampleData.manySessions(60).size)
        assertEquals(setOf("Studio", "Laptop", "Mac mini"), SampleData.manySessions(60).map { it.computer }.toSet())
    }
}
