package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.KeptFileSamples
import com.waifucave.moss.phone.model.KeptFile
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
        assertNotNull(model.fetchReplyFile(message.files[0], message, cache.root))
        assertNull(model.keptFiles.word(message.files[0]))
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.deleted)
        client.failNext = java.io.IOException("off")
        assertNull(model.fetchReplyFile(message.files[0], message, cache.root))
        assertEquals("Deleted from the library", model.keptFiles.word(message.files[0]))
        assertEquals(emptySet<Any>(), model.keptFiles.getting)
    }
}
