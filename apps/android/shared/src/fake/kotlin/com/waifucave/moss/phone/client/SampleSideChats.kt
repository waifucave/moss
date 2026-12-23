package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*

/** Two side chats beside the session c1: one asks the person something, one has answered. */
object SampleSideChats {
    val sessions: List<SessionRow> = listOf(
        SessionRow("side1", computer = SampleData.computerName, title = "How many runs have passed", status = SessionStatus.idle, startedAt = SampleData.ago(500), updatedAt = SampleData.ago(60),
            backend = "claude-code", model = "claude-opus", root = "home/Studio/moss", needsYou = NeedsYou(0, 1), level = "read-only", sideOf = "c1"),
        SessionRow("side2", computer = SampleData.computerName, title = "Why the test waits", status = SessionStatus.idle, startedAt = SampleData.ago(1400), updatedAt = SampleData.ago(1300),
            backend = "claude-code", model = "claude-opus", root = "home/Studio/moss", level = "read-only", sideOf = "c1"),
    )
}
