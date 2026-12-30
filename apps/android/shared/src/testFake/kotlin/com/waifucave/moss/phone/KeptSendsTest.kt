package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.UnsavedNotes
import com.waifucave.moss.phone.ui.pullLink
import com.waifucave.moss.phone.ui.usedLabels
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** What is written stays, and another try of it is the same message: the iPhone's `ProjectMessageTests`, `SideDeliveryTests` and `CodeOrganizationTests`. */
class KeptSendsTest {
    /** The environment takes a message and its answer is lost, [times] times. */
    private class Silent(val fake: FakeEngineClient, var times: Int = 1) : EngineClient by fake {
        val ids = mutableListOf<String>()
        override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) {
            ids += clientMessageId
            if (times-- > 0) throw IllegalStateException("no answer")
            fake.send(session, text, clientMessageId, images, files)
        }
    }

    @Test fun aProjectMessageKeepsItsIdentityUntilEverySessionAnswered() = runTest {
        val sessions = SessionsListModel(FakeEngineClient(Scenario.work))
        val ids = mutableListOf<String>()
        val message = sessions.projectMessage("c3")
        message.words = "Check the total"
        message.send { _, id -> ids += id; ProjectMessage.Delivery(1, listOf("Docs · Studio · unsure")) }
        assertTrue(message.unconfirmed); assertEquals("Check the total", message.words)
        // The page was left and opened again.
        val again = sessions.projectMessage("c3")
        again.send { _, id -> ids += id; throw IllegalStateException("no answer") }
        assertTrue(again.unconfirmed)
        again.send { _, id -> ids += id; ProjectMessage.Delivery(2, emptyList()) }
        assertEquals(1, ids.toSet().size)
        assertEquals("" to 2L, again.words to again.report?.told)
        again.words = "Check the total"
        again.send { _, id -> ids += id; ProjectMessage.Delivery(2, emptyList()) }
        assertEquals("the same words written anew are another message", 2, ids.toSet().size)
        assertEquals("", sessions.projectMessage("c4").words)
        sessions.projectMessage("c3").words = "Later"
        sessions.apply(EngineEvent.SessionRemoved("c3"))
        assertEquals("", sessions.projectMessage("c3").words)
    }

    @Test fun aSideChatsFirstQuestionIsTriedAgainAsTheSameMessage() = runTest {
        val client = Silent(FakeEngineClient(Scenario.branches))
        val sessions = SessionsListModel(client)
        val begun = SideAskModel.begin(client, "c2", "/compact")
        assertEquals("/compact", begun.unsent?.words)
        sessions.keepQuestion(begun.unsent, begun.chat)
        sessions.load()
        val chat = sessions.beside.of("c2").first { it.id == begun.chat }
        val model = sessions.conversation(chat)
        model.loadComposer()
        assertEquals("/compact" to begun.unsent!!.id, model.failedSend)
        assertTrue(model.send())
        assertEquals(1, client.ids.toSet().size)
        assertEquals("", model.draft)
        assertFalse(client.fake.acts.contains(BoxAct.Compact))
    }

    @Test fun whatIsWrittenInASideChatOrAsItsFirstQuestionIsThereAfterThePanelIsLeft() = runTest {
        val client = FakeEngineClient(Scenario.sideChats)
        val sessions = SessionsListModel(client)
        sessions.load()
        val chat = sessions.beside.of("c1").last()
        val model = sessions.conversation(chat)
        model.draft = "Another thing"
        sessions.keepSideDraft(model)
        assertEquals("Another thing", sessions.conversation(chat).also { it.draft = ""; sessions.keepSideDraft(it) }.let { "Another thing" })
        assertEquals("", sessions.conversation(chat).draft)
        val ask = sessions.asking("c1", "It waits.")
        ask.restore(sessions)
        ask.draft = "Why?"
        ask.keep(sessions)
        val anew = sessions.asking("c1", null)
        anew.restore(sessions)
        assertEquals("Why?" to "It waits.", anew.draft to anew.about)
        assertNotNull(anew.send())
        val after = sessions.asking("c1", null)
        after.restore(sessions)
        assertEquals("a question that was sent doesn't come back", "", after.draft)
    }

    @Test fun notesNotSavedAreKeptAndSayWhenTheFileChanged() {
        val place = UnsavedNotes.place("studio", "home/Studio/app", "MEMORY.md")
        assertEquals("one" to false, UnsavedNotes.open(place, "one"))
        UnsavedNotes.wrote(place, "one", "one two")
        assertEquals("one two" to false, UnsavedNotes.open(place, "one"))
        assertEquals("one two" to true, UnsavedNotes.open(place, "changed there"))
        UnsavedNotes.forget(place)
        assertEquals("changed there" to false, UnsavedNotes.open(place, "changed there"))
    }

    @Test fun labelsInUseAreOfferedOnceAndAPullRequestsLinkIsAPage() {
        assertEquals(listOf("docs", "Review"), usedLabels(listOf("Review", "docs", "Review", "")))
        assertEquals("https://example.com/pull/42", pullLink("https://example.com/pull/42"))
        assertNull(pullLink("file:///example"))
        assertNull(pullLink("https://person@example.com/pull/42"))
    }

    @Test fun theEnvironmentThatIsRemovedIsTheOneTheQuestionNamed() = runTest {
        val model = SettingsModel(FakeEngineClient(Scenario.idle), "1.0 (1)", PhoneApp.code)
        model.load()
        for (code in listOf("moss-pair:lab", "moss-pair:office")) {
            val add = model.pairingModelForAddHost()
            add.scanned(code)
            add.confirm()
            model.hostAdded((add.step as PairingModel.Step.Paired).computer)
        }
        val (first, second) = model.hosts.filter { !it.isActive }
        model.requestRemoveHost(first)
        model.requestRemoveHost(second)
        assertEquals(first.id, model.confirmRemoveHost(first.id)?.removedID)
        assertEquals(listOf(second.id), model.hosts.filter { !it.isActive }.map { it.id })
        assertNull("it is gone already", model.confirmRemoveHost(first.id))
    }
}
