package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ReplyFileTest {
    @get:Rule val cache = TemporaryFolder()

    @Test fun anOpenedFileStaysBoundToItsMessageEvenWithTheSameFilename() = runTest {
        val client = FakeEngineClient()
        val session = SampleData.sessions.first { it.id == "c1" }
        val model = ConversationModel(ConversationModel.Source.OfSession(session), client)
        val file = ChatReplyFile(1, "Notes.txt", false, "ok")
        val rows = listOf(14, 15).map { seq ->
            client.replyFileBytes["c1#$seq#1"] = "page $seq".toByteArray()
            ChatMessage("c1#$seq", MessageRole.agent, "", seq.toLong(), files = listOf(file))
        }
        client.setConversation("c1", rows)
        model.load()
        val first = requireNotNull(model.fetchReplyFile(file, rows[0], cache.root))
        val next = requireNotNull(model.fetchReplyFile(file, rows[1], cache.root))
        assertEquals("page 14", first.readText())
        assertEquals("page 15", next.readText())
        assertNotEquals(first, next)
        assertEquals(listOf(Triple("c1", 14L, 1), Triple("c1", 15L, 1)), client.replyFileRequests)
    }
}
