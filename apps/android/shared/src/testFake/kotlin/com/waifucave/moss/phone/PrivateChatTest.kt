package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.vm.MemoryBarStore
import com.waifucave.moss.phone.vm.SessionsListModel
import com.waifucave.moss.phone.vm.TabBarModel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** A private chat while the phone comes and goes: the environment keeps it for a minute without the phone. */
class PrivateChatTest {
    private class Rig(val fake: FakeEngineClient, val sessions: SessionsListModel, val bar: TabBarModel, val id: String)
    private suspend fun TestScope.begun(): Rig {
        val fake = FakeEngineClient()
        val sessions = SessionsListModel(fake)
        val bar = TabBarModel(fake, sessions, MemoryBarStore(), SampleData.computerName, backgroundScope)
        bar.start(); settle()
        return Rig(fake, sessions, bar, fake.code.startPrivate(SampleData.computerName, null, null)).also { settle() }
    }
    private fun TestScope.settle() { testScheduler.runCurrent(); testScheduler.runCurrent() }

    @Test fun oneIsFoundByItsIdAndStandsInNoList() = runTest {
        val r = begun()
        val chat = requireNotNull(r.sessions.known(r.id))
        assertTrue(chat.isPrivate && chat.chat)
        assertTrue(r.sessions.sessions.none { it.id == r.id }); assertTrue(r.sessions.inLists.none { it.id == r.id })
        assertFalse(r.bar.isOnBar(r.id)); assertFalse(r.sessions.offersDeletion(chat))
    }

    @Test fun afterAShortAbsenceItGoesOnWithTheSameConversation() = runTest {
        val r = begun()
        val conversation = r.bar.conversation(r.sessions.known(r.id)!!)
        r.bar.show(r.id)
        r.fake.code.away(); settle()
        assertNotNull(r.sessions.known(r.id))
        r.fake.code.back(kept = true); settle()
        assertFalse(conversation.gone); assertFalse(r.sessions.privateGone)
        assertSame(conversation, r.bar.conversation(r.sessions.known(r.id)!!))
        assertFalse(r.id in r.sessions.removedIDs)
    }

    @Test fun wordsNotSentYetAreThereWhenItIsTakenUpAgainFromTheStartPage() = runTest {
        val r = begun()
        r.bar.show(r.id)
        r.bar.conversation(r.sessions.known(r.id)!!).draft = "Half a thought"
        r.bar.show(null); settle()
        assertEquals("Half a thought", r.bar.conversation(r.sessions.known(r.id)!!).draft)
        r.bar.show(r.id); r.bar.show(null)
        r.fake.code.closePrivate(r.id); settle()
        assertFalse("kept after it was closed", r.bar.hasConversation(r.id))
    }

    @Test fun oneThatWasDeletedMeanwhileIsClosedAndSaid() = runTest {
        val r = begun()
        val conversation = r.bar.conversation(r.sessions.known(r.id)!!)
        r.bar.show(r.id)
        r.fake.code.away(); settle(); r.fake.code.back(kept = false); settle()
        assertTrue(conversation.gone); assertTrue(r.sessions.privateGone); assertTrue(r.id in r.sessions.removedIDs)
        assertNull(r.sessions.known(r.id))
        r.sessions.saidGone(); assertFalse(r.sessions.privateGone)
    }

    @Test fun oneThePersonClosesIsNotSaidToBeLost() = runTest {
        val r = begun()
        r.fake.code.closePrivate(r.id); settle()
        assertNull(r.sessions.known(r.id)); assertFalse(r.sessions.privateGone); assertTrue(r.id in r.sessions.removedIDs)
    }

    @Test fun anAppThatWasStartedAnewFindsTheOneThatIsStillHeld() = runTest {
        val r = begun()
        val sessions = SessionsListModel(r.fake)
        TabBarModel(r.fake, sessions, MemoryBarStore(), SampleData.computerName, backgroundScope).start(); settle()
        assertEquals(listOf(r.id), sessions.privates.map { it.id })
    }
}
