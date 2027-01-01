package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.fail
import org.junit.Test

/** After a call that changes state fails without saying whether it happened, the client reads back before anyone retries. */
class ReadBackTest {
    @Test fun anUncertainStartCanOnlyRecoverTheMatchingLead() {
        val plain = row("plain")
        val lead = row("lead").copy(codingProject = CodingProject("lead", "Store"))
        val member = lead.copy(id = "api")
        val project = request.copy(projectName = "Store")
        val rows = listOf(plain, lead, member)
        assertEquals("lead", ReadBack.startedSession(emptySet(), rows, project, 1_000_000))
        assertEquals("plain", ReadBack.startedSession(emptySet(), rows, request, 1_000_000))
        assertNull(ReadBack.startedSession(setOf("lead"), rows, project, 1_000_000))
        assertNull(ReadBack.startedSession(emptySet(), rows, project.copy(projectName = "Other"), 1_000_000))
    }

    @Test fun anUnconfirmedStartIsReportedOnceAndARefusalStaysARefusal() = runTest {
        var calls = 0
        try {
            ReadBack.starting({ calls++; throw Timeout() }, uncertain) { null }
            fail("the session could not be confirmed")
        } catch (_: StartUnconfirmed) { assertEquals(1, calls) }
        val refusal = Refused()
        try {
            ReadBack.starting({ throw refusal }, uncertain) { error("a refusal is final") }
            fail("the start was refused")
        } catch (e: Refused) { assertSame(refusal, e) }
    }

    private class Timeout : Exception("timeout")
    private class Refused : Exception("refused")
    private val uncertain: (Throwable) -> Boolean = { it is Timeout }

    private val request = StartRequest("moss-code", "Studio", "home/Studio/project1")
    private fun row(id: String, root: String = request.root, backend: String? = request.backend, startedAt: Long = 1_000_000, kind: String = "coding") =
        SessionRow(id, kind = kind, computer = "Studio", status = SessionStatus.starting, startedAt = startedAt, updatedAt = startedAt, backend = backend, root = root)
    private fun bot(id: String, name: String) = Bot(id, name, mainSession = "s_$id")

    @Test
    fun aChatIsReadBackAsAChatWhateverItsFolder() {
        val chat = StartRequest("moss-code", "Studio", "", chat = true)
        val rows = listOf(row("plain"), row("chat", root = "home/Studio/chats/chat-7f3a").copy(chat = true))
        assertEquals("chat", ReadBack.startedSession(emptySet(), rows, chat, 1_000_000))
        assertNull(ReadBack.startedSession(setOf("chat"), rows, chat, 1_000_000))
        assertEquals("plain", ReadBack.startedSession(emptySet(), rows, request, 1_000_000))
    }

    @Test
    fun aStartThatTimedOutButHappenedIsReadBackNotStartedAgain() = runTest {
        var calls = 0
        val id = ReadBack.afterUncertain({ calls++; throw Timeout() }, uncertain) {
            ReadBack.startedSession(setOf("old"), listOf(row("old"), row("new")), request, calledAt = 1_000_000)
        }
        assertEquals("new", id)
        assertEquals(1, calls)
    }

    @Test
    fun aStartThatTimedOutAndDidNotHappenKeepsItsFailure() = runTest {
        val t = Timeout()
        try {
            ReadBack.afterUncertain({ throw t }, uncertain) { ReadBack.startedSession(setOf("old"), listOf(row("old")), request, 1_000_000) }
            fail("no session was found, so the failure stands")
        } catch (e: Timeout) { assertSame(t, e) }
    }

    @Test
    fun aRefusalIsNeverReadBack() = runTest {
        var readBack = false
        try {
            ReadBack.afterUncertain<String>({ throw Refused() }, uncertain) { readBack = true; "x" }
            fail("a refusal is the engine's answer")
        } catch (e: Refused) { assertEquals(false, readBack) }
    }

    @Test
    fun aStartIsOnlyFoundWhenExactlyOneNewSessionMatches() {
        val before = setOf("old")
        // Another folder, another backend, a bot's session, one from before the call: none is this start.
        val others = listOf(row("a", root = "home/Studio/other"), row("b", backend = "codex"), row("c", kind = "agent"), row("d", startedAt = 1))
        assertNull(ReadBack.startedSession(before, others, request, 1_000_000))
        // Two that match is not knowing which: none is taken.
        assertNull(ReadBack.startedSession(before, listOf(row("x"), row("y")), request, 1_000_000))
        assertEquals("x", ReadBack.startedSession(before, others + row("x"), request, 1_000_000))
        // The folder as the engine echoes it, less a trailing separator.
        assertEquals("t", ReadBack.startedSession(before, listOf(row("t", root = request.root + "/")), request, 1_000_000))
    }

