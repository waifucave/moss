package com.waifucave.moss.phone.vm

import kotlin.math.max
import kotlin.math.min

/**
 * A bot's bubbles are shown one after the other, however fast they come: the first at once, and between two of them a short pause, so
 * that one is seen to follow the other and there is time to look at it. What isn't a bubble keeps its place between them. When many wait
 * the pauses get shorter: the last one is never far behind the finished answer. Nothing that waits is ever held back for good: [all]
 * hands it over at once. Pure: the clock (ms) goes in, what to show now and when to look again comes out. The desktop's `bubblePace.ts`
 * and the iPhone's `BubblePace.swift` hold the same rules.
 */
internal class BubblePace<T> {
    private class Waits<T>(val item: T, val letters: Int, val at: Long)
    private val waiting = ArrayDeque<Waits<T>>()
    private var last: Pair<Int, Long>? = null
    val isEmpty get() = waiting.isEmpty()

    /** [letters]: how many the bubble brings; 0: it isn't one. */
    fun come(item: T, letters: Int, now: Long) { waiting.addLast(Waits(item, letters, now)) }

    /** How long until the next thing is shown, 0: now; none: nothing waits. */
    fun wait(now: Long): Long? {
        val head = waiting.firstOrNull() ?: return null
        val (letters, at) = last ?: return 0L
        if (head.letters == 0) return 0L
        return max(0L, at + pause(letters, waiting.count { it.letters > 0 }, max(0L, at - head.at)) - now)
    }
    fun take(now: Long): T = waiting.removeFirst().also { if (it.letters > 0) last = it.letters to now }.item

    /** Everything that waits; the next bubble comes at once. */
    fun all(): List<T> = waiting.map { it.item }.also { waiting.clear(); last = null }

    companion object {
        /** The pause (ms), here only. After a long bubble it is up to [LONG] times as long; [MOST]: how far a bubble may be behind. */
        const val PAUSE = 500L
        const val LONG = 1.5
        const val MOST = 2_500L
        /** So many letters are a long bubble. */
        private const val LETTERS = 280.0

        /** The pause after a bubble of [letters], when [waiting] more are there and the first of them had waited for [behind] by then. */
        fun pause(letters: Int, waiting: Int, behind: Long): Long =
            min(PAUSE * (1 + (LONG - 1) * min(1.0, letters / LETTERS)), max(0L, MOST - behind).toDouble() / max(1, waiting)).toLong()

        /**
         * Text that brings several bubbles, cut before each of them: [count] says how many a text stands as. What belongs together (a list
         * and its introduction, code) stays together.
         */
        fun parts(text: String, count: (String) -> Int): List<String> {
            val blocks = text.split("\n\n")
            if (blocks.size !in 2..60) return listOf(text)
            val out = ArrayList<String>()
            var part = ""
            var fenced = false
            blocks.forEachIndexed { i, block ->
                val piece = block + if (i < blocks.lastIndex) "\n\n" else ""
                if (!fenced && part.isNotEmpty() && count(part + piece) > max(1, count(part))) { out.add(part); part = piece } else part += piece
                if (block.lines().count { it.trim().startsWith("```") } % 2 == 1) fenced = !fenced
            }
            if (part.isNotEmpty()) out.add(part)
            return out
        }
    }
}
