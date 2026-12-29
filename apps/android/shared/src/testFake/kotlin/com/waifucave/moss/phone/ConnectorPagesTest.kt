package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.OpenPage
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.PageReview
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

    @Test fun onlyOneEmbeddedFileIsOffered() {
        fun file(resource: String) = PageRules.file(JSONObject("""{"contents":[{"type":"resource","resource":$resource}]}"""))
        val text = requireNotNull(file("""{"uri":"ui://walks/Week%201.txt?day=1","text":"八"}"""))
        assertEquals("Week 1.txt", text.name)
        assertEquals(3, text.bytes.size)
        assertArrayEquals(byteArrayOf(0, 1, 2), file("""{"uri":"ui://walks/week.bin","blob":"AAEC"}""")?.bytes)
        assertNull(file("""{"uri":"ui://walks/week.bin"}"""))
        assertNull(file("""{"uri":"ui://walks/week.bin","text":"","blob":"AAEC"}"""))
        assertNull(PageRules.file(JSONObject("""{"contents":[{"type":"resource_link","uri":"ui://walks/week.bin"}]}""")))
        assertNull(PageRules.file(JSONObject("""{"contents":[{},{}]}""")))
    }

    @Test fun oneReviewCoversAllTheTextAndOneAnswer() {
        val params = JSONObject("""{"systemPrompt":"Hint","messages":[{"role":"user","content":[{"type":"text","text":"One"},{"type":"text","text":"Two"}]}],"maxTokens":50}""")
        assertEquals("Hint\n\nOne\n\nTwo", PageRules.question(params))
        assertNull(PageRules.question(params.put("systemPrompt", "a".repeat(2000))))
        params.remove("systemPrompt")
        assertNull(PageRules.question(params.put("includeContext", "allServers")))
        val answers = mutableListOf<Boolean>()
        val review = PageReview("walks", question = "Which day?") { answers += it }
        review.finish(true)
        review.finish(false)
        assertEquals(listOf(true), answers)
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

    @Test fun aPageIsToldTheLanguagePickedInTheApp() {
        val before = PhoneWords.choice
        try {
            PhoneWords.choose("ja")
            val page = OpenPage(100, {}, kotlinx.coroutines.MainScope(), { error("not read") }, { _, _ -> error("not asked") })
            assertEquals("ja-JP", page.context().getString("locale"))
        } finally { PhoneWords.choose(before) }
    }
}
