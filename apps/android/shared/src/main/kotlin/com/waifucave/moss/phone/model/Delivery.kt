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

    /** Whether the words are in danger tone: a message dropped by a fault. One the person stopped ("Not run") is wholly muted. */
    val danger: Boolean
        get() = this is NotDelivered && why != DeliveryWords.stoppedBeforeRunWhy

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
 * The marks of one conversation's messages over the log's events, in the desktop's rules (`DeliveryLog`, `apps/moss/src/main/engine.ts`):
 * a message that arrived `queued` is Queued; `taken` and a `turn_started` naming it lift a Queued mark (a turn's start only lifts: it
 * never puts a mark back or says a message was dropped); `waiting` makes it Queued; `not_delivered` drops it with the engine's why.
 * Messages are named by the seq of the event they were first shown as. The latest event by its own seq wins, whichever page of the log
 * it was read with: a later-read older event never overrides a newer one. A change naming a message not shown yet is kept (bounded)
 * and applies when it is: pages are read newest first.
 */
class DeliveryTracker(private val cap: Int = 2000) {
    private class State(val mark: Delivery?, val at: Long)
    /** What an event said: the mark it sets, or (`lift`) only that a Queued mark goes. */
    private class Said(val at: Long, val mark: Delivery?, val lift: Boolean)

    private val marks = LinkedHashMap<Long, State>()
    private val early = LinkedHashMap<Long, Said>()

    /** A message was shown: its mark now (a change read before it, else from how it arrived). */
    fun message(seq: Long, queued: Boolean): Delivery? {
        marks[seq] = State(if (queued) Delivery.Queued else null, seq)
        trim(marks)
        early.remove(seq)?.let { apply(seq, it) }
        return marks[seq]?.mark
    }

    fun mark(seq: Long): Delivery? = marks[seq]?.mark

    /** A turn started (event [at]) with these messages: a Queued mark on each goes. */
    fun turnStarted(seqs: List<Long>, at: Long): List<MarkChange> = seqs.mapNotNull { apply(it, Said(at, null, lift = true)) }

    fun delivery(seqs: List<Long>, change: DeliveryChange, why: String?, at: Long): List<MarkChange> = seqs.mapNotNull {
        apply(it, when (change) {
            DeliveryChange.taken -> Said(at, null, lift = true)
            DeliveryChange.waiting -> Said(at, Delivery.Queued, lift = false)
            DeliveryChange.notDelivered -> Said(at, Delivery.NotDelivered(why?.takeIf { w -> w.isNotBlank() }), lift = false)
        })
    }

    private fun apply(seq: Long, said: Said): MarkChange? {
        val now = marks[seq]
        if (now == null) {
            // Not shown yet: keep the latest by seq.
            val kept = early[seq]
            if (kept == null || kept.at <= said.at) { early[seq] = said; trim(early) }
            return null
        }
        if (said.at < now.at) return null
        val next = if (said.lift) (if (now.mark == Delivery.Queued) null else now.mark) else said.mark
        if (said.lift && next == now.mark) return null
        marks[seq] = State(next, said.at)
        return if (next == now.mark) null else MarkChange(seq, next)
    }

    private fun <V> trim(m: LinkedHashMap<Long, V>) {
        while (m.size > cap) { val k = m.keys.iterator().next(); m.remove(k) }
    }
}
