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
        LibraryItem("k." + files[0].id, "Trip plan.pdf", "document", SampleData.now - 50_000, 1_240_000, "Studio", of = "Alpha", bot = "alpha", kept = listOf(files[0].id)),
        LibraryItem("k." + files[3].id, "Harbour.jpg", "picture", SampleData.now - 60_000, 2_310_000, "Studio", of = "Alpha", bot = "alpha", attached = true, kept = listOf(files[3].id)),
        LibraryItem("k." + files[1].id, "Photos.zip", "file", SampleData.now - 3_600_000, 48_000_000, "Laptop", off = true, of = "Alpha", bot = "alpha", kept = listOf(files[1].id)),
        LibraryItem("o.c1.Budget 2027.xlsx", "Budget 2027.xlsx", "sheet", SampleData.now - 86_400_000, 91_000, "Studio", of = "Plan the year", session = "c1"),
        LibraryItem("o.c2.Walkthrough.mp4", "Walkthrough.mp4", "video", SampleData.now - 2 * 86_400_000L, 1_400_000_000, "Studio", of = "Fix the login", session = "c2"),
        LibraryItem("o.c3.Notes from the call.md", "Notes from the call.md", "document", SampleData.now - 9 * 86_400_000L, 5_200, "Laptop", of = "Call with the harbour office", session = "c3"),
    )
    /** The small picture of the one the person sent there. */
    val small: ByteArray = java.util.Base64.getDecoder().decode(
        "/9j/4AAQSkZJRgABAQAASABIAAD/4QCARXhpZgAATU0AKgAAAAgABAEaAAUAAAABAAAAPgEbAAUAAAABAAAARgEoAAMAAAABAAIAAIdpAAQAAAABAAAATgAAAAAAAABIAAAAAQAAAEgA" +
        "AAABAAOgAQADAAAAAQABAACgAgAEAAAAAQAAAGCgAwAEAAAAAQAAAEgAAAAA/+0AOFBob3Rvc2hvcCAzLjAAOEJJTQQEAAAAAAAAOEJJTQQlAAAAAAAQ1B2M2Y8AsgTpgAmY7PhCfv/A" +
        "ABEIAEgAYAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQz" +
        "YnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX" +
        "2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJ" +
        "IzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfI" +
        "ycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2wBDAAQEBAQEBAYEBAYJBgYGCQwJCQkJDA8MDAwMDA8SDw8PDw8PEhISEhISEhIVFRUVFRUZGRkZGRwcHBwcHBwcHBz/2wBDAQQF" +
        "BQcHBwwHBwwdFBAUHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR3/3QAEAAb/2gAMAwEAAhEDEQA/APpSiiivrj8/CiiigAooooAKKKKACiii" +
        "gAooooA//9D6Uooor64/PwooooAKKKKACiiigAooooAKKKKAP//R+lKK+MaK+29j5nwnsz7Oor4xoo9j5h7M+zqK+MaKPY+YezPs6ivjGij2PmHsz7Oor4xoo9j5h7M+zqK+MaKPY+Ye" +
        "zP/S4WivoD/hCfDH/Pl/5Ek/+Ko/4Qnwx/z5f+RJP/iq9H/WjCfyy+5f5nkf2JiP5l+P+R8/0V9Af8IT4Y/58v8AyJJ/8VR/whPhj/ny/wDIkn/xVH+tGE/ll9y/zD+xMR/Mvx/yPn+i" +
        "voD/AIQnwx/z5f8AkST/AOKo/wCEJ8Mf8+X/AJEk/wDiqP8AWjCfyy+5f5h/YmI/mX4/5Hz/AEV9Af8ACE+GP+fL/wAiSf8AxVH/AAhPhj/ny/8AIkn/AMVR/rRhP5Zfcv8AMP7ExH8y" +
        "/H/I+f6K+gP+EJ8Mf8+X/kST/wCKo/4Qnwx/z5f+RJP/AIqj/WjCfyy+5f5h/YmI/mX4/wCR8/0V9Af8IT4Y/wCfL/yJJ/8AFUf8IT4Y/wCfL/yJJ/8AFUf60YT+WX3L/MP7ExH8y/H/" +
        "ACP/0/cKKKK+FPcCiiigAooooAKKKKACiiigAooooA//2Q==",
    )
    val conversation = listOf(
        ChatMessage("s_alpha#1", MessageRole.user, "Send me the plan, the photos and last month's list. These are the ones from before. [Image #1] [File #1]", SampleData.now - 60_000, files = listOf(
            ChatReplyFile(1, "Harbour.jpg", true, "attached", file = files[3].id, shown = ChatReplyFile.Shown(1600, 1200)),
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