    @Test
    fun aBotThatWasMadeIsReadBackByItsNewIdAndName() = runTest {
        val made = ReadBack.afterUncertain({ throw Timeout() }, uncertain) {
            ReadBack.madeBot(setOf("alpha"), listOf(bot("alpha", "Alpha"), bot("hazel", "Hazel")), "Hazel", null)
        }
        assertEquals("hazel", made.id)
        assertNull(ReadBack.madeBot(setOf("alpha", "hazel"), listOf(bot("alpha", "Alpha"), bot("hazel", "Hazel")), "Hazel", null))
        assertNull(ReadBack.madeBot(emptySet(), listOf(bot("a", "Hazel"), bot("b", "Hazel")), "Hazel", null))
        // The name in the core's form: escaped as the core escapes it, and cut when long.
        val escape = { t: String -> t.replace("\u202E", "\\u{202E}") }
        assertEquals("e", ReadBack.madeBot(emptySet(), listOf(bot("e", "Ha\\u{202E}zel")), "Ha\u202Ezel", null, escape)?.id)
        // Exactly the name sent: never a bot whose name only starts it, or one that differs by spaces.
        assertNull(ReadBack.madeBot(emptySet(), listOf(bot("p", "Hazel")), "Hazel the second", null))
        assertNull(ReadBack.madeBot(emptySet(), listOf(bot("q", "Hazel")), " Hazel ", null))
        // Another device's bot of that name on another model is not ours; ours has the model asked for.
        val other = Bot("o", "Hazel", model = "openai/gpt-5", mainSession = "s_o")
        assertNull(ReadBack.madeBot(emptySet(), listOf(other), "Hazel", "anthropic/claude-sonnet"))
        assertNull(ReadBack.madeBot(emptySet(), listOf(other), "Hazel", null))
        assertEquals("m", ReadBack.madeBot(emptySet(), listOf(other, Bot("m", "Hazel", model = "anthropic/claude-sonnet", mainSession = "s_m")), "Hazel", "anthropic/claude-sonnet")?.id)
    }

    @Test
    fun aCardReadBackSaysWhetherTheAnswerWasTaken() {
        val approve = CardOption("approve", CardOption.Kind.approve, "Approve")
        val deny = CardOption("deny", CardOption.Kind.deny, "Deny")
        val always = CardOption("allow_always", CardOption.Kind.approve, "Always allow", rememberAlways = true)
        assertEquals(ReadBack.Answer.stillPending, ReadBack.answer(pending = true, outcome = null, option = approve, resolvedOption = null))
        assertEquals(ReadBack.Answer.accepted, ReadBack.answer(false, "approved", approve, approve.id))
        assertEquals(ReadBack.Answer.accepted, ReadBack.answer(false, "denied", deny, deny.id))
        // An "always" that won is not this "once", and an outcome with no option named is not known to be ours.
        assertEquals(ReadBack.Answer.answeredElsewhere, ReadBack.answer(false, "approved", approve, always.id))
        assertEquals(ReadBack.Answer.answeredElsewhere, ReadBack.answer(false, "approved", always, approve.id))
        assertEquals(ReadBack.Answer.answeredElsewhere, ReadBack.answer(false, "approved", approve, null))
        assertEquals(ReadBack.Answer.answeredElsewhere, ReadBack.answer(false, "denied", approve, deny.id))
        assertEquals(ReadBack.Answer.answeredElsewhere, ReadBack.answer(false, "withdrawn", approve, null))
        assertEquals(ReadBack.Answer.expired, ReadBack.answer(false, "expired", approve, null))
    }

    @Test
    fun attachmentsAreNamedInTheTextOnceEach() {
        assertEquals("look", ReadBack.withTokens("look", 0, 0))
        assertEquals("look [Image #1] [File #1] [File #2]", ReadBack.withTokens("look", 1, 2))
        assertEquals("see [File #1] and this [Image #1]", ReadBack.withTokens("see [File #1] and this", 1, 1))
    }

    @Test fun onlyACodeShapedLikeAPairingQrMakesTheCore() {
        assertTrue(ReadBack.looksLikePairingCode("moss-pair:1:" + "A".repeat(40)))
        assertFalse(ReadBack.looksLikePairingCode(""))
        assertFalse(ReadBack.looksLikePairingCode("hello"))
        assertFalse(ReadBack.looksLikePairingCode("moss-pair:sample"))
        assertFalse(ReadBack.looksLikePairingCode("moss-pair:1:short"))
        assertFalse(ReadBack.looksLikePairingCode("https://example.com/x:1:" + "A".repeat(40)))
    }
}
