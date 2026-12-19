package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import org.junit.Assert.*
import org.junit.Test

class ToolActionTest {
    private fun call(id: String, parent: String? = null, result: Boolean? = null) =
        ChatMessage(if (result == null) id else "$id-result", MessageRole.note, "", 1L,
            action = ToolAction(id, parent, if (result == null) id else null, result))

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
