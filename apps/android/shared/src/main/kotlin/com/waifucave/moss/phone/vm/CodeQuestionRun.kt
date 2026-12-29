package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.QuestionDraft

/**
 * A coding agent's question while it is answered, as on the iPhone (`QuestionRun` there): one question of the call at a time. A press on an
 * option answers a question that takes one: the card goes on to the next one still open, and the last answer sends them all ([goOn] gives
 * them then). One that takes several choices waits for its button.
 */
class CodeQuestionRun(override val question: AskQuestion) : WaitingAnswer {
    var draft by mutableStateOf(QuestionDraft(question))
        private set
    var at by mutableIntStateOf(0)
        private set
    /** The answers, or the skip, are on their way. */
    var sending by mutableStateOf(false)
    /** The cursor is in the person's own words. */
    var writing by mutableStateOf(false)

    val all: Int get() = question.questions.size
    val part: AskQuestion.Part get() = question.questions[at]
    val own: String get() = draft.other[at] ?: ""
    fun isAnswered(part: Int): Boolean = draft.answer(part).isNotEmpty()
    /** Every other question has its answer: this one's sends them all. */
    val othersAnswered: Boolean get() = question.questions.indices.all { it == at || isAnswered(it) }

    fun turn(to: Int) { if (to in question.questions.indices) at = to }

    /** A press on an option: marks it, and answers a question that takes one. Gives the answers once every question has its own. */
    fun choose(option: Int): Map<String, String>? {
        if (sending) return null
        if (part.multiSelect) { draft = draft.toggle(option, at); return null }
        draft = draft.typed(at, "")
        if (!draft.isPicked(option, at)) draft = draft.toggle(option, at)
        return goOn()
    }

    /** The person's own words, which take the place of a pick where one answer is taken. A line's end sends them, as Send on the keys does. */
    fun write(text: String): Map<String, String>? {
        if (sending) return null
        val sends = text.endsWith("\n")
        draft = draft.typed(at, if (sends) text.dropLast(1) else text)
        if (!part.multiSelect && own.isNotBlank()) part.options.indices.firstOrNull { draft.isPicked(it, at) }?.let { draft = draft.toggle(it, at) }
        return if (sends) goOn() else null
    }

    /** The words written on a finished plan: they go with its own buttons. */
    fun say(text: String) { draft = draft.typed(at, text) }

    /** This question is answered: on to the next one still open, or, with none left, all the answers. */
    fun goOn(): Map<String, String>? {
        if (sending || !isAnswered(at)) return null
        val open = (1 until all).map { (at + it) % all }.firstOrNull { !isAnswered(it) }
        if (open != null) { at = open; return null }
        return draft.answers
    }

    companion object {
        fun letter(option: Int): String = ('A' + minOf(option, 25)).toString()
        private val RECOMMENDED = Regex("\\s*\\(recommended\\)\\s*$", RegexOption.IGNORE_CASE)
        /** An agent marks the option it would take by ending its name with "(Recommended)": shown as a tag, and still sent as written. */
        fun recommended(label: String): Pair<String, Boolean> = label.replace(RECOMMENDED, "").let { it to (it != label) }
    }
}
