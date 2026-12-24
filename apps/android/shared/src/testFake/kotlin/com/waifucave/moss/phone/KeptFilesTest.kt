package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.KeptFileSamples
import com.waifucave.moss.phone.model.KeptFile
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.model.wordsAlone
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.KeptFiles
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The files the library keeps: a card says when one can't be opened now, and opens again once it can. */
@OptIn(ExperimentalCoroutinesApi::class)
class KeptFilesTest {
    @get:Rule val cache = TemporaryFolder()
    private val files = KeptFileSamples.conversation[1].files
    private val ids = files.mapNotNull { it.file }

    @Test fun aCardSaysWhereAFileIsAndChangesWhenThatEnvironmentIsBack() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val kept = KeptFiles(client)
        val following = launch { kept.follow(ids) }
        runCurrent()
        assertEquals(listOf(null, "On Laptop, which is off", "Deleted from the library"), files.map(kept::word))
        client.keptStates[ids[1]] = KeptFile(ids[1], KeptFile.State.ready, "Laptop")
        advanceTimeBy(KeptFiles.AGAIN_MS + 1)
        assertNull(kept.word(files[1]))
        // Nothing is off any more: it isn't asked again.
        following.join()
    }

    @Test fun aFileThatCouldNotBeFetchedSaysWhy() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = ConversationModel(ConversationModel.Source.OfBot(client.bots().first { it.id == "alpha" }), client)
        model.load()
        val message = model.messages.last()
        assertNull(model.keptFiles.word(message.files[0]))
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.deleted)
        client.failNext = java.io.IOException("off")
        assertNull(model.fetchReplyFile(message.files[0], message, cache.root))
        assertEquals("Deleted from the library", model.keptFiles.word(message.files[0]))
        assertEquals(emptySet<Any>(), model.keptFiles.getting)
    }

    private suspend fun alpha(client: FakeEngineClient) = ConversationModel(ConversationModel.Source.OfBot(client.bots().first { it.id == "alpha" }), client).also { it.load() }

    /** Got once: the second press opens at once, with everything off too, until the file is deleted for every device. */
    @Test fun aFileIsGotOnceAndOpensAgainWithItsEnvironmentOff() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = alpha(client)
        val message = model.messages.last(); val file = message.files[0]; val kept = model.keptFiles
        kept.ask(ids)
        assertEquals("On Studio · 1.2 MB", kept.line(file, message))
        val got = model.fetchReplyFile(file, message, cache.root)
        assertEquals("Trip_plan.pdf", got?.name)
        assertEquals("On this phone · 1.2 MB", kept.line(file, message))
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.away, "Studio")
        kept.ask(ids)
        assertNull("off, and yet it opens", kept.word(file))
        assertEquals(got, model.fetchReplyFile(file, message, cache.root))
        assertEquals(1, client.replyFileRequests.size)
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.deleted)
        kept.ask(ids)
        assertEquals("Deleted from the library", kept.line(file, message))
        assertEquals(false, got?.exists())
    }

    /** The library couldn't take it when it was sent: its card says so, and no press waits for it. A reply's opens from its place. */
    @Test fun aFileTheLibraryHasNotSaysItWasNotKept() = runTest {
        val kept = KeptFiles(FakeEngineClient(FakeEngineClient.Scenario.keptFiles)); val id = "file_" + "9".repeat(32)
        kept.ask(listOf(id))
        val sent = com.waifucave.moss.phone.model.ChatReplyFile(1, "huge.bin", false, "attached", file = id)
        assertEquals("This file wasn't kept", kept.word(sent))
        assertEquals(true, kept.shut(sent))
        assertNull(kept.word(sent.copy(state = "ok")))
        assertEquals(false, kept.shut(sent.copy(state = "ok")))
    }

    /** One file has one size, on both phones and on a Mac: counted in thousands. */
    @Test fun aSizeIsWrittenAsOnTheIPhone() {
        assertEquals(listOf("0 bytes", "999 bytes", "18 KB", "2.3 MB", "48 MB", "1 MB", "1.24 GB", "52.4 MB"),
            listOf(0L, 999, 18_400, 2_310_000, 48_000_000, 999_960, 1_240_000_000, 52_428_800).map(::byteCount))
    }

    /** What the person attached is fetched by its id; their words stand without its place in them. */
    @Test fun whatThePersonAttachedHasACardAndOpens() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = alpha(client)
        val message = model.messages.first(); val file = message.files[1]
        assertEquals("Send me the plan, the photos and last month's list. These are the ones from before.", message.wordsAlone)
        assertEquals("attached", model.fetchReplyFile(file, message, cache.root)?.readText())
        assertEquals(listOf(file.file), client.attachedRequests.map { it.third })
        assertEquals(true, model.keptFiles.shut(com.waifucave.moss.phone.model.ChatReplyFile(3, "old.txt", false, "attached")))
        assertEquals(true, model.keptFiles.shut(com.waifucave.moss.phone.model.ChatReplyFile(4, "film.mov", false, "ok", 65L * 1024 * 1024)))
    }
}
