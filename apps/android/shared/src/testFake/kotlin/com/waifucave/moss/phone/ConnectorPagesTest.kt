package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Connectors' pages (`PageRules`): what a page's web view may load, and what it is told of its place; and which row of a coding session has one. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ConnectorPagesTest {
    private val csp = "default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.example.com; connect-src https://api.example.com https://*.tiles.example.com"

    @Test fun aPagesNetworkIsWhatItsServerDeclared() {
        assertEquals(listOf("https://cdn.example.com", "https://api.example.com", "https://*.tiles.example.com"), PageRules.origins(csp))
        fun loads(scheme: String, host: String, port: Int = -1) = PageRules.mayLoad(scheme, host, port, csp)
        assertTrue(loads("https", "api.example.com") && loads("https", "a.tiles.example.com") && loads("https", "cdn.example.com", 443))
        assertFalse(loads("https", "other.example") || loads("http", "api.example.com") || loads("https", "api.example.com.other.example") || loads("https", "api.example.com", 8443))
    }

    @Test fun aPageIsToldItsPlaceInTheAnswerToItsStart() {
        val answer = """{"jsonrpc":"2.0","id":1,"result":{"hostContext":{"platform":"desktop","toolInfo":{}}}}"""
        val context = JSONObject(PageRules.placed(answer, 1, JSONObject().put("platform", "mobile").put("theme", "dark"))).getJSONObject("result").getJSONObject("hostContext")
        assertEquals(listOf("mobile", "dark", true), listOf(context.get("platform"), context.get("theme"), context.has("toolInfo")))
        assertEquals(answer, PageRules.placed(answer, 2, JSONObject()))
    }

    @Test fun aCallsRowHasThePageItsResultDrew() {
        fun row(id: String, a: ToolAction) = ChatMessage(id, MessageRole.note, "", 1, action = a)
        val rows = visibleActions(listOf(row("a", ToolAction("one", null, "mcp__walks__week", null)), row("b", ToolAction("two", null, "Read", null)),
            row("c", ToolAction("one", null, null, false, page = true, edited = true)), row("d", ToolAction("two", null, null, false))), emptySet())
        assertTrue(rows.first().action!!.edited)
        assertTrue(stepRuns(rows, "standard").isEmpty())
        assertEquals(listOf("b"), stepRuns(rows, "short").keys.toList())
        assertEquals(listOf("one" to true, "two" to false), rows.map { it.action!!.callId to it.action!!.page })
    }
}
