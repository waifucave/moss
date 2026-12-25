package com.waifucave.moss.phone.model

import kotlin.math.roundToLong

/** How the move of a session or chat to another of the person's environments stands (`session.moveStatus`). */
data class MoveStand(
    val state: State, val computer: String, val asking: Boolean = false,
    /** `silent`: its agent didn't answer, so the list is from the record. */
    val agent: String? = null, val note: String? = null, val place: String? = null, val worktree: Boolean = false,
    val size: Long? = null, val free: Long? = null, val things: List<Thing> = emptyList(), val step: String? = null, val percent: Int? = null,
    /** The session made of it meanwhile. */
    val copy: String? = null, val root: String? = null, val why: String? = null,
    /** What its agent's own program keeps apart and can't go along, in words. */
    val left: List<String> = emptyList(),
) {
    enum class State { packing, ready, moving, waiting, done, failed, stopped }
    /** One thing that may go along beside the folder and the conversation. [by]: who named it: `agent`, `attached`, `wrote`, `read`, `guess` or `ignored`. */
    data class Thing(val id: String, val name: String, val kind: String, val size: Long, val by: String, val why: String?, val where: String?, val ticked: Boolean) {
        /** What it only read, or a path only named in passing, is folded: it is rarely needed there. */
        val folded: Boolean get() = !ticked && by in setOf("read", "guess", "ignored")
        val says: String? get() = why ?: if (by == "guess") "Only named in the conversation" else where
    }
    /** It still goes on, whichever environment was picked. */
    val underWay: Boolean get() = state != State.done && state != State.failed && state != State.stopped

    companion object {
        /** `1.2 GB`, `340 MB`, `12 KB`. */
        fun words(bytes: Long): String {
            val units = listOf("B", "KB", "MB", "GB", "TB")
            var n = bytes.toDouble()
            var u = 0
            while (n >= 1000 && u < units.size - 1) { n /= 1000; u++ }
            return (if (u > 1 && n < 10) String.format(java.util.Locale.ROOT, "%.1f", n).removeSuffix(".0") else n.roundToLong().toString()) + " " + units[u]
        }
        /** `home/Studio/projects/shop` as the person says it: `projects/shop`. */
        fun placeWords(path: String): String = path.split("/").filter { it.isNotEmpty() }.drop(2).joinToString("/").ifEmpty { path }
    }
}

/** What the person does with a move. */
sealed class MoveAct {
    /** Get ready for it; [asks]: its agent is asked first what it still needs there. Nothing is copied. */
    data class Begin(val to: String, val asks: Boolean) : MoveAct()
    /** Move it, with these things of the list. */
    data class Go(val take: List<String>) : MoveAct()
    data object Stop : MoveAct()
    /** A session of its own from what is known of it while its environment can't be reached; its id comes back. */
    data object Copy : MoveAct()
}
