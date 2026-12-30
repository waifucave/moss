package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.MessageBoxNotOffered
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import java.util.UUID

/** The first question of a side chat, before there is one: the chat begins with it (looking at the page makes nothing). */
class SideAskModel(val session: String, about: String?, private val client: EngineClient) {
    /** The first question, as it was sent: another try of it goes under the same id, so it never arrives twice. */
    data class Pending(val words: String, val id: String)
    /** A chat that was begun, and a question that wasn't answered for: it waits in its own box. */
    class Begun(val chat: String, val unsent: Pending?)

    /** The answer it is about, as it was written; null: none, or the person took it off. */
    var about by mutableStateOf(about)
    var draft by mutableStateOf("")
    var going by mutableStateOf(false)
        private set
    var note by mutableStateOf<String?>(null)
        private set
    val canSend: Boolean get() = !going && draft.isNotBlank()

    /** Begins the chat with the question. Null: there is none, [note] says why, and the words stay. */
    suspend fun send(): Begun? {
        if (!canSend) return null
        going = true
        note = null
        // Words on their way are not waiting: they come back only where they didn't go.
        store?.askKept?.remove(session)
        try { return begin(client, session, SideAsk.asking(draft.trim(), about)).also { draft = ""; about = null } }
        catch (e: CancellationException) { throw e }
        catch (e: EnvironmentRefused) { note = e.words }
        catch (_: Exception) { note = "That didn't work. Try again." }
        finally { going = false }
        // The sheet may be gone: the words wait for the next one, unless others were written there since.
        store?.askKept?.putIfAbsent(session, draft to about)
        return null
    }

    private var store: SessionsListModel? = null
    /** The question's words and the answer they quote wait for their session: the sheet they are written in may be left. */
    fun restore(from: SessionsListModel) {
        store = from
        val (words, quoted) = from.askKept[session] ?: return
        if (draft.isNotEmpty()) return
        draft = words
        if (about == null) about = quoted
    }
    fun keep(sessions: SessionsListModel) {
        if (going) return
        if (draft.isEmpty()) sessions.askKept.remove(session) else sessions.askKept[session] = draft to about
    }

    companion object {
        suspend fun begin(client: EngineClient, session: String, words: String): Begun {
            val chat = client.act(session, BoxAct.SideChat) ?: throw MessageBoxNotOffered()
            if (words.isEmpty()) return Begun(chat, null)
            val question = Pending(words, UUID.randomUUID().toString())
            return try { client.send(chat, words, question.id); Begun(chat, null) } catch (e: CancellationException) { throw e } catch (_: Exception) { Begun(chat, question) }
        }
    }
}
