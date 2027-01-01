package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.QuestionDraft

/**
 * A bot's open question while it is answered in the conversation: a card for each of its questions, where a press answers one, and all go
 * once each has its own. Whoever would rather say something else writes it in the message box: that is the answer then ([withWords]).
 */
class QuestionRun(override val question: AskQuestion, /** Said just before its card loses its button, or has it again: the chat makes room. */ private val resizes: () -> Unit = {}) : WaitingAnswer {
    private val several = question.questions.any { it.multiSelect }
    var draft by mutableStateOf(QuestionDraft(question))
        private set
    /** The questions that have their answer; it may still be changed while another waits. */
    var ended: Set<Int>
        get() = endedNow
        private set(value) { if (value != endedNow) { if (several) resizes(); endedNow = value } }
    private var endedNow by mutableStateOf(emptySet<Int>())
    /** The answers are on their way. */
    var sending: Boolean
        get() = sendingNow
        set(value) { if (value != sendingNow) { if (several) resizes(); sendingNow = value } }
    private var sendingNow by mutableStateOf(false)

    /** A press on an option; all the answers once every question has its own, else null. */
    fun press(option: Int, part: Int): Map<String, String>? {
        if (sending) return null
        val p = question.questions.getOrNull(part) ?: return null
        if (p.multiSelect) { ended = ended - part; draft = draft.toggle(option, part); return null }
        if (!draft.isPicked(option, part)) draft = draft.toggle(option, part)
        return end(part)
    }
    /** The question is answered with what is picked. */
    fun end(part: Int): Map<String, String>? {
        if (sending || draft.answer(part).isEmpty()) return null
        ended = ended + part
        return if (ended.size == question.questions.size) draft.answers else null
    }
    /** The answers when the person wrote something in the message box instead: their words for every question they had not answered yet. */
    fun withWords(words: String): Map<String, String> = question.questions.indices.groupBy { question.questions[it].text }
        .mapValues { (_, places) -> places.map { if (it in ended) draft.answer(it) else words }.distinct().joinToString("; ") }
}
