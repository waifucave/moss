package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.QuestionAnswer
import com.waifucave.moss.phone.ui.Sealed
import com.waifucave.moss.phonecore.ItemKind
import com.waifucave.moss.phonecore.QuestionEnd
import com.waifucave.moss.phonecore.SessionItem

/**
 * What the log says of each question asked and how the person answered it, by call id (the oldest forgotten first). The person's own
 * message is drawn from it: the words of that message are written for the bot.
 */
internal class QuestionRecords(private val most: Int = 256) {
    private class Given(val answers: List<QuestionAnswer>, val skipped: Boolean)
    private val asked = LinkedHashMap<String, List<String>>()
    private val given = LinkedHashMap<String, Given>()

    @Synchronized fun note(i: SessionItem) {
        when (val k = i.kind) {
            is ItemKind.QuestionAsked -> keep(asked, k.question.callId, k.question.questions.map { it.question })
            is ItemKind.QuestionResolved -> if (k.toBot) keep(given, k.callId,
                Given(k.answers.map { a -> QuestionAnswer(a.question, listOfNotNull(a.answer, a.note).joinToString("\n")) }, k.end is QuestionEnd.Skipped))
            else -> Unit
        }
    }
    private fun <T> keep(map: LinkedHashMap<String, T>, id: String, value: T) {
        map.remove(id); map[id] = value
        while (map.size > most) map.remove(map.keys.first())
    }

    @Synchronized fun knows(id: String) = id in asked && id in given
    @Synchronized fun clear() { asked.clear(); given.clear() }

    /** The person's answer to (or skip of) a question as they gave it. Without the record the message stays as it came. */
    @Synchronized fun answered(m: ChatMessage): ChatMessage {
        val id = m.answersQuestion ?: return m
        val texts = asked[id].orEmpty()
        // Only drawn: a hidden character in a question reads as its escape, as where it is asked. The answers are found by its own words.
        val out = m.copy(answersQuestionText = texts.firstOrNull()?.let(Sealed::visible) ?: m.answersQuestionText)
        val shown = given[id]?.let { QuestionAnswer.shown(texts, it.answers, it.skipped) }.orEmpty().map { it.copy(question = Sealed.visible(it.question)) }
        return if (shown.isEmpty()) out else out.copy(answers = shown, text = QuestionAnswer.words(shown))
    }
}
