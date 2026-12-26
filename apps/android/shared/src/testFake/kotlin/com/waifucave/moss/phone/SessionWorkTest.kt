package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.OverviewOrder
import com.waifucave.moss.phone.ui.WorkBoard
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class SessionWorkTest {
    @Test fun outputIsOnlyReadForTheOpenedTask() = runTest {
        val old = WorkBoard("c3", FakeEngineClient(), this)
        old.refresh()
        assertNull(old.list)
        val client = FakeEngineClient(FakeEngineClient.Scenario.work)
        val board = WorkBoard("c3", client, this)
        board.refresh()
        val list = requireNotNull(board.list)
        assertEquals(0, client.outputReads)
        assertNull(list.live("unrelated"))
        assertEquals("tests", list.live("watch")?.id)
        assertEquals("task:tests", list.live("watch")?.labelKey)
        val output = client.taskPrint("c3", "tests")
        assertTrue(output.command!!.endsWith("--reporter verbose"))
        assertTrue(output.text.contains("12 passed"))
        assertEquals(1, client.stopTask("c3", "tests"))
        board.refresh()
        assertNull(board.list?.live("watch"))
        client.clearTasks("c3")
        board.refresh()
        assertEquals(listOf("review"), board.list?.tasks?.map { it.id })
        assertEquals(1, client.outputReads)
    }
    @Test fun resultsAreMatchedByCallAndOnlyConfirmationSaysStarted() {
        val start = ToolAction("a", null, "Sessions", null, starts = true)
        val result = ToolAction("a", null, null, false)
        fun shown(vararg actions: ToolAction) = visibleActions(actions.mapIndexed { i, action ->
            ChatMessage("s#$i", MessageRole.note, "", 1, action = action)
        }, emptySet()).single().action!!.words
        assertEquals("Starting a session", shown(start, result.copy(callId = "b")))
        assertEquals("Couldn't start a session", shown(start, result.copy(failed = true)))
        assertEquals("Tried to start a session", shown(start, result))
        assertEquals("Started a session", shown(start, result.copy(started = "s2")))
        assertEquals("Couldn't send the task to the new session", shown(start, result.copy(failed = true, unsent = true)))
        assertEquals("Tried to start a session (1 stopped)", shown(start, result.copy(stopped = true)))
    }
    @Test fun overviewKeepsTheChosenPositions() {
        assertEquals(OverviewOrder.names, OverviewOrder.sections(""))
        assertEquals(listOf("tasks", "environment", "agents", "connectors", "outputs", "changes", "pins"),
            OverviewOrder.sections("tasks,environment,unknown,tasks"))
    }
}
