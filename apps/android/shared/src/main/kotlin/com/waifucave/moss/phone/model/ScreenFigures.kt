package com.waifucave.moss.phone.model

import kotlin.math.max
import kotlin.math.roundToInt

// What a watched computer offers beside its picture, and how the watch runs, in the desktop's own words
// (`packages/plugin-sdk/src/screen-viewer/numbers.ts`), as the iPhone's `ScreenFigures.swift`.

/** Something copied on one screen and pasted on the other. Its content is never logged and never shown. */
sealed class ScreenClip {
    data class Text(val text: String) : ScreenClip()
    /** PNG. */
    class Picture(val png: ByteArray) : ScreenClip()
}

/** Which way the link to the watched computer runs. */
enum class ScreenPath { lan, direct, relay }

/** Why there are no more pictures than there are (`ScreenLimit`). */
enum class ScreenLimit { relay, shared, preview, encoder, link, busy, quiet }

/** An app there whose sound can be had: what the computer knows it by, and its name. */
data class SoundingApp(val id: String, val name: String)

/** Whose sound is heard: everything the computer plays, whichever app is in front there, or one app. */
sealed interface ScreenSoundSource {
    data object All : ScreenSoundSource
    data object Front : ScreenSoundSource
    data class App(val app: SoundingApp) : ScreenSoundSource
}

/** Whose sound can be had (`soundFrom`): the apps that play something there now. [gone]: the app this phone chose isn't open there, and nothing is heard. */
data class ScreenSoundOffer(val apps: List<SoundingApp>, val gone: Boolean = false)

/** What the computer offers and what is on its screen (`stats` on the control stream), said when it changes. */
data class ScreenSession(
    /** It can send what it plays. */
    val sound: Boolean = false,
    /** It takes a paste and sends what is copied there. */
    val clip: Boolean = false,
    val path: ScreenPath? = null,
    val limit: ScreenLimit? = null,
    /** The pictures are of its lock screen. */
    val locked: Boolean = false,
    /** Another user's session is on that screen. */
    val otherUser: Boolean = false,
    /** It can send the sound of one app, or of the one in front; `null`: all of it or none. */
    val soundFrom: ScreenSoundOffer? = null,
) {
    /** What to say when that screen doesn't show the person's desktop. */
    val words: String? get() = if (otherUser) "Another user is on that screen." else if (locked) "Locked. Type its password as you would there." else null
}

/** How the watch runs, as this phone sees it. */
data class ScreenNumbers(
    /** Pictures drawn in the last second. */
    val fps: Double,
    /** The size they come in, in pixels. */
    val width: Int,
    val height: Int,
    /** From an input to the first picture taken after it, drawn here, in milliseconds: the middle one of the last few. */
    val delayMs: Double? = null,
    /** The time a picture took to decode, the last second's mean. */
    val decodeMs: Double? = null,
    val path: ScreenPath? = null,
    val limit: ScreenLimit? = null,
) {
    /** Nothing changes on that screen, so no pictures come: that is no fault. */
    private val still: Boolean get() = fps < 1 && (limit == null || limit == ScreenLimit.quiet)

    /** "31 pictures a second · 45 ms · Direct". */
    val line: String get() {
        val shown = if (fps > 0 && fps < 10) (fps * 10).roundToInt() / 10.0 else fps.roundToInt().toDouble()
        val number = if (shown == shown.toInt().toDouble()) shown.toInt().toString() else shown.toString()
        return listOfNotNull(
            if (still) "Screen is still" else "$number ${if (shown == 1.0) "picture" else "pictures"} a second",
            delayMs?.let { "${it.roundToInt()} ms" },
            when (path) { ScreenPath.lan -> "Same network"; ScreenPath.direct -> "Direct"; ScreenPath.relay -> "Through a relay"; null -> null },
        ).joinToString(" · ")
    }

    /** Why it is no better, in one short sentence; `null` when nothing holds it back. */
    val why: String? get() = if (still) null else when (limit) {
        ScreenLimit.relay -> "Less detail: the connection goes through a relay"
        ScreenLimit.shared -> "Less detail: another device is watching through a relay"
        ScreenLimit.preview -> "Pictures only: this phone can't play the video"
        ScreenLimit.encoder -> "Still pictures: that environment can't make video"
        ScreenLimit.link -> "The connection is slow"
        ScreenLimit.busy -> "That environment is busy"
        ScreenLimit.quiet -> "Little is moving on the screen"
        null -> null
    }
}

/**
 * Measures the watch. The delay is taken on the person's own presses: a mark follows one, the computer answers with the stream's time, and the first picture
 * stamped at or after it closes the measure. Times are in seconds.
 */
class ScreenMeter(now: Double) {
    private class Mark(val id: Long, val sent: Double, var at: Long? = null)
    private var countedAt = now
    private var drawn = 0
    private var decodes = 0
    private var decoding = 0.0
    private var counts = 0
    private var mark: Mark? = null
    private var marks = 0L
    private var markedAt = Double.NEGATIVE_INFINITY
    private val delays = ArrayDeque<Double>()

    /** The person pressed something: the mark to send, once in a while and one at a time. */
    fun pressed(now: Double): Long? {
        if (mark != null || now - markedAt < MARK_EVERY) return null
        marks += 1
        markedAt = now
        mark = Mark(marks, now)
        return marks
    }

    fun answered(id: Long, at: Long) { mark?.let { if (it.id == id) it.at = at } }

    /** A new stream has a new clock: a mark of the old one has no picture in it. */
    fun newStream() { mark = null }

    fun drew(timestamp: Long, tookSeconds: Double, now: Double) {
        drawn += 1; decodes += 1; decoding += tookSeconds
        val m = mark ?: return
        val at = m.at ?: return
        if (timestamp < at) return
        mark = null
        if (now - m.sent > MARK_MAX) return
        delays.addLast(now - m.sent)
        if (delays.size > DELAYS_KEPT) delays.removeFirst()
    }

    /** The figures since they were last taken, and whether the computers' logs want them now. */
    fun count(now: Double, width: Int, height: Int, session: ScreenSession?, relayed: Boolean): Pair<ScreenNumbers, Boolean> {
        val n = ScreenNumbers(
            drawn / max(0.001, now - countedAt), width, height,
            if (delays.isEmpty()) null else delays.sorted()[delays.size / 2] * 1000,
            if (decodes == 0) null else decoding / decodes * 1000,
            session?.path ?: if (relayed) ScreenPath.relay else null, session?.limit ?: if (relayed) ScreenLimit.relay else null,
        )
        countedAt = now; drawn = 0; decodes = 0; decoding = 0.0
        mark?.let { if (now - it.sent > MARK_MAX) mark = null }
        counts += 1
        return n to (counts == REPORT_FIRST || counts % REPORT_EVERY == 0)
    }

    companion object {
        const val MARK_MAX = 2.0
        const val MARK_EVERY = 0.4
        const val DELAYS_KEPT = 7
        /** The first report for the logs after this many seconds of pictures, then one in every [REPORT_EVERY]. */
        const val REPORT_FIRST = 5
        const val REPORT_EVERY = 30
    }
}

/** What to do with a piece of sound when this much of it still waits to be heard, in seconds as the desktop's: a little is kept in hand, and what comes too late to stay near the picture is left out. */
object SoundInHand {
    const val IN_HAND = 0.08
    const val LAG_MAX = 0.35

    /** The silence to play before it (0: none, it follows the last); `null`: it is left out. */
    fun before(waiting: Double): Double? = if (waiting <= 0) IN_HAND else if (waiting > LAG_MAX) null else 0.0
}
