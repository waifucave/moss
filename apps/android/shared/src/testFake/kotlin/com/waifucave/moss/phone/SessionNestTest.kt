package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.CodeDirectory
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.SessionEdit
import com.waifucave.moss.phone.model.SessionNest
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus
import com.waifucave.moss.phone.model.canvasGraph
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionNestTest {
    private fun row(id: String, parent: String? = null, placed: Boolean = false, under: String? = null, pinned: Boolean = false) =
        SessionRow(id = id, parent = parent, computer = "Studio", title = id, status = SessionStatus.idle, startedAt = 0, updatedAt = 0, pinned = pinned, placed = placed, under = under)
    private fun drawn(vararg rows: SessionRow) = SessionNest(rows.toList()).let { n -> n.opened(n.tops).map { "  ".repeat(n.depth(it)) + it.id } }

    @Test fun aSessionStandsWhereThePersonPutIt() {
        assertEquals(listOf("a", "c", "  b", "    d"), drawn(row("a"), row("b", placed = true, under = "c"), row("c"), row("d", placed = true, under = "b")))
        // Its upper one gone from the list, pinned, or in a round: at the top level, never out of sight.
        assertEquals(listOf("b", "c", "p"), drawn(row("b", placed = true, under = "gone"), row("c"), row("p", placed = true, under = "c", pinned = true)))
        assertEquals(listOf("a", "b", "c"), drawn(row("a", placed = true, under = "b"), row("b", placed = true, under = "a"), row("c", placed = true, under = "a")))
    }

    @Test fun aSessionStandsUnderTheOneThatStartedItABotsOwnToo() = runTest {
        val model = SessionsListModel(FakeEngineClient(FakeEngineClient.Scenario.nested))
        model.load()
        fun started(id: String, kind: String = "coding", bot: String? = null, by: String? = null) =
            SessionRow(id = id, kind = kind, bot = bot, computer = "Studio", title = id, status = SessionStatus.idle, startedAt = 0, updatedAt = 0, root = "home/Studio/shop", startedBy = by)
        listOf(started("mine"), started("own", by = "mine"), started("bots", "agent", "alpha"), started("tests", by = "bots"), started("idle", "agent", "alpha")).forEach { model.apply(EngineEvent.SessionChanged(it)) }
        val shop = model.groups.first { it.project == "shop" }.sessions
        // A bot's session with nothing under it is seen with its bot.
        assertEquals(setOf("mine", "own", "bots", "tests"), shop.map { it.id }.toSet())
        assertEquals(listOf(0, 1, 0, 1), listOf("mine", "own", "bots", "tests").map { id -> SessionNest(shop).depth(shop.first { it.id == id }) })
        assertEquals("bots", SessionNest.upper(shop.first { it.id == "tests" }, model.rows)?.id)
    }

    @Test fun anAgentsSessionIsListedOnceThePersonGaveItAPlace() {
        assertFalse(row("a", parent = "lead").isListed)
        assertTrue(row("a", parent = "lead", placed = true).isListed)
    }

    @Test fun itCanStandUnderAnyListedSessionButThoseBelowIt() {
        val rows = listOf(row("a"), row("b", placed = true, under = "a"), row("c", placed = true, under = "b"), row("d"), row("begun", parent = "d"))
        fun places(id: String) = SessionNest.places(rows.first { it.id == id }, rows).map { it.id }
        assertEquals(listOf("d"), places("a"))
        assertEquals(listOf("a", "b", "d"), places("c"))
        assertEquals(listOf("a", "b", "c", "d"), places("begun"))
        assertEquals(listOf(null, "b", "d"), listOf("a", "c", "begun").map { id -> SessionNest.upper(rows.first { it.id == id }, rows)?.id })
    }

    @Test fun putUnderAnotherAndBackTheListShowsIt() = runTest {
        val model = SessionsListModel(FakeEngineClient(FakeEngineClient.Scenario.nested))
        model.load()
        fun depth(id: String) = SessionNest(model.rows).depth(model.rows.first { it.id == id })
        assertEquals(listOf(0, 1, 2), listOf("c2", "c3", "c4").map(::depth))
        model.organize("c4", SessionEdit.Under(null))
        assertEquals(0, depth("c4"))
        model.organize("c4", SessionEdit.Pinned(true))
        model.organize("c4", SessionEdit.Under("c1"))
        assertEquals(1, depth("c4"))
        assertFalse(model.rows.first { it.id == "c4" }.pinned)
        model.load()
        assertEquals(1, depth("c4"))
    }

    @Test fun theCanvasJoinsItToWhereItStands() {
        val graph = canvasGraph(listOf(row("lead"), row("other"), row("a", parent = "lead"), row("b", parent = "lead", placed = true, under = "other"), row("c", parent = "lead", placed = true)), emptyList(), CodeDirectory())
        assertEquals(listOf(null, null, "lead", "other", null), graph.blocks.sortedBy { listOf("lead", "other", "a", "b", "c").indexOf(it.key) }.map { it.parent })
    }
}
