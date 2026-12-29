package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.vm.HostDraftStore
import com.waifucave.moss.phone.vm.MemoryBarStore
import com.waifucave.moss.phone.vm.SessionsListModel
import com.waifucave.moss.phone.vm.TabBarModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Words not yet sent go when their session or bot is deleted, or the phone no longer has their environment. */
class DraftsGoTest {
    private val fake = FakeEngineClient(Scenario.multiHost)
    private val store = HostDraftStore()

    private fun write(host: String, session: String) {
        store.setDraft("half a thought", host, session)
        store.setQuote("what was quoted", host, session)
    }

    private fun gone(host: String, session: String) {
        assertEquals("", store.draft(host, session))
        assertNull(store.quote(host, session))
    }

    private fun kept(host: String, session: String) {
        assertEquals("half a thought", store.draft(host, session))
        assertEquals("what was quoted", store.quote(host, session))
    }

    private suspend fun inUse() = fake.hosts().first { it.isActive }.id

    @Test fun aDeletedSessionsWordsAndQuoteGo() = runTest {
        val host = inUse()
        write(host, "c2"); write(host, "c3")
        store.follow(EngineEvent.SessionRemoved("c2"), fake, host)
        gone(host, "c2"); kept(host, "c3")
    }

    @Test fun theBarTakesADeletedSessionsQuoteWithItsDraft() = runTest {
        val bar = TabBarModel(fake, SessionsListModel(fake), MemoryBarStore(), SampleData.computerName, backgroundScope, hostID = "default", draftStore = store)
        write("default", "c2")
        bar.apply(EngineEvent.SessionRemoved("c2"))
        gone("default", "c2")
    }

    @Test fun aDeletedBotsWordsGo() = runTest {
        val host = inUse()
        val (deleted, other) = fake.bots().let { it[0] to it[1] }
        write(host, deleted.mainSession); write(host, other.mainSession)
        fake.removeBot(deleted.id)
        store.follow(EngineEvent.BotRemoved(deleted.id), fake, host)
        gone(host, deleted.mainSession); kept(host, other.mainSession)
    }

    @Test fun whatWasDeletedWhileTheAppWasEndedGoesOnceTheComputerSaysWhatItHas() = runTest {
        val host = inUse()
        val session = fake.sessions().first().id
        val bot = fake.bots().first().mainSession
        write(host, "deleted-while-ended"); write(host, session); write(host, bot)
        store.follow(EngineEvent.Connection(ConnectionState.Connected), fake, host)
        gone(host, "deleted-while-ended"); kept(host, session); kept(host, bot)
    }

    @Test fun nothingGoesWhileTheComputerDoesNotSayWhatItHas() = runTest {
        val host = inUse()
        write(host, "c2")
        val silent = object : EngineClient by fake { override suspend fun sessions() = throw IllegalStateException("not reached") }
        store.follow(EngineEvent.Connection(ConnectionState.Connected), silent, host)
        kept(host, "c2")
    }

    @Test fun theWordsOfAnEnvironmentThePhoneNoLongerHasGo() = runTest {
        val host = inUse()
        write(host, "c2"); write("left-behind", "c2")
        store.follow(EngineEvent.HostsChanged, fake, host)
        gone("left-behind", "c2"); kept(host, "c2")
    }

    @Test fun aPrivateChatsWordsAreNotHeld() = runTest {
        val one = FakeEngineClient()
        val sessions = SessionsListModel(one)
        val bar = TabBarModel(one, sessions, MemoryBarStore(), SampleData.computerName, backgroundScope, hostID = "default", draftStore = store)
        bar.start(); testScheduler.runCurrent(); testScheduler.runCurrent()
        val id = one.code.startPrivate(SampleData.computerName, null, null)
        testScheduler.runCurrent(); testScheduler.runCurrent()
        val chat = bar.conversation(sessions.known(id)!!)
        chat.draft = "only between us"
        chat.replyTo(ChatMessage("said", MessageRole.agent, "and this", SampleData.now))
        assertEquals("", store.draft("default", id))
        assertNull(store.quote("default", id))
    }

    @Test fun nothingGoesWhenAnotherEnvironmentWasTakenUpWhileTheComputerWasAsked() = runTest {
        val host = inUse()
        val bot = fake.bots().first().mainSession
        write(host, bot)
        val other = fake.hosts().first { !it.isActive }.id
        val switching = object : EngineClient by fake { override suspend fun sessions() = fake.sessions().also { fake.selectHost(other) } }
        store.follow(EngineEvent.Connection(ConnectionState.Connected), switching, host)
        kept(host, bot)
    }
}
