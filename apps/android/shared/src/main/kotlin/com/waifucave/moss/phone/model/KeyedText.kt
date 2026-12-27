package com.waifucave.moss.phone.model

/**
 * What a soft keyboard typed into a hidden field, as keys for a computer: what was taken away and what was added since the field last said something. The
 * field keeps what was typed. Emptied after each letter it was empty only at the next frame, and a keyboard that said something before that had the letter
 * typed twice.
 */
class KeyedText {
    /** What the field holds now. */
    var seen: String = START
        private set

    /** `back` times Backspace, then `typed`. */
    data class Change(val back: Int, val typed: String)

    fun changed(next: String): Change {
        val before = seen
        seen = next
        var same = before.commonPrefixWith(next).length
        // (Never between the halves of one character.)
        if (same > 0 && Character.isHighSurrogate(before[same - 1])) same -= 1
        val gone = before.substring(same)
        val letters = gone.replace(NOTHING, "")
        // Of the invisible ones the field begins with, a keyboard may take several at once: that was one Backspace.
        val back = if (letters.isNotEmpty()) letters.codePointCount(0, letters.length) else if (gone.length > next.length - same) 1 else 0
        val typed = next.substring(same).replace(NOTHING, "")
        return Change(back, typed)
    }

    /** The field needs to begin anew: too few invisible ones are left for a Backspace to be seen by, or it has grown long. */
    val spent: Boolean get() = seen.length > LONG || seen.takeWhile { it == NOTHING[0] }.length < 8

    fun begin(): String { seen = START; return START }

    companion object {
        private const val NOTHING = "\u200B"
        private const val LONG = 2000
        val START: String = NOTHING.repeat(64)
    }
}
