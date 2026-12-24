package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.CodeDirectory
import com.waifucave.moss.phone.model.SessionNest
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus
import com.waifucave.moss.phone.model.canvasGraph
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

    @Test fun anAgentsSessionIsListedOnceThePersonGaveItAPlace() {
        assertFalse(row("a", parent = "lead").isListed)
        assertTrue(row("a", parent = "lead", placed = true).isListed)
    }

    @Test fun theCanvasJoinsItToWhereItStands() {
        val graph = canvasGraph(listOf(row("lead"), row("other"), row("a", parent = "lead"), row("b", parent = "lead", placed = true, under = "other"), row("c", parent = "lead", placed = true)), emptyList(), CodeDirectory())
        assertEquals(listOf(null, null, "lead", "other", null), graph.blocks.sortedBy { listOf("lead", "other", "a", "b", "c").indexOf(it.key) }.map { it.parent })
    }
}
