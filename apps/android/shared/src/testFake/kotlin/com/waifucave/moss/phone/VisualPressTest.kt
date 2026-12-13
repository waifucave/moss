package com.waifucave.moss.phone

import com.openui.compose.OpenUIActionEvent
import com.openui.compose.OpenUIStateSnapshot
import com.openui.lang.OpenUIValue
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.openui.VisualBlockApi
import com.waifucave.moss.phone.ui.openui.VisualPressGate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The press gate: one message per press, links at most one and only the allowed, nothing outside a press. */
class VisualPressTest {
    private val none = OpenUIStateSnapshot.fromJson("{}")
    private fun say(text: String) = OpenUIActionEvent.ContinueConversation(text, OpenUIValue.NULL, null, none, OpenUIValue.NULL)
    private fun url(u: String) = OpenUIActionEvent.OpenUrl(u, null, none)

    private class Rig {
        val sent = ArrayList<String>()
        val opened = ArrayList<String>()
        var accept = true
        val gate = VisualPressGate().also { g ->
            g.send = { text, done -> sent.add(text); done(accept) }
            g.open = { opened.add(it) }
        }
    }

    @Test fun aPressSendsItsWordsOnce() {
        val r = Rig()
        r.gate.press("Book May 3") {
            r.gate.handle(say("the bot's own message"))
            r.gate.handle(say("a second event"))
        }
        assertEquals(listOf("Book May 3"), r.sent)
        assertTrue(r.gate.sent)
    }

    @Test fun anEventOutsideAPressDoesNothing() {
        val r = Rig()
        r.gate.handle(say("x"))
        r.gate.handle(url("https://example.com/a"))
        assertTrue(r.sent.isEmpty()); assertTrue(r.opened.isEmpty()); assertFalse(r.gate.sent)
        r.gate.press("Yes") { }
        r.gate.handle(say("late"))
        assertTrue(r.sent.isEmpty())
    }

    @Test fun aControlWithNoActionSendsItsLabel() {
        val r = Rig()
        r.gate.plain("Monday")
        r.gate.plain("Tuesday")
        assertEquals(listOf("Monday"), r.sent)
    }

    @Test fun aRefusedSendLetsThePersonPressAgain() {
        val r = Rig()
        r.accept = false
        r.gate.press("Yes") { r.gate.handle(say("x")) }
        assertFalse(r.gate.sent)
        r.accept = true
        r.gate.press("Yes") { r.gate.handle(say("x")) }
        assertEquals(listOf("Yes", "Yes"), r.sent)
        assertTrue(r.gate.sent)
    }

    @Test fun afterASendPressesWaitUntilTheTurnChanges() {
        val r = Rig()
        r.gate.press("A") { r.gate.handle(say("x")) }
        r.gate.press("B") { r.gate.handle(say("x")) }
        assertEquals(listOf("A"), r.sent)
        r.gate.turnChanged()
        r.gate.press("B") { r.gate.handle(say("x")) }
        assertEquals(listOf("A", "B"), r.sent)
    }

    @Test fun aPressOpensOnlyTheFirstAllowedLink() {
        val r = Rig()
        r.gate.press("Docs") {
            r.gate.handle(url("javascript:alert(1)"))
            r.gate.handle(url("file:///etc/hosts"))
            r.gate.handle(url("https://example.com/a"))
            r.gate.handle(url("https://example.com/b"))
        }
        assertEquals(listOf("https://example.com/a"), r.opened)
        assertTrue(r.sent.isEmpty())
    }

    @Test fun aPressThatSendsAndOpensDoesBoth() {
        val r = Rig()
        r.gate.press("Book") { r.gate.handle(url("https://example.com/a")); r.gate.handle(say("x")) }
        assertEquals(listOf("Book"), r.sent); assertEquals(listOf("https://example.com/a"), r.opened)
    }

    @Test fun controlsWaitWhileTheTurnRunsOrThePressCannotSend() {
        assertTrue(VisualBlockApi(live = false, canSend = true).pressable("Yes"))
        assertFalse(VisualBlockApi(live = true, canSend = true).pressable("Yes"))
        assertFalse(VisualBlockApi(live = false, canSend = false).pressable("Yes"))
        assertFalse(VisualBlockApi(live = false, canSend = true).pressable(""))
    }

    @Test fun onlyATopLevelOpenuiLangFenceIsABlock() {
        val program = "root = Card([TextContent(\"hi\")])"
        val reply = "Pick one\n\n```openui-lang\n$program\n```\n\nafter"
        val s = MarkdownParser.segments(reply)
        assertEquals(3, s.size)
        assertEquals(MarkdownParser.Segment.Prose("Pick one\n"), s[0])
        assertEquals(MarkdownParser.Segment.Visual(program), s[1])
        assertEquals(MarkdownParser.Segment.Prose("\nafter"), s[2])
        // Not blocks: another language, one in a list, one in a quote, one in another fence, one that never closes.
        assertEquals(1, MarkdownParser.segments("```kotlin\n$program\n```").size)
        assertTrue(MarkdownParser.segments("- item\n  ```openui-lang\n$program\n  ```").none { it is MarkdownParser.Segment.Visual })
        assertTrue(MarkdownParser.segments("> ```openui-lang\n> $program\n> ```").none { it is MarkdownParser.Segment.Visual })
        assertTrue(MarkdownParser.segments("````md\n```openui-lang\n$program\n```\n````").none { it is MarkdownParser.Segment.Visual })
        assertTrue(MarkdownParser.segments("```openui-lang\n$program").none { it is MarkdownParser.Segment.Visual })
        // Two blocks in a reply are two blocks.
        assertEquals(2, MarkdownParser.segments("```openui-lang\n$program\n```\n```openui-lang\n$program\n```").count { it is MarkdownParser.Segment.Visual })
    }

    @Test fun aMailtoLinkInMarkdownStillOpens() {
        // The library hands only http and https `@OpenUrl` links to the app; Markdown links of every kind go through the one rule.
        assertEquals("mailto:a@b.co", MarkdownParser.safeLink("mailto:a@b.co"))
        assertEquals("a@b.co", MarkdownParser.hostOf("mailto:a@b.co"))
    }
}
