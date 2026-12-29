package com.waifucave.moss.phone.vm

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.EngineEvent

/** What the person has picked and written on a question that waits ([QuestionRun], [CodeQuestionRun]). */
interface WaitingAnswer { val question: AskQuestion }

/**
 * Unsent conversation drafts kept in memory per `(hostID, sessionID)` so switching hosts keeps each host's drafts
 * separate without writing message text to disk. Android may end the app's process while it is put away: the drafts and quotes
 * go along in the state it hands back ([Saver]), which it holds in memory too.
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

    /** Words go when their message is sent, their session or bot is deleted, or the phone is unpaired: the last two are heard here. */
    suspend fun follow(event: EngineEvent, client: EngineClient, hostID: String) {}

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

    /** What is handed to Android, three entries for each: what it is, whose, the words. Android ends an app that hands over too much, so
     *  what doesn't fit in [SAVED_LETTERS] stays behind, whole. */
    internal fun saved(): List<String> {
        var room = SAVED_LETTERS
        return (drafts.map { Triple(DRAFT, it.key, it.value) } + quotes.map { Triple(QUOTE, it.key, it.value) }).flatMap { (kind, key, words) ->
            if (words.length > room) emptyList() else { room -= words.length; listOf(kind, key, words) }
        }
    }

    companion object {
        /** Far more than anyone types on a phone, and a fifth of what Android takes. */
        const val SAVED_LETTERS = 100_000
        private const val DRAFT = "draft"
        private const val QUOTE = "quote"

        internal fun of(saved: List<String>) = HostDraftStore().apply {
            saved.chunked(3).filter { it.size == 3 }.forEach { (kind, key, words) -> (if (kind == QUOTE) quotes else drafts)[key] = words }
        }

        val Saver: Saver<HostDraftStore, Any> = listSaver(save = { it.saved() }, restore = { of(it) })
    }
}
