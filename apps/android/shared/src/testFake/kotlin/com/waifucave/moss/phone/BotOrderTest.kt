package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.RailPlaces
import com.waifucave.moss.phone.vm.BotRow
import com.waifucave.moss.phone.vm.BotsListModel
import com.waifucave.moss.phone.vm.MemoryPinStore
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** The person's order of their bots: the shared cases, how the phone and its environment agree on it, and where a held bot lands. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BotOrderTest {
    private fun JSONArray.strings() = List(length()) { getString(it) }
    private fun JSONObject.order() = BotOrder(getJSONArray("pinned").strings(), optJSONArray("others")?.strings())
    private fun JSONArray.each(act: (JSONObject) -> Unit) = repeat(length()) { act(getJSONObject(it)) }

    @Test fun theSharedCases() {
        val cases = JSONObject(File("../../../packages/protocol/test/bot-order-cases.json").readText())
        val bots = cases.getJSONArray("bots")
        val rows = List(bots.length()) { i ->
            val b = bots.getJSONObject(i); val id = b.getString("id")
            BotRow(Bot(id = id, name = b.getString("name"), mainSession = "s_$id"),
                if (b.has("lastAt")) BotSummary(id, BotSummary.Last("x", BotSummary.From.bot, b.getLong("lastAt")), false) else null, null)
        }
        cases.getJSONArray("arrange").each { c ->
            val got = c.getJSONObject("order").order().arrange(rows)
            assertEquals(c.getString("what"), c.getJSONArray("pinned").strings() to c.getJSONArray("others").strings(), got.pinned.map { it.id } to got.others.map { it.id })
        }
        cases.getJSONArray("place").each { c ->
            val to = c.getJSONObject("to")
            assertEquals(c.getString("what"), c.getJSONObject("after").order(),
                c.getJSONObject("order").order().placing(c.getString("id"), BotOrder.Place(to.getBoolean("pinned"), to.getInt("index")), rows))
        }
        cases.getJSONArray("pin").each { c ->
            assertEquals(c.getString("what"), c.getJSONObject("after").order(), c.getJSONObject("order").order().pinning(c.getString("id"), c.getBoolean("pinned"), rows))
        }
    }

    private val BotsListModel.ids get() = (pinned + others).map { it.id }

    @Test fun aMovedBotStaysWhereItWasPutAlsoAfterARestartAndNothingJumps() = runTest {
        val c = FakeEngineClient(); val store = MemoryPinStore()
        val m = BotsListModel(c, store)
        m.load()
        val before = m.ids; val last = before.last(); val want = listOf(last) + before.dropLast(1)
        m.place(last, BotOrder.Place(false, 0))
        assertEquals("at once", want, m.ids)
        m.tell()
        assertEquals("its environment keeps it", want, c.keptOrder?.others)
        m.apply(EngineEvent.Message(m.others.last().bot.mainSession, ChatMessage("x", MessageRole.bot, "New", Long.MAX_VALUE / 2)))
        assertEquals("a message in another conversation moves nothing", want, m.ids)
        assertTrue("but it shows", m.others.last().unread)
        for (s in listOf(store, MemoryPinStore())) {
            val again = BotsListModel(c, s)
            again.load()
            assertEquals(want, again.ids)
        }
        m.apply(EngineEvent.BotOrderChanged(BotOrder(listOf(before[1]), before)))
        assertEquals("moved at the desk, here too", before[1], m.ids.first())
    }

    @Test fun anOlderEnvironmentLeavesTheOrderToThePhone() = runTest {
        val c = FakeEngineClient().apply { keptOrder = null }; val store = MemoryPinStore(listOf("pip"))
        val m = BotsListModel(c, store)
        m.load()
        val last = m.others.last().id
        m.place(last, BotOrder.Place(true, 0)); m.tell()
        assertEquals(listOf(last, "pip"), m.pinned.map { it.id })
        val again = BotsListModel(c, store)
        again.load()
        assertEquals(m.ids, again.ids); assertNull(again.errorText)
    }

    @Test fun pinsFromBeforeGoToTheEnvironmentOnceAndItsOwnOrderWins() = runTest {
        val c = FakeEngineClient()
        BotsListModel(c, MemoryPinStore(listOf("pip", "alpha"))).load()
        assertEquals(BotOrder(listOf("pip", "alpha")), c.keptOrder)
        val second = BotsListModel(c, MemoryPinStore(listOf("luna")))
        second.load()
        assertEquals(listOf("pip", "alpha"), second.pinned.map { it.id })
    }

    @Test fun aMoveMadeWhileTheEnvironmentIsAwayIsToldWhenItIsBack() = runTest {
        val c = FakeEngineClient(); val m = BotsListModel(c, MemoryPinStore())
        m.load()
        val last = m.others.last().id
        c.failNext = FakeEngineClient.Failure("away")
        m.togglePin(last); m.tell()
        assertEquals(BotOrder(), c.keptOrder)
        m.load()
        assertEquals(listOf(last), c.keptOrder?.pinned)
    }

    @Test fun talkBacksStepsCrossTheLine() = runTest {
        val m = BotsListModel(FakeEngineClient(), MemoryPinStore(listOf("pip", "alpha")))
        m.load()
        assertFalse(m.canStep("pip", -1)); assertFalse(m.canStep(m.others.last().id, 1))
        m.step("pip", 1)
        assertEquals(listOf("alpha", "pip"), m.pinned.map { it.id })
        m.step("pip", 1)
        assertEquals(listOf("alpha") to "pip", m.pinned.map { it.id } to m.others.first().id)
        m.step("pip", -1)
        assertEquals(listOf("alpha", "pip"), m.pinned.map { it.id })
    }

    @Test fun whereAHeldBotLands() {
        val p = RailPlaces(5, 2, 56f, 8f, 1f)
        for (i in 0 until 5) assertEquals("lifted, it is where it was", i, p.landing(i, p.middle(i)).at)
        assertEquals(BotOrder.Place(false, 1), p.landing(2, p.middle(3) + 1).place)
        assertEquals(BotOrder.Place(true, 0), p.landing(4, -50f).place)
        assertEquals("over the line, last of the pinned", BotOrder.Place(true, 2), p.landing(3, p.middle(1) + 2).place)
        assertEquals("and the other way, first of the others", BotOrder.Place(false, 0), p.landing(0, p.middle(2) - 2).place)
        assertEquals("nobody pinned: no line to cross", BotOrder.Place(false, 0), RailPlaces(3, 0, 56f, 8f, 1f).landing(2, -40f).place)
        assertEquals(0f, RailPlaces.drift(300f, 600f, 48f, 9f))
        assertTrue(RailPlaces.drift(10f, 600f, 48f, 9f) < 0 && RailPlaces.drift(590f, 600f, 48f, 9f) > 0)
    }
}

