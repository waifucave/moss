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
    private fun chat(id: String, title: String?, since: Long) = SessionRow(id, computer = SampleData.computerName, title = title, status = SessionStatus.idle,
        startedAt = ago(since + 200), updatedAt = ago(since), backend = "moss-code", model = "claude-opus", root = "home/chats/$id-7f3a", level = "ask-risky", chat = true)
}
