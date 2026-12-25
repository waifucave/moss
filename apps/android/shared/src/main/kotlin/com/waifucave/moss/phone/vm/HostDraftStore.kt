package com.waifucave.moss.phone.vm

import com.waifucave.moss.phone.model.AskQuestion

/** What the person has picked and written on a question that waits ([QuestionRun], [CodeQuestionRun]). */
interface WaitingAnswer { val question: AskQuestion }

/**
 * Unsent conversation drafts kept in memory per `(hostID, sessionID)` so switching hosts keeps each host's drafts
 * separate without writing message text to disk.
 */
class HostDraftStore {
    private val drafts = HashMap<String, String>()
    private val quotes = HashMap<String, String>()
    fun quote(hostID: String, sessionID: String) = quotes[key(hostID, sessionID)]
    fun setQuote(value: String?, hostID: String, sessionID: String) {
        val id = key(hostID, sessionID)
        if (value == null) quotes.remove(id) else quotes[id] = value
    }

    /** The answer begun in a session, for as long as its question waits: its card goes on from there when the person comes back. */
    private val answers = HashMap<String, WaitingAnswer>()
    fun answer(hostID: String, sessionID: String): WaitingAnswer? = answers[key(hostID, sessionID)]
    fun setAnswer(value: WaitingAnswer?, hostID: String, sessionID: String) {
        val id = key(hostID, sessionID)
        if (value == null) answers.remove(id) else answers[id] = value
    }

    private fun key(hostID: String, sessionID: String) = "$hostID\u0000$sessionID"

    fun draft(hostID: String, sessionID: String): String = drafts[key(hostID, sessionID)] ?: ""

    fun setDraft(text: String, hostID: String, sessionID: String) {
        val k = key(hostID, sessionID)
        if (text.isEmpty()) drafts.remove(k) else drafts[k] = text
    }

    fun clear(hostID: String) {
        val prefix = "$hostID\u0000"
        quotes.keys.removeAll { it.startsWith(prefix) }
        answers.keys.removeAll { it.startsWith(prefix) }
        drafts.keys.removeAll { it.startsWith(prefix) }
    }

    fun clearAll() {
        drafts.clear()
        quotes.clear()
        answers.clear()
    }
}
