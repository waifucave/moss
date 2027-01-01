package com.waifucave.moss.phone.model

/**
 * What a person must see on their own message when it waits for the next turn or was dropped (the desktop's
 * `conversation/client/project.ts`, `messages/DeliveryMark.tsx`). The four words live here, in one place.
 */
object DeliveryWords {
    const val seen = "Seen"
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
    data object Taken : Delivery()
    fun visible(kind: ConversationKind, newest: Boolean): Delivery? =
        takeUnless { it == Taken && (kind != ConversationKind.bot || !newest) }

    data object Queued : Delivery()
    data class NotDelivered(val why: String? = null) : Delivery()
    /** The person took it back before the agent had it: it is no message any more, and is not drawn. */
    data object TakenBack : Delivery()

    /** The person's own Stop dropped it (the engine's `why`, trimmed, is `STOPPED_BEFORE_RUN_WHY`). */
    private val stopped: Boolean
        get() = this is NotDelivered && why?.trim() == DeliveryWords.stoppedBeforeRunWhy

    /** The leading words: "Not delivered", or "Not run" for a Stop; `null` for Queued. Only "Not delivered" is in danger tone ([danger]). */
    val word: String?
        get() = when (this) {
            Queued, Taken, TakenBack -> null
            is NotDelivered -> if (stopped) DeliveryWords.notRun else DeliveryWords.notDelivered
        }

    /** What follows the word, after ": ". */
    val detail: String?
        get() = when (this) {
            Queued, Taken, TakenBack -> null
            is NotDelivered -> if (stopped) DeliveryWords.stoppedBeforeRunText else why?.takeIf { it.isNotBlank() }
        }

    /** Whether the words are in danger tone: a message dropped by a fault. One the person stopped ("Not run") is wholly muted. */
    val danger: Boolean
        get() = this is NotDelivered && !stopped

    /** The whole line, as it is read aloud. */
    val label: String
        get() = when (this) {
            Taken -> DeliveryWords.seen
            Queued -> DeliveryWords.queued
            TakenBack -> ""
            is NotDelivered -> listOfNotNull(word, detail).joinToString(": ")
        }
}

/** How `message_delivery` says messages stand now. */
enum class DeliveryChange { taken, waiting, notDelivered, takenBack }

/** A mark that changed on a message already shown: its seq, and its mark now (`null`: none). */
data class MarkChange(val seq: Long, val mark: Delivery?)

/**
 * The marks of one conversation's messages over the log's events, in the desktop's rules (`DeliveryLog`, `apps/moss/src/main/engine.ts`):
 * a message that arrived `queued` is Queued; `taken` is the acknowledgement, and replaces earlier marks; a `turn_started` naming it is the same from an
 * environment or a log that doesn't tell the two apart, else it only ends the waiting; `waiting` makes it Queued;
 * `not_delivered` drops it with the engine's why. Messages are named by the seq of the event they were first shown as. What each event
 * said is kept, by message (`said`), whether or not the message is shown: the latest event by its own seq wins, whichever page of the log
 * it was read with, and a message read again from an older page never gets back a mark a newer event settled.
 */
class DeliveryTracker(private val cap: Int = 4000, recordTaken: Boolean = false) {
    private val acknowledged = if (recordTaken) Delivery.Taken else null
    private class Said(val at: Long, val mark: Delivery?)

    /** Each shown message's mark as it arrived. */
    private val shown = LinkedHashMap<Long, Delivery?>()
    private val said = LinkedHashMap<Long, Said>()

    /** A message was shown (again): its mark now, from what the events said, else from how it arrived. */
    fun message(seq: Long, queued: Boolean): Delivery? {
        shown.remove(seq)
        shown[seq] = if (queued) Delivery.Queued else null
        trim(shown)
        return mark(seq)
    }

    fun mark(seq: Long): Delivery? = said[seq]?.mark ?: if (said.containsKey(seq)) null else shown[seq]

    /** A turn started (event [at]) with these messages: only MOSS keeps the acknowledgement. [tellsSent]: they wait no longer, and a `taken` comes once
     *  their request went out to the model; none for one that never did. */
    fun turnStarted(seqs: List<Long>, at: Long, tellsSent: Boolean = false): List<MarkChange> = seqs.mapNotNull { apply(it, at, if (tellsSent) null else acknowledged) }

    fun delivery(seqs: List<Long>, change: DeliveryChange, why: String?, at: Long): List<MarkChange> = seqs.mapNotNull {
        apply(it, at, when (change) {
            DeliveryChange.taken -> acknowledged
            DeliveryChange.waiting -> Delivery.Queued
            DeliveryChange.takenBack -> Delivery.TakenBack
            DeliveryChange.notDelivered -> Delivery.NotDelivered(why?.trim()?.takeIf { w -> w.isNotEmpty() })
        })
    }

    private fun apply(seq: Long, at: Long, mark: Delivery?): MarkChange? {
        val before = said[seq]
        if (before != null && before.at > at) return null
        val was = mark(seq)
        said.remove(seq)
        said[seq] = Said(at, mark)
        trim(said)
        return if (shown.containsKey(seq) && mark != was) MarkChange(seq, mark) else null
    }

    private fun <V> trim(m: LinkedHashMap<Long, V>) {
        while (m.size > cap) { val k = m.keys.iterator().next(); m.remove(k) }
    }
}
