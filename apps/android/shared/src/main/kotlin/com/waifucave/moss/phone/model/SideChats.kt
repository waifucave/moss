package com.waifucave.moss.phone.model

/**
 * The side chats of an environment's sessions. A side chat stands beside a coding session: the person asks there while the session's
 * agent works on, and it only reads. It is its session's, never one of its own.
 */
class SideChats(rows: List<SessionRow> = emptyList()) {
    private val bySession = rows.filter { it.sideOf != null }.groupBy { it.sideOf }
        .mapValues { (_, chats) -> chats.sortedWith(compareByDescending<SessionRow> { it.updatedAt }.thenBy { it.id }) }

    /** A session's side chats, the one last used first. */
    fun of(session: String): List<SessionRow> = bySession[session].orEmpty()
    /** The ones that need the person. */
    fun waiting(session: String): List<SessionRow> = of(session).filter { (it.needsYou?.total ?: 0) > 0 }
    /** The session a side chat stands beside; `null` for a row that is no side chat. */
    fun sessionOf(chat: String): String? = bySession.entries.firstOrNull { (_, chats) -> chats.any { it.id == chat } }?.key

    /** The sessions themselves, each saying what its side chats need of the person too. */
    fun speakFor(rows: List<SessionRow>): List<SessionRow> = rows.filter { it.sideOf == null }.map { row ->
        val asks = waiting(row.id).mapNotNull { it.needsYou }
        if (asks.isEmpty()) row
        else row.copy(needsYou = NeedsYou((row.needsYou?.cards ?: 0) + asks.sumOf { it.cards }, (row.needsYou?.questions ?: 0) + asks.sumOf { it.questions }))
    }
}

/** A side chat's name: what it was asked, once the environment has named it. */
val SessionRow.sideTitle: String get() = title?.trim()?.takeIf { it.isNotEmpty() } ?: "Side chat"
