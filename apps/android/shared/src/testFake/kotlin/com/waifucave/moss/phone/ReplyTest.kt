package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** Replies, reactions, corrections and take-backs in a bot's conversation. The iPhone's rows in `DeliveryTests`, case for case. */
class ReplyTest {
    private val s = "s_alpha"
    private val up = "\uD83D\uDC4D"
    private fun model(client: FakeEngineClient) = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.mainSession == s }), client)
    private fun ConversationModel.now(id: String) = messages.firstOrNull { it.id == id }

    @Test fun whatBecomesOfAMessage() = runTest {
        val m = model(FakeEngineClient())
        val far = 9_000_000_000_000
        m.apply(EngineEvent.Message(s, ChatMessage("a", MessageRole.bot, "It leaves at 9:14.", far, message = "m1-aaaaa")))
        m.apply(EngineEvent.Message(s, ChatMessage("f", MessageRole.bot, "", far, files = listOf(ChatReplyFile(1, "plan.pdf", false, "ok")), message = "m1-aaaaa", withMessage = true)))
        m.apply(EngineEvent.Corrected(s, "a", "It leaves at 9:40."))
        assertEquals("It leaves at 9:40." to true, m.now("a")?.let { it.text to it.edited })
        m.apply(EngineEvent.Reacted(s, "a", false, "0", "\u2705"))
        m.apply(EngineEvent.Reacted(s, "a", true, "1", up))
        m.apply(EngineEvent.Reacted(s, "f", true, "f1", up))
        assertEquals("\u2705" to mapOf("1" to up), m.now("a")?.let { it.reaction to it.reactions })
        assertEquals(mapOf("f1" to up), m.now("f")?.reactions)
        m.apply(EngineEvent.Reacted(s, "a", true, "1", null))
        assertEquals(emptyMap<String, String>(), m.now("a")?.reactions)
        for (id in listOf("a", "f")) m.apply(EngineEvent.Delivered(s, id, Delivery.TakenBack))
        assertEquals("its place stays, empty", true to "", m.now("a")?.let { it.takenBack to it.text }); assertNull(m.now("f"))
    }

    @Test fun bubblesSayWhichMessageTheyAnswer() = runTest {
        val m = model(FakeEngineClient())
        m.apply(EngineEvent.ReplyBubble(s, "At nine.\n\n", true, ReplyLink("q", "p", ReplyLink.Said(true, "at what time?"))))
        m.apply(EngineEvent.ReplyBubble(s, "Shall I remind you?\n\n", false))
        val coming = m.messages.last()
        assertEquals(listOf(true, "q", "p", "at what time?"), listOf(coming.coming, coming.replyTo, coming.thread, coming.replied?.text))
    }

    @Test fun thePersonRepliesAndReacts() = runTest {
        val c = FakeEngineClient()
        val m = model(c)
        m.load()
        val to = m.messages.last { it.role == MessageRole.bot }
        m.apply(EngineEvent.Message(s, to.copy(id = "named", message = to.id, at = to.at + 1)))
        m.draft = "at what time?"; m.answering = "named"
        assertTrue(m.send())
        assertNull(m.answering)
        assertEquals(listOf(to.text, "at what time?"), m.wholeThread("named")?.map { it.text })
        m.react(up, "named", "0", "Shall I?")
        assertEquals(mapOf("0" to up), m.now("named")?.reactions)
        assertEquals(listOf(listOf(to.id, "0", up, "Shall I?")), c.reacted)
        m.react("\u2705", "nobody", "0", "")
        assertEquals(1, c.reacted.size)
    }
}
