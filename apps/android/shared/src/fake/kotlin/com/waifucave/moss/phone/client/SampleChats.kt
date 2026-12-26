package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.client.SampleData.ago
import com.waifucave.moss.phone.model.*

/** Two chats beside the sessions in folders: each has a folder of its own, whose name says nothing. */
object SampleChats {
    val sessions: List<SessionRow> get() = listOf(chat("chat1", "Costs of the trip", 60), chat("chat2", null, 400)) + SampleData.sessions.map { it.copy(needsYou = null) }
    val messages: List<ChatMessage> get() = listOf(
        ChatMessage("chat1#1", MessageRole.user, "What does a week by train to the coast cost for two?", ago(180)),
        ChatMessage("chat1#4", MessageRole.agent, "About 640 euros: 180 for the train, 390 for a simple room and 70 for local buses.", ago(60)),
    )
    /** The first chat, with a second message, and a version of it from that message, written anew. */
    val versions: List<SessionRow> get() = listOf(sessions[0], sessions[1].copy(computer = "Workstation")) + chat("chat1b", null, 20).copy(version = ChatVersion("chat1", "chat1", 6, files = true), branchOf = "chat1") + sessions.drop(2)
    fun moveReady(computer: String, chat: Boolean) = MoveStand(MoveStand.State.ready, computer, agent = if (chat) "unasked" else "answered",
        place = "home/$computer/" + if (chat) "chats/chat1-7f3a" else "website", size = if (chat) 1_240_000 else 340_000_000, free = 212_000_000_000,
        things = if (chat) emptyList() else listOf(
            MoveStand.Thing("home/Studio/Downloads/brand", "brand", "folder", 48_000_000, "agent", "The pictures the pages use", "Downloads", true),
            MoveStand.Thing("home/Studio/Desktop/notes.md", "notes.md", "file", 12_000, "read", null, "Desktop", false)))
    val more: List<ChatMessage> get() = messages + listOf(
        ChatMessage("chat1#7", MessageRole.user, "And by car?", ago(50)),
        ChatMessage("chat1#10", MessageRole.agent, "About 590 euros: 130 for fuel and parking, 390 for the room and 70 for buses.", ago(45)),
    )
    val anew: List<ChatMessage> get() = messages.map { it.copy(id = it.id.replace("chat1#", "chat1b#")) } + listOf(
        ChatMessage("chat1b#8", MessageRole.user, "And for four people?", ago(30)),
        ChatMessage("chat1b#11", MessageRole.agent, "About 1,170 euros: 360 for the train, 670 for two simple rooms and 140 for local buses.", ago(20)),
    )
    private fun chat(id: String, title: String?, since: Long) = SessionRow(id, computer = SampleData.computerName, title = title, status = SessionStatus.idle,
        startedAt = ago(since + 200), updatedAt = ago(since), backend = "moss-code", model = "claude-opus", root = "home/chats/$id-7f3a", level = "ask-risky", chat = true)
}
