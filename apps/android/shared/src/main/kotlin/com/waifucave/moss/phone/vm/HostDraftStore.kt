package com.waifucave.moss.phone.vm

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.AskQuestion
import com.waifucave.moss.phone.model.ConnectionState
import kotlinx.coroutines.CancellationException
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
    suspend fun follow(event: EngineEvent, client: EngineClient, /** The environment in use, where one is. */ hostID: String?) {
        if (hostID == null) { if (event is EngineEvent.HostsChanged || event is EngineEvent.HostChanged) dropUnpaired(client); return }
        when (event) {
            is EngineEvent.SessionRemoved -> forget(hostID, event.id)
            is EngineEvent.BotRemoved, is EngineEvent.EventsMissed -> dropGone(client, hostID)
            // Also what was deleted while this app was ended: the computer says what it has.
            is EngineEvent.Connection -> if (event.state == ConnectionState.Connected) { dropUnpaired(client); dropGone(client, hostID) }
            is EngineEvent.HostsChanged, is EngineEvent.HostChanged -> dropUnpaired(client)
            else -> {}
        }
    }

    /** What is held for a session that is gone: its words, its quote, the answer begun there. */
    fun forget(hostID: String, sessionID: String) { val gone = key(hostID, sessionID); drop { it == gone } }

    private fun held(): Set<String> = drafts.keys + quotes.keys + answers.keys

    private fun drop(gone: (String) -> Boolean) {
        drafts.keys.removeAll(gone)
        quotes.keys.removeAll(gone)
        answers.keys.removeAll(gone)
    }

    /** Words of environments this phone is no longer paired with go; nothing does where the phone can't list them. */
    private suspend fun dropUnpaired(client: EngineClient) {
        if (held().isEmpty()) return
        val paired = try { client.hosts().mapTo(HashSet()) { it.id } } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        drop { it.substringBefore('\u0000') !in paired }
    }

    /** Words of sessions and bots [hostID] no longer has go; nothing does unless it says what it has. */
    private suspend fun dropGone(client: EngineClient, hostID: String) {
        // Only what was held before the computer was asked: a session begun meanwhile is not in its answer.
        val asked = held().filterTo(HashSet()) { it.startsWith("$hostID\u0000") }
        if (asked.isEmpty()) return
        val there = try {
            if (client.connectionState() != ConnectionState.Connected) return
            val listed = (client.sessions().map { it.id } + client.bots().map { it.mainSession }).mapTo(HashSet()) { key(hostID, it) }
            // Another environment may have been taken up meanwhile: its lists say nothing of this one's words.
            if (client.hosts().firstOrNull { it.isActive }?.id != hostID) return
            listed
        } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        drop { it in asked && it !in there }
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
