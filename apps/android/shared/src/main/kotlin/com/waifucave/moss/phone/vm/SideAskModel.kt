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
    /** A chat that was begun, and words that didn't go: they wait in its own box. */
    class Begun(val chat: String, val unsent: String?)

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
        try { return begin(client, session, SideAsk.asking(draft.trim(), about)).also { draft = ""; about = null } }
        catch (e: CancellationException) { throw e }
        catch (e: EnvironmentRefused) { note = e.words }
        catch (_: Exception) { note = "That didn't work. Try again." }
        finally { going = false }
        return null
    }

    companion object {
        suspend fun begin(client: EngineClient, session: String, words: String): Begun {
            val chat = client.act(session, BoxAct.SideChat) ?: throw MessageBoxNotOffered()
            if (words.isEmpty()) return Begun(chat, null)
            return try { client.send(chat, words, UUID.randomUUID().toString()); Begun(chat, null) } catch (e: CancellationException) { throw e } catch (_: Exception) { Begun(chat, words) }
        }
    }
}
