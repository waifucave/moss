package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What an ear reports while it listens, on the main thread. */
sealed interface DictationHeard {
    /** The phone first has to fetch the language. */
    data object Getting : DictationHeard
    /** It listens now. */
    data object Listening : DictationHeard
    /** All it has written down so far: `kept` won't change any more, `guess` may still. */
    data class Words(val kept: String, val guess: String) : DictationHeard
    /** How loud it is now, 0 to 1. */
    data class Level(val value: Float) : DictationHeard
    /** The last thing it says: it stopped, by itself or because it was told to. */
    data object Done : DictationHeard
    data class Refused(val why: DictationRefusal) : DictationHeard
}

/** Why nothing is written down, as the person reads it. */
enum class DictationRefusal(val title: String, val text: String) {
    microphone("The microphone is off", "To speak instead of typing, allow the microphone for this app in Settings."),
    language("No dictation in your language", "This phone can't write down your language by itself yet."),
    model("Dictation isn't ready", "Your phone still needs to fetch your language. Check the internet connection, then tap the microphone again in a while."),
    busy("The microphone is in use", "A call or another app is using it. Tap the microphone again when it is free."),
}

/** Writes down what a person says, on the phone. It knows nothing of a message box: the box's own words are [Dictation]'s, and
 *  anything else that wants to hear the person (talking with a bot) can use the same ear. */
interface DictationEar {
    /** Whether this phone writes speech down by itself. Where it can't, there is no microphone to tap. */
    val here: Boolean
    /** Listens; the microphone's permission is there. */
    fun begin(heard: (DictationHeard) -> Unit)
    /** Closes the microphone; the last words come before [DictationHeard.Done]. */
    fun end()
    /** Lets go of everything at once. */
    fun drop()
}

/** Where the spoken words go in the box: at the cursor, in place of what was selected, a space apart from the words beside them. */
class DictationText(text: String, start: Int, end: Int) {
    private val from = minOf(start, end).takeIf { it in 0..text.length && maxOf(start, end) <= text.length } ?: text.length
    private val to = if (from == minOf(start, end)) maxOf(start, end) else text.length
    private val before = text.substring(0, from)
    private val after = text.substring(to)

    /** The box with `said` in it, and the cursor right after those words. */
    fun with(said: String): Pair<String, Int> {
        val words = said.trim()
        if (words.isEmpty()) return (before + after) to before.length
        val head = join(before, words)
        val next = after.firstOrNull()
        val gap = next != null && !next.isWhitespace() && next !in ".,;:!?)]}…\"'" && spaced(next) && spaced(words.last())
        return (head + (if (gap) " " else "") + after) to head.length
    }

    companion object {
        /** Two pieces of what was said, a space apart where the language puts one. */
        fun join(a: String, b: String): String =
            if (a.isEmpty() || b.isEmpty() || a.last().isWhitespace() || b.first().isWhitespace() || !spaced(a.last()) || !spaced(b.first())) a + b else "$a $b"
        /** Chinese, Japanese and Thai put no spaces between words. */
        private fun spaced(c: Char): Boolean = c.code !in 0x2E80..0x9FFF && c.code !in 0xF900..0xFAFF && c.code !in 0xFF00..0xFFEF && c.code !in 0x0E00..0x0E7F
    }
}

/** Speaking into a message box: one tap listens, the words appear at the cursor while the person speaks, another tap stops. Nothing
 *  is sent. Whatever else happens to the box (typing, the keyboard, the plus menu, a call, leaving) ends it with the words so far. */
class Dictation(private val ear: DictationEar, private val scope: CoroutineScope, private val lastWordsMs: Long = 2_000) {
    enum class State { off, starting, getting, listening, ending }

    var state by mutableStateOf(State.off)
        private set
    /** How loud the person is, for the mark that shows it listens. */
    var level by mutableStateOf(0f)
        private set
    var refusal by mutableStateOf<DictationRefusal?>(null)
    val here: Boolean get() = ear.here
    /** From the tap that starts it to the last words. */
    val isOn: Boolean get() = state != State.off

    private var place: DictationText? = null
    /** The box as this last wrote it: anything else in it is the person's. */
    private var mine = ""
    private var read: () -> String = { "" }
    private var write: ((String, Int) -> Unit)? = null
    private var run = 0

    /** `from` to `to`: the cursor or the selection. `read` is the box's text now, `write` puts its new text and the cursor into it. */
    fun start(from: Int, to: Int, read: () -> String, write: (String, Int) -> Unit) {
        if (isOn || !here) return
        val mark = ++run
        mine = read()
        place = DictationText(mine, from, to); this.read = read; this.write = write
        refusal = null; level = 0f; state = State.starting
        ear.begin { if (run == mark && isOn) take(it) }
    }

    /** Stops listening and keeps what was said; the last words still come. */
    fun end() {
        if (!isOn || state == State.ending) return
        // Nothing was said yet: it is off at once.
        if (state != State.listening) return off()
        val mark = run
        state = State.ending; level = 0f
        ear.end()
        scope.launch { delay(lastWordsMs); if (run == mark) off() }
    }

    /** Off at once, with what the box holds: the person typed into it, or sent it. Nothing is written into it any more. */
    fun off() {
        if (!isOn) return
        run++
        place = null; write = null; level = 0f; state = State.off
        ear.drop()
    }

    private fun take(heard: DictationHeard) {
        when (heard) {
            DictationHeard.Getting -> if (state == State.starting) state = State.getting
            DictationHeard.Listening -> if (state == State.starting || state == State.getting) state = State.listening
            is DictationHeard.Level -> if (state == State.listening) level = heard.value.coerceIn(0f, 1f)
            is DictationHeard.Words -> {
                // Something else is in the box by now: that is the person's.
                if (read() != mine) return off()
                val now = place?.with(DictationText.join(heard.kept, heard.guess)) ?: return
                if (now.first == mine) return
                mine = now.first
                write?.invoke(now.first, now.second)
            }
            DictationHeard.Done -> off()
            is DictationHeard.Refused -> { refusal = heard.why; off() }
        }
    }
}
