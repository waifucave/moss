package com.waifucave.moss.phone.model

/**
 * A chat goes on from a message the person wrote anew. All versions of a chat are one chat to them, with [root] in common, the first one.
 * [from]: the version whose message was written anew. [at]: how many records the two share: in each, the person's first message at that
 * place or later is the one with two versions. [files]: the chat's files were changed after that message, and are as they are now.
 */
data class ChatVersion(val root: String, val from: String, val at: Long, val files: Boolean = false)

/** What a chat's versions have in common; a session's own id otherwise. */
val SessionRow.chatRoot: String get() = version?.root ?: id

/** The versions of a chat as every list and the chat itself show them (the desktop's `chat-versions.ts`). */
object ChatVersions {
    /**
     * The sessions with one of each chat's versions: the one shown, else one that waits for the person, else the one last spoken in.
     * A version that has no name yet has the chat's.
     */
    fun oneOfEach(rows: List<SessionRow>, shown: String?): List<SessionRow> {
        if (rows.none { it.version != null }) return rows
        val all = rows.groupBy { it.chatRoot }
        return rows.mapNotNull { row ->
            val versions = all.getValue(row.chatRoot)
            if (versions.size < 2) return@mapNotNull row
            val one = versions.firstOrNull { it.id == shown } ?: versions.firstOrNull { (it.needsYou?.total ?: 0) > 0 } ?: versions.maxBy { it.updatedAt }
            if (one.id != row.id) null else if (!row.title.isNullOrBlank()) row else row.copy(title = versions.firstOrNull { !it.title.isNullOrBlank() }?.title ?: row.title)
        }
    }

    /**
     * A message with versions: the person's first at [at] or later. [ids]: the sessions that hold them, the oldest first; [now]: the one
     * shown. [files]: the chat's files were changed after the message this one was written in place of, and stayed so.
     */
    data class Place(val at: Long, val ids: List<String>, val now: Int, val files: Boolean = false)

    /** Where the shown chat has versions. */
    fun places(shown: String, rows: List<SessionRow>): List<Place> {
        val byId = rows.associateBy { it.id }
        val out = mutableListOf<Place>()
        val seen = mutableSetOf<String>()
        var of = byId[shown]
        var end = Long.MAX_VALUE
        var taken: String? = null
        while (of != null && seen.add(of.id)) {
            val here = of
            val made = rows.filter { it.version?.from == here.id }.sortedWith(compareBy({ it.startedAt }, { it.id }))
            for (at in made.mapNotNull { it.version?.at }.toSet()) {
                if (at > end || (at == end && taken == null)) continue
                val ids = listOf(here.id) + made.filter { it.version?.at == at }.map { it.id }
                val now = if (at == end) ids.indexOf(taken).coerceAtLeast(0) else 0
                out.add(Place(at, ids, now, now > 0 && byId[ids[now]]?.version?.files == true))
            }
            // What stands before the message this version was made at is the other one's.
            end = minOf(end, here.version?.at ?: 0)
            taken = here.id
            of = here.version?.let { byId[it.from] }
        }
        return out.sortedBy { it.at }
    }
}
