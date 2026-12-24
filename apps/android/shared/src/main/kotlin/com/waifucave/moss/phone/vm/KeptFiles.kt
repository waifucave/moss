package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.model.KeptFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** What the library says of the files in one conversation, asked when they are shown. */
class KeptFiles(private val client: EngineClient) {
    var states by mutableStateOf(emptyMap<String, KeptFile>()); private set
    /** The entries whose bytes are on their way: the message's id and the entry's place. */
    var getting by mutableStateOf(emptySet<Pair<String, Int>>()); private set

    /** An older MOSS keeps none and says nothing: every file is then opened as ever. */
    suspend fun ask(ids: List<String>) {
        if (ids.isEmpty()) return
        val said = try { client.keptFiles(ids.take(ASKED)) } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        states = states + said.associateBy { it.id }
    }

    /** Asks, and while one of them lies only on an environment that is off, again, so its card changes when that is back. */
    suspend fun follow(ids: List<String>) {
        ask(ids)
        while (true) {
            val away = ids.filter { states[it]?.state == KeptFile.State.away }
            if (away.isEmpty()) return
            delay(AGAIN_MS)
            ask(away)
        }
    }

    fun gets(file: ChatReplyFile, message: ChatMessage, on: Boolean) { getting = if (on) getting + (message.id to file.n) else getting - (message.id to file.n) }
    fun isGetting(file: ChatReplyFile, message: ChatMessage) = (message.id to file.n) in getting

    /** Why it can't be opened now, as its card says it; null: it can. */
    fun word(file: ChatReplyFile): String? {
        val kept = file.file?.let { states[it] } ?: return null
        return when (kept.state) {
            KeptFile.State.deleted -> "Deleted from the library"
            KeptFile.State.away -> kept.on?.let { "On $it, which is off" } ?: "On an environment that is off"
            KeptFile.State.ready, KeptFile.State.none -> null
        }
    }

    companion object {
        /** One call asks about so many. */
        const val ASKED = 40
        const val AGAIN_MS = 20_000L
    }
}

/** What the library says of the files in the conversation shown. */
internal val LocalKeptFiles = staticCompositionLocalOf<KeptFiles?> { null }
