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

@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.Config(sdk = [35])
class ReplyViewerTest {
    @Test fun anOpenedReplyUsesTheViewerAndAReadOnlyContentUri() {
        val ctx = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val dir = java.io.File(ctx.cacheDir, "reply-files/test").apply { mkdirs() }
        val file = java.io.File(dir, "report.pdf").apply { writeText("Report") }
        val intent = com.waifucave.moss.phone.ui.replyViewer(ctx, file, false)
        assertEquals(android.content.Intent.ACTION_VIEW, intent.action)
        assertEquals("application/pdf", intent.type)
        assertEquals(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION, intent.flags)
        val uri = requireNotNull(intent.data)
        assertEquals("content", uri.scheme)
        assertEquals(ctx.packageName + ".replyfiles", uri.authority)
        assertEquals("Report", ctx.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() })
    }
}
