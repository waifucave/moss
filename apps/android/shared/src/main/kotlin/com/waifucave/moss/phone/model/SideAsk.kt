package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.phoneText

/** The first question of a side chat, in the desktop's words and with its quote (`beside.ts`). The iPhone's `SideAsk`, line for line. */
object SideAsk {
    const val MENU = "Side chats"
    const val ABOUT = "Ask about this in a side chat"
    const val PLACEHOLDER = "Ask beside this session"
    const val EARLIER = "Earlier side chats"
    const val HINT = "Ask something beside this session. Its agent works on, and nothing from here reaches it."
    fun off(agent: String) = phoneText("{0} can't hold a side chat yet.", agent)

    /** The most of an answer a question quotes: the side chat remembers the conversation, so its beginning says which one is meant. */
    const val QUOTED = 280
    private val marks = listOf(
        Regex("```[^\\n]*\\n?") to "", Regex("^\\s*(?:[-*+]|\\d+\\.|#{1,6}|>)\\s+", RegexOption.MULTILINE) to "", Regex("\\*\\*|__|`") to "",
        Regex("\\[([^\\]]+)\\]\\([^)]*\\)") to "$1", Regex("\\s+") to " ",
    )
    /** An answer as a question quotes it: its words without their Markdown, cut between two words. */
    fun quote(answer: String): String {
        val words = marks.fold(answer) { text, (mark, instead) -> text.replace(mark, instead) }.trim()
        if (words.length <= QUOTED) return words
        val cut = words.take(QUOTED + 1)
        return cut.take(cut.lastIndexOf(' ').takeIf { it > 0 } ?: QUOTED)
    }
    /** The person's question, with the words it is about quoted over it. */
    fun asking(question: String, about: String?): String {
        val words = about?.let(::quote).orEmpty()
        return if (words.isEmpty()) question else "\u201c$words\u201d\n\n$question"
    }
}
