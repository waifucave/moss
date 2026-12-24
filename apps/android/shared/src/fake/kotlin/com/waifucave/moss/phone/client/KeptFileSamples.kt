package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.model.KeptFile
import com.waifucave.moss.phone.model.LibraryItem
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
    val library = listOf(
        LibraryItem("k." + files[0].id, "Trip plan.pdf", "document", SampleData.now - 50_000, 1_240_000, "Studio", of = "Alpha", kept = listOf(files[0].id)),
        LibraryItem("k." + files[3].id, "Harbour.jpg", "picture", SampleData.now - 60_000, 2_310_000, "Studio", of = "Alpha", attached = true, kept = listOf(files[3].id)),
        LibraryItem("k." + files[1].id, "Photos.zip", "file", SampleData.now - 3_600_000, 48_000_000, "Laptop", off = true, of = "Alpha", kept = listOf(files[1].id)),
        LibraryItem("o.c1.Budget 2027.xlsx", "Budget 2027.xlsx", "sheet", SampleData.now - 86_400_000, 91_000, "Studio", of = "Plan the year"),
        LibraryItem("o.c2.Walkthrough.mp4", "Walkthrough.mp4", "video", SampleData.now - 2 * 86_400_000L, 1_400_000_000, "Studio", of = "Fix the login"),
        LibraryItem("o.c3.Notes from the call.md", "Notes from the call.md", "document", SampleData.now - 9 * 86_400_000L, 5_200, "Laptop", of = "Call with the harbour office"),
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

    private fun state(n: Int, state: KeptFile.State, on: String?, size: Long?) = KeptFile("file_" + "$n".repeat(32), state, on, size)
    /** One file in each state its card has. */
    val states = listOf(state(1, KeptFile.State.ready, "Studio", 1_240_000), state(2, KeptFile.State.ready, "Laptop", 48_000_000), state(3, KeptFile.State.ready, "Laptop", 96_000_000),
        state(4, KeptFile.State.away, "Laptop", null), state(5, KeptFile.State.deleted, null, null))
    val coming = mapOf(states[1].id to com.waifucave.moss.phone.vm.Fetches.Coming(18_000_000, 48_000_000), states[2].id to com.waifucave.moss.phone.vm.Fetches.Coming(61_000_000, 96_000_000, waits = true))
    val statesConversation = listOf(
        ChatMessage("s_alpha#1", MessageRole.user, "Send me everything for the trip.", SampleData.now - 60_000),
        ChatMessage("s_alpha#2", MessageRole.bot, "Here it is.", SampleData.now - 50_000, files = listOf(
            ChatReplyFile(1, "Trip plan.pdf", false, "ok", 1_240_000L, file = states[0].id),
            ChatReplyFile(2, "Photos.zip", false, "ok", 48_000_000L, file = states[1].id),
            ChatReplyFile(3, "Boat ride.mp4", false, "ok", 96_000_000L, file = states[2].id),
            ChatReplyFile(4, "Harbour map.png", false, "ok", file = states[3].id),
            ChatReplyFile(5, "Last year's list.txt", false, "ok", file = states[4].id),
            ChatReplyFile(6, "Whole trip.mov", false, "too_large"),
        )),
    )
}