/** The same in the side panel itself: a hold opens the menu once the finger is lifted, a hold and a drag puts the bot in its place. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class RailOrderTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun open() {
        val l = FakeLaunch.of(Screen.conversation).still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossApp(remember { l.client() }, l.launch, false) }
        }
        compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Open the side panel").fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasContentDescription("Open the side panel") and hasAnyAncestor(hasTestTag("bot-top"))).performClick()
        compose.waitUntil(10_000) { compose.onNodeWithTag("bot-rail").fetchSemanticsNode().boundsInRoot.left >= 0f }
        compose.waitForIdle()
    }
    private fun rows() = compose.onAllNodes(SemanticsMatcher("a bot of the panel") { n ->
        n.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.TestTag)?.let { it.startsWith("rail-") && it != "rail-line" } == true
    }).fetchSemanticsNodes().sortedBy { it.boundsInRoot.top }.map { it.config[androidx.compose.ui.semantics.SemanticsProperties.TestTag].removePrefix("rail-") }
    private fun drag(from: String, onto: String, past: Float) {
        val list = compose.onNodeWithTag("bot-rail"); val origin = list.fetchSemanticsNode().boundsInRoot.topLeft
        fun middle(id: String) = compose.onNodeWithTag("rail-$id").fetchSemanticsNode().boundsInRoot.center - origin
        val a = middle(from); val b = middle(onto) + Offset(0f, past)
        list.performTouchInput {
            down(a); advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100)
            for (i in 1..12) moveTo(a + (b - a) * (i / 12f), 16)
            advanceEventTime(100); up()
        }
        compose.waitForIdle()
    }

    @Test fun aHoldWithoutADragOpensTheMenu() {
        open()
        val before = rows()
        assertTrue(compose.onAllNodesWithText("Pin").fetchSemanticsNodes().isEmpty() && compose.onAllNodesWithText("Unpin").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("rail-${before[1]}").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithText("Unpin").assertExists()
        assertEquals(before, rows())
        // The look stands first, and opens that bot's.
        fun top(words: String) = compose.onNodeWithText(words).fetchSemanticsNode().boundsInRoot.top
        assertTrue(top("Customize") < top("Bot settings"))
        compose.onNodeWithText("Customize").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Bot settings").assertDoesNotExist()
        compose.onNodeWithText("Customize").assertExists()
    }

    @Test fun aHeldBotIsDraggedToItsPlaceAndOverTheLine() {
        open()
        val before = rows()
        val line = compose.onNodeWithTag("rail-line").fetchSemanticsNode().boundsInRoot.top
        val pinned = before.count { compose.onNodeWithTag("rail-$it").fetchSemanticsNode().boundsInRoot.top < line }
        assertTrue("$pinned of $before", pinned >= 2 && before.size > pinned + 3)
        val moved = before[pinned + 2]
        drag(moved, before[pinned], -12f)
        assertEquals(before.take(pinned) + moved + before.drop(pinned).filter { it != moved }, rows())
        drag(moved, before[1], -12f)
        assertEquals(listOf(before[0], moved, before[1]), rows().take(3))
        compose.onNodeWithTag("rail-$moved").performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onNodeWithText("Unpin").assertExists()
        compose.onNodeWithTag("bot-top-title").assertExists()
    }

    /** On a screen too low for all of them. */
    @Config(sdk = [35], qualifiers = "w412dp-h560dp-xxhdpi")
    @Test fun aSwipeOnlyScrolls() {
        open()
        val before = rows()
        compose.onNodeWithTag("bot-rail").performTouchInput { swipeUp(startY = bottom * 0.7f, endY = bottom * 0.4f) }
        compose.waitForIdle()
        assertNotEquals("it scrolls", before, rows())
        assertTrue(compose.onAllNodesWithText("Unpin").fetchSemanticsNodes().isEmpty() && compose.onAllNodesWithText("Pin").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("bot-rail").performTouchInput { swipeDown(startY = bottom * 0.3f, endY = bottom * 0.9f) }
        compose.waitForIdle()
        assertEquals(before, rows())
    }

    /** Held at either edge the list goes on under the finger, down to its end and up to its start. */
    @Config(sdk = [35], qualifiers = "w412dp-h560dp-xxhdpi")
    @Test fun atAnEdgeTheListGoesOn() {
        open()
        val list = compose.onNodeWithTag("bot-rail"); val box = list.fetchSemanticsNode().boundsInRoot
        fun holdAt(id: String, y: Float) {
            val a = compose.onNodeWithTag("rail-$id").fetchSemanticsNode().boundsInRoot.center - box.topLeft
            list.performTouchInput {
                down(a); advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100)
                for (i in 1..12) moveTo(Offset(a.x, a.y + (y - a.y) * (i / 12f)), 16)
                advanceEventTime(3_000); up()
            }
            compose.waitForIdle()
        }
        val before = rows()
        holdAt(before[0], box.height - 12f)
        assertEquals("the last of all", before[0], rows().last())
        assertFalse("the list went on", before[1] in rows())
        holdAt(before[0], 12f)
        assertEquals("and the first again", before[0], rows().first())
        assertEquals("the others stand as they stood", before[1], rows()[1])
    }
}
