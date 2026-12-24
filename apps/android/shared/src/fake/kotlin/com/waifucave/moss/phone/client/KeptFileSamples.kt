package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.model.KeptFile
import com.waifucave.moss.phone.model.MessageRole

/** Files the library keeps, as a bot's conversation shows them. */
object KeptFileSamples {
    val files = listOf(
        KeptFile("file_" + "a".repeat(32), KeptFile.State.ready, "Studio", 1_240_000),
        KeptFile("file_" + "b".repeat(32), KeptFile.State.away, "Laptop"),
        KeptFile("file_" + "c".repeat(32), KeptFile.State.deleted),
        KeptFile("file_" + "d".repeat(32), KeptFile.State.ready, "Studio", 2_310_000),
        KeptFile("file_" + "e".repeat(32), KeptFile.State.ready, "Laptop", 18_400),
    )
    val conversation = listOf(
        ChatMessage("s_alpha#1", MessageRole.user, "Send me the plan, the photos and last month's list. These are the ones from before. [Image #1] [File #1]", SampleData.now - 60_000, files = listOf(
            ChatReplyFile(1, "Harbour.jpg", true, "attached", file = files[3].id),
            ChatReplyFile(2, "Packing list.docx", false, "attached", file = files[4].id),
        )),
        ChatMessage("s_alpha#2", MessageRole.bot, "Here they are.", SampleData.now - 50_000, files = listOf(
            ChatReplyFile(1, "Trip plan.pdf", false, "ok", 1_240_000, file = files[0].id),
            ChatReplyFile(2, "Photos.zip", false, "ok", 48_000_000, file = files[1].id),
            ChatReplyFile(3, "List for November.txt", false, "ok", 2_300, file = files[2].id),
        )),
    )
}
