package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class ToolActionTest {
    private fun call(id: String, parent: String? = null, result: Boolean? = null) =
        ChatMessage(if (result == null) id else "$id-result", MessageRole.note, "", 1L,
            action = ToolAction(id, parent, if (result == null) id else null, result))

    @Test fun onlyCallsStartedInTheCurrentTurnMove() = runTest {
        val session = SampleData.sessions.first { it.id == "c1" }
        val model = ConversationModel(ConversationModel.Source.OfSession(session), FakeEngineClient())
        suspend fun hear(seq: Int, id: String, result: Boolean? = null) {
            model.apply(EngineEvent.Message(session.id, call(id, result = result).copy(id = "c1#$seq")))
        }
        hear(1, "read")
        model.apply(EngineEvent.StatusLine(session.id, "Working"))
        assertTrue(model.runningActions.isEmpty())
        hear(2, "bash")
        hear(3, "browser")
        assertEquals(setOf("bash", "browser"), model.runningActions)
        hear(4, "bash", true)
        assertEquals(setOf("browser"), model.runningActions)
        hear(5, "browser", false)
        assertTrue(model.runningActions.isEmpty())
        hear(6, "edit")
        model.apply(EngineEvent.StatusLine(session.id, null))
        assertTrue(model.runningActions.isEmpty())
    }

    @Test fun aMessageToAnotherAgentSaysSoAndKeepsItsSummary() {
        fun sent(id: String, summary: String?) = call(id).let { it.copy(action = it.action!!.copy(name = "mcp__moss__SendMessage", sends = true, summary = summary)) }
        val rows = visibleActions(listOf(sent("one", "Ask for the pear count"), call("one", result = false), sent("two", null), call("two", result = true), sent("three", null)), emptySet())
        assertEquals(listOf("Messaged an agent", "Messaged an agent", "Messaging an agent"), rows.map { it.action?.words })
        assertEquals(listOf("Ask for the pear count", null, null), rows.map { it.action?.summary })
        val stopped = visibleActions(listOf(sent("one", null), ChatMessage("stop", MessageRole.note, DeliveryWords.interrupted, 2L)), emptySet())
        assertEquals("Messaged an agent (1 stopped)", stopped.first().action?.words)
    }

    @Test fun childrenStartClosedAndResultsUpdateRowsInPlace() {
        val page = listOf(call("script"), call("read", "script"), call("write", "script"),
            call("read", result = false), call("write", result = true), call("script", result = false))
        val closed = visibleActions(page, emptySet()).single()
        assertEquals(2, closed.action?.childCount)
        val open = visibleActions(page, setOf("script"))
        assertEquals(listOf("script", "read", "write"), open.map { it.id })
        assertEquals(listOf(0, 1, 1), open.map { it.action?.depth })
        assertEquals(listOf(false, false, true), open.map { it.action?.failed })
        assertEquals("read", visibleActions(page.drop(1), emptySet()).first().id)
    }
}
