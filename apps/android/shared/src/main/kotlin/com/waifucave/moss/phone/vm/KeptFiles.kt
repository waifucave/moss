package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.model.KeptFile
import com.waifucave.moss.phone.model.byteCount
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** What the library says of the files in one conversation, asked when they are shown. */
class KeptFiles(private val client: EngineClient?) {
    var states by mutableStateOf(emptyMap<String, KeptFile>()); private set
    /** The entries whose bytes are on their way: the message's id and the entry's place. */
    var getting by mutableStateOf(emptySet<Pair<String, Int>>()); private set
    /** Why the last press didn't get it, by the same pair. */
    var refused by mutableStateOf(emptyMap<Pair<String, Int>, String>()); private set
    /** The library's ids of those this phone has. */
    var here by mutableStateOf(emptySet<String>()); private set
    /** Where this phone keeps them; the screen names it. */
    var fetched: FetchedFiles? = null

    /** An older MOSS keeps none and says nothing: every file is then opened as ever. */
    suspend fun ask(ids: List<String>) {
        if (ids.isEmpty()) return
        fetched?.let { mine -> here = here + ids.filter { mine.at(it) != null } } // (A look at a few small folders.)
        val said = try { client?.keptFiles(ids.take(ASKED)) ?: return } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        states = states + said.associateBy { it.id }
        // Deleted for every device of the person's.
        val gone = said.filter { it.state == KeptFile.State.deleted && it.id in here }.map { it.id }
        if (gone.isNotEmpty()) { withContext(Dispatchers.IO) { gone.forEach { fetched?.drop(it) } }; here = here - gone.toSet() }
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

    fun refuse(file: ChatReplyFile, message: ChatMessage, words: String) { refused = refused + ((message.id to file.n) to words) }
    /** This phone's own copy. */
    suspend fun copy(file: ChatReplyFile): java.io.File? = file.file?.takeIf { states[it]?.state != KeptFile.State.deleted }?.let { withContext(Dispatchers.IO) { fetched?.at(it) } }
    suspend fun keep(bytes: ByteArray, file: ChatReplyFile): java.io.File? {
        val id = file.file ?: return null
        val kept = withContext(Dispatchers.IO) { fetched?.keep(bytes, id, file.name) } ?: return null
        here = here + id
        return kept
    }
    fun gets(file: ChatReplyFile, message: ChatMessage, on: Boolean) { if (on) refused = refused - (message.id to file.n); getting = if (on) getting + (message.id to file.n) else getting - (message.id to file.n) }
    fun isGetting(file: ChatReplyFile, message: ChatMessage) = (message.id to file.n) in getting

    /** Why it can't be opened now, as its card says it; null: it can. */
    fun word(file: ChatReplyFile): String? {
        val kept = file.file?.let { states[it] } ?: return null
        return when (kept.state) {
            KeptFile.State.deleted -> "Deleted from the library"
            KeptFile.State.away -> if (kept.id in here) null else kept.on?.let { "On $it, which is off" } ?: "On an environment that is off"
            KeptFile.State.ready -> null
            // (A reply's is opened from its place, as ever; what the person attached has only the library's copy.)
            KeptFile.State.none -> if (file.state == "attached") "This file wasn't kept" else null
        }
    }

    fun size(file: ChatReplyFile): Long? = file.size ?: file.file?.let { states[it]?.size }
    private fun large(file: ChatReplyFile) = file.state == "too_large" || (size(file) ?: 0) > MOST
    /** No press gets it: too large, not to be had now, or one sent before the library kept any. */
    fun shut(file: ChatReplyFile): Boolean = large(file) || word(file) != null || when (file.state) { "ok", "unchecked" -> false; "attached" -> file.file == null; else -> true }
    /** The line under its name: how it stands, else where it is and how large. */
    fun line(file: ChatReplyFile, message: ChatMessage): String? {
        if (large(file)) return "Too large to fetch"
        word(file)?.let { return it }
        if (isGetting(file, message)) return "Getting it"
        refused[message.id to file.n]?.let { return it }
        if (file.state !in setOf("ok", "unchecked", "attached")) return "Unavailable"
        val on = file.file?.let { id -> if (id in here) "On this phone" else states[id]?.on?.let { "On $it" } }
        return listOfNotNull(on, size(file)?.let(::byteCount)).joinToString(" · ").ifEmpty { null }
    }

    companion object {
        /** The most a phone gets of one file, as the engine has it. */
        const val MOST = 64L * 1024 * 1024
        /** One call asks about so many. */
        const val ASKED = 40
        const val AGAIN_MS = 20_000L
    }
}

/** What the library says of the files in the conversation shown. */
internal val LocalKeptFiles = staticCompositionLocalOf<KeptFiles?> { null }
