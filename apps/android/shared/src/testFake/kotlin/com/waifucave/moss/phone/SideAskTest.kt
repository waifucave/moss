package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** Beginning a side chat: from the session's menu, or about one answer, whose words stand quoted over the question. The iPhone's `SideAskTests`. */
class SideAskTest {
    private suspend fun model(id: String, c: FakeEngineClient, opens: Boolean = true) =
        ConversationModel(ConversationModel.Source.OfSession(c.sessions().first { it.id == id }), c).also { it.opensSessions = opens; it.load(); it.loadComposer() }

    /** The desktop's quote (`beside.ts`). */
    @Test fun anAnswerIsQuotedWithoutItsMarksAndCutBetweenTwoWords() {
        assertEquals("Done Four files, see the list profile first ls", SideAsk.quote("## Done\n\n- **Four** files, see [the list](https://example.com/a)\n- `profile` first\n\n```sh\nls\n```"))
        val long = SideAsk.quote("word ".repeat(100))
        assertTrue(long.length <= SideAsk.QUOTED && long.endsWith("word"))
        assertEquals("\u201cIt waits.\u201d\n\nWhy?", SideAsk.asking("Why?", "It **waits**."))
        assertEquals("Why?", SideAsk.asking("Why?", null))
    }

    @Test fun theChatBeginsWithTheQuestionAndNotBefore() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        val ask = SideAskModel("c2", "Four of them.", c)
        assertFalse(ask.canSend); assertTrue(c.acts.isEmpty())
        ask.draft = " Which four? "
        val chat = ask.send()!!.chat
        assertEquals(listOf<BoxAct>(BoxAct.SideChat), c.acts)
        assertEquals(listOf(chat to "\u201cFour of them.\u201d\n\nWhich four?"), c.sent.map { it.first to it.second })
        assertEquals("" to null, ask.draft to ask.about)
        assertEquals("c2", c.sessions().first { it.id == chat }.sideOf)
    }

    @Test fun oneThatWasRefusedKeepsTheQuestion() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        c.startRefusal = "Studio is asleep."
        val ask = SideAskModel("c2", "Four of them.", c)
        ask.draft = "Which four?"
        assertNull(ask.send())
        assertEquals(listOf("Studio is asleep.", "Which four?", "Four of them."), listOf(ask.note, ask.draft, ask.about))
    }

    @Test fun anAgentThatCantSaysSoInTheSlashList() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        val can = model("c2", c)
        val cannot = model("c5", c)
        val words = "Gemini can't hold a side chat yet."
        assertTrue(can.asksBeside); assertNull(can.commands.first { it.name == "btw" }.off)
        assertFalse(cannot.asksBeside); assertEquals(words, cannot.commands.first { it.name == "btw" }.off)
        assertFalse("no hint of what can't be done", BoxHint.Btw in BoxHint.can(cannot.box, cannot.commands, running = true))
        cannot.draft = "/btw why?"
        cannot.send()
        assertEquals(words to "/btw why?", cannot.errorText to cannot.draft)
        // Shown beside a bot's conversation there is no page to begin one on.
        assertFalse(model("c2", c, opens = false).asksBeside)
    }
}
