package com.waifucave.moss.phone.model

/**
 * What a person must see on their own message when it waits for the next turn or was dropped (the desktop's
 * `conversation/client/project.ts`, `messages/DeliveryMark.tsx`). The four words live here, in one place.
 */
object DeliveryWords {
    const val queued = "Queued"
    const val notDelivered = "Not delivered"
    const val notRun = "Not run"
    const val interrupted = "Interrupted"

    /** The engine's `why` when the person's Stop dropped a queued message (`STOPPED_BEFORE_RUN_WHY`, protocol `sessions.ts`). */
    const val stoppedBeforeRunWhy = "you pressed Stop before this ran"
    /** The phone's own wording after "Not run: " for that one why. */
    const val stoppedBeforeRunText = "you pressed Stop before it ran"

    /** "Codex wasn't started: <reason>" (a bot's agent start the engine refused). */
    fun agentNotStarted(backend: String, reason: String) = "$backend wasn't started: $reason"
}

/** A mark on the person's own message: it waits for the next turn, or it was dropped. No mark: nothing is drawn. */
sealed class Delivery {
    data object Queued : Delivery()
    data class NotDelivered(val why: String? = null) : Delivery()

    /** The words in danger tone ("Not delivered", "Not run"); `null` for Queued. */
    val word: String?
        get() = when (this) {
            Queued -> null
            is NotDelivered -> if (why == DeliveryWords.stoppedBeforeRunWhy) DeliveryWords.notRun else DeliveryWords.notDelivered
        }

    /** What follows the word, after ": ". */
    val detail: String?
        get() = when (this) {
            Queued -> null
            is NotDelivered -> if (why == DeliveryWords.stoppedBeforeRunWhy) DeliveryWords.stoppedBeforeRunText else why?.takeIf { it.isNotBlank() }
        }

    /** The whole line, as it is read aloud. */
    val label: String
        get() = when (this) {
            Queued -> DeliveryWords.queued
            is NotDelivered -> listOfNotNull(word, detail).joinToString(": ")
        }
}

/** How `message_delivery` says messages stand now. */
enum class DeliveryChange { taken, waiting, notDelivered }

/** A mark that changed on a message already shown: its seq, and its mark now (`null`: none). */
data class MarkChange(val seq: Long, val mark: Delivery?)

/**
 * The marks of one conversation's messages over the log's events, in the desktop's rules (`project.ts`): a message that
 * arrived `queued` is Queued; `taken` and a `turn_started` naming it clear a Queued mark; `waiting` makes it Queued;
 * `not_delivered` drops it with the engine's why. Messages are named by the seq of the event they were first shown as.
 * A change that names a message not shown yet is kept (bounded) and applies when it is: pages are read newest first.
 */
class DeliveryTracker(private val cap: Int = 2000) {
    private val marks = LinkedHashMap<Long, Delivery?>()
    private val early = LinkedHashMap<Long, Delivery?>()

    /** A message was shown: its mark now (a change read before it, else from how it arrived). */
    fun message(seq: Long, queued: Boolean): Delivery? {
        val m = if (early.containsKey(seq)) early.remove(seq) else if (queued) Delivery.Queued else null
        marks[seq] = m
        trim(marks)
        return m
    }

    fun mark(seq: Long): Delivery? = marks[seq]

    /** A turn started with these messages: no longer queued. */
    fun turnStarted(seqs: List<Long>, history: Boolean = false): List<MarkChange> = seqs.mapNotNull { clear(it, history) }

    fun delivery(seqs: List<Long>, change: DeliveryChange, why: String?, history: Boolean = false): List<MarkChange> = seqs.mapNotNull {
        when (change) {
            DeliveryChange.taken -> clear(it, history)
            DeliveryChange.waiting -> set(it, Delivery.Queued, history)
            DeliveryChange.notDelivered -> set(it, Delivery.NotDelivered(why?.takeIf { w -> w.isNotBlank() }), history)
        }
    }

    private fun clear(seq: Long, history: Boolean): MarkChange? =
        if (marks.containsKey(seq)) { if (marks[seq] == Delivery.Queued) set(seq, null, history) else null } else set(seq, null, history)

    private fun set(seq: Long, mark: Delivery?, history: Boolean): MarkChange? {
        if (marks.containsKey(seq)) {
            if (marks[seq] == mark) return null
            marks[seq] = mark
            return MarkChange(seq, mark)
        }
        // Not shown yet: a page read newest first holds the newer change; an older page's must not override it.
        if (!(history && early.containsKey(seq))) { early[seq] = mark; trim(early) }
        return null
    }

    private fun trim(m: LinkedHashMap<Long, Delivery?>) {
        while (m.size > cap) { val k = m.keys.iterator().next(); m.remove(k) }
    }
}
