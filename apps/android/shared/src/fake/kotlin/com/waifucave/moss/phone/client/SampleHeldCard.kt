package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*

/** A coding session that waits with a card about a folder: here, or on an environment whose MOSS is too old to hand it on. */
object SampleHeldCard {
    fun sessions(there: Boolean): List<SessionRow> = SampleData.sessions.map {
        if (it.id != "c1") it.copy(needsYou = null)
        else it.copy(title = "Settings as forms", status = SessionStatus.idle, needsYou = NeedsYou(1, 0),
            computer = if (there) "Laptop" else it.computer, root = if (there) "home/Laptop/moss" else it.root)
    }
    fun card(away: Boolean): Card = SampleData.cards.first { it.id == "card_9f8e7d6c" }.copy(session = "c1")
        .let { if (away) it.copy(computer = "Laptop", away = "Laptop", fields = it.fields + ("computer" to SealedValue.Text("Laptop"))) else it }
    fun answer(n: Int) = ChatMessage("c1#${100 + n}", MessageRole.agent,
        "Section $n is done, and its tests pass. It saves by itself now, so the old button has nothing left to do there.", SampleData.now)
}
