package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.model.*
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/** What the library says of the files in one conversation, or in its list, asked when they are shown; and what this phone gets of them. */
class KeptFiles(private val client: EngineClient?) {
    var states by mutableStateOf(emptyMap<String, KeptFile>()); private set
    /** How far a file is that is on its way. [waits]: the link is gone; it goes on when that is back. */
    data class Coming(val got: Long = 0, val size: Long? = null, val waits: Boolean = false)
    /** The files on their way, by what they stand for: a message's id and the entry's place, or a library id. */
    var coming by mutableStateOf(emptyMap<String, Coming>()); private set
    private val jobs = mutableMapOf<String, Deferred<File?>>()
    /** A very large one on mobile data: asked once before it comes. */
    class Large(val key: String, val name: String, val size: Long, internal val answer: CompletableDeferred<Boolean>)
    var asks by mutableStateOf<Large?>(null); private set
    /** Whether what comes now is paid for by its size (mobile data, or a hotspot); the screen names it. */
    var metered: () -> Boolean = { false }
    /** Where a file goes on coming when its screen is left; null: with the one who asked. */
    var scope: CoroutineScope? = null
    var io: CoroutineDispatcher = Dispatchers.IO
    /** Why the last press didn't get it, by the same key. */
    var refused by mutableStateOf(emptyMap<String, String>()); private set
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

    fun isGetting(file: ChatReplyFile, message: ChatMessage) = key(file, message) in coming

    /** Gets a file onto this phone's disk, a piece at a time, and says where it is. It goes on from what came before, waits while the link is gone, and ends
     *  when the person stops it. null: it isn't here; [refused] says why, unless it was stopped. [id]: the library's, for one it keeps. */
    suspend fun fetch(key: String, id: String?, name: String, at: FileAt): File? {
        val mine = fetched ?: return null
        if (key in coming) return null
        coming = coming + (key to Coming())
        refused = refused - key
        return coroutineScope {
            val work = (scope ?: this).async {
                try {
                    if (id != null && states[id]?.state != KeptFile.State.deleted) withContext(io) { mine.at(id)?.also(mine::touch) }?.let { return@async it }
                    // (One the library doesn't keep may have changed since: it is got anew each time, beside what an earlier reader has open.)
                    get(mine, key, id, id ?: "one-${UUID.randomUUID()}", name, at)?.also { if (id != null) here = here + id }
                } finally { coming = coming - key; jobs.remove(key) }
            }
            jobs[key] = work
            try { work.await() } catch (e: CancellationException) { currentCoroutineContext().ensureActive(); null }
        }
    }
    fun stop(key: String) { jobs[key]?.cancel() }
    fun decide(yes: Boolean) { asks?.answer?.complete(yes); asks = null }

    private suspend fun get(mine: FetchedFiles, key: String, id: String?, place: String, name: String, at: FileAt): File? {
        val from = client ?: return null
        var got = withContext(io) { mine.begun(place) }; var size: Long? = null; var tries = 0
        while (true) {
            try {
                val piece = from.filePiece(at, got)
                tries = 0
                // What came before was of another content, or of another size.
                if (got > piece.size || (size != null && size != piece.size)) { withContext(io) { mine.restart(place) }; got = 0; size = null; continue }
                if (size == null) {
                    val left = piece.size - got
                    if (!withContext(io) { mine.fits(left) }) { refuse(key, "No room on this phone. It takes ${byteCount(left)} more."); return null }
                    if (left > LARGE && metered() && !allows(key, name, left)) return null
                    size = piece.size
                }
                withContext(io) { mine.add(piece.bytes, place, got) }
                got += piece.bytes.size
                coming = coming + (key to Coming(got, piece.size))
                if (piece.next == null) return withContext(io) { mine.whole(place, name) }
            } catch (e: CancellationException) { throw e }
            catch (e: EnvironmentRefused) {
                refuse(key, e.words)
                // Its card says it, when the library knows: its environment went off, or the person deleted it.
                ask(listOfNotNull(id))
                return null
            } catch (_: Exception) {
                if (from.connectionState() == ConnectionState.Connected) {
                    ask(listOfNotNull(id))
                    if (states[id]?.state == KeptFile.State.deleted || states[id]?.state == KeptFile.State.away) return null
                    if (++tries >= 3) { refuse(key, "Couldn't get it. Press to go on."); return null }
                    delay(PAUSE_MS)
                } else {
                    coming = coming + (key to (coming[key] ?: Coming(got)).copy(waits = true))
                    while (from.connectionState() != ConnectionState.Connected) delay(PAUSE_MS)
                    coming = coming + (key to (coming[key] ?: Coming(got)).copy(waits = false))
                }
            }
        }
    }
    private fun refuse(key: String, words: String) { refused = refused + (key to words) }
    private suspend fun allows(key: String, name: String, size: Long): Boolean {
        decide(false)
        val ask = Large(key, name, size, CompletableDeferred())
        asks = ask
        try { return ask.answer.await() } finally { if (asks === ask) asks = null }
    }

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
    /** No press gets it: not to be had now, or one that isn't in the library and is too large or was sent before it kept any. */
    fun shut(file: ChatReplyFile): Boolean = word(file) != null || (file.file == null && file.state !in setOf("ok", "unchecked"))
    /** The line under its name: how it stands, else where it is and how large. */
    fun line(file: ChatReplyFile, message: ChatMessage): String? {
        if (file.state == "too_large" && file.file == null) return "Too large to fetch"
        word(file)?.let { return it }
        if (file.state !in setOf("ok", "unchecked", "attached", "too_large")) return "Unavailable"
        return line(key(file, message), file.file, size(file))
    }
    fun line(key: String, id: String?, size: Long?): String? {
        coming[key]?.let { c ->
            val all = c.size?.takeIf { it > 2_000_000 } ?: return if (c.waits) "Waiting for the link" else "Getting it"
            return (if (c.waits) "Waiting for the link · " else "") + "${byteCount(c.got)} of ${byteCount(all)}"
        }
        refused[key]?.let { return it }
        val on = id?.let { if (it in here) "On this phone" else states[it]?.on?.let { name -> "On $name" } }
        return listOfNotNull(on, size?.let(::byteCount)).joinToString(" · ").ifEmpty { null }
    }

    companion object {
        fun key(file: ChatReplyFile, message: ChatMessage) = "${message.id}/${file.n}"
        const val LARGE = 100L * 1024 * 1024
        /** Between two looks at a link that is gone, and before a piece that failed is asked for again. */
        const val PAUSE_MS = 1_000L
        /** One call asks about so many. */
        const val ASKED = 40
        const val AGAIN_MS = 20_000L
    }
}

/** What the library says of the files in the conversation shown. */
internal val LocalKeptFiles = staticCompositionLocalOf<KeptFiles?> { null }
