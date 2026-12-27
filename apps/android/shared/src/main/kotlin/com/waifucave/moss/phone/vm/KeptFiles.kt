package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.model.*
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** What the library says of the files in one conversation, or in its list, asked when they are shown; and what this phone gets of them. */
class KeptFiles(private val client: EngineClient?, private val fetches: Fetches = Fetches.shared) {
    var states by mutableStateOf(emptyMap<String, KeptFile>()); private set
    /** The files on their way to this phone, whoever asked for them. */
    val coming: Map<String, Fetches.Coming> get() = fetches.coming
    /** The library's ids of those this phone has. */
    var here: Set<String> get() = fetches.here; private set(v) { fetches.here = v }
    /** Whether what comes now is paid for by its size (mobile data, or a hotspot); the screen names it. */
    var metered: () -> Boolean = { false }
    /** Where a file goes on coming when its screen is left; null: apart from the one who asked. */
    var scope: CoroutineScope? = null
    var io: CoroutineDispatcher = Dispatchers.IO
    /** The small pictures (JPEG) of those the person sent, by their id, as far as they were on screen; and those that have none now. */
    var small by mutableStateOf(emptyMap<String, ByteArray>()); private set
    private var without by mutableStateOf(emptySet<String>())
    /** Why the last press didn't get it, by the same key. */
    var refused by mutableStateOf(emptyMap<String, String>()); private set
    /** Where this phone keeps them; the screen names it. */
    var fetched: FetchedFiles? = null

    /** An older MOSS keeps none and says nothing: every file is then opened as ever. */
    suspend fun ask(ids: List<String>) {
        if (ids.isEmpty()) return
        // (A look at a few small folders: the system may have emptied the caches.)
        fetched?.let { mine -> here = here - ids.toSet() + ids.filter { mine.at(it) != null } }
        val said = try { client?.keptFiles(ids.take(ASKED)) ?: return } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        states = states + said.associateBy { it.id }
        // Deleted for every device of the person's.
        val gone = said.filter { it.state == KeptFile.State.deleted && (it.id in here || it.id in small) }.map { it.id }
        if (gone.isNotEmpty()) { withContext(Dispatchers.IO) { gone.forEach { fetched?.drop(it) } }; here = here - gone.toSet(); small = small - gone.toSet() }
    }

    /** Whether a picture the person sent stands here as one: its small picture, or the place it takes until that comes. */
    fun pictured(file: ChatReplyFile): Boolean {
        val id = file.file ?: return false
        if (!file.picture || file.shown == null) return false
        return id in small || (client != null && id !in without && word(file) == null)
    }
    /** The library may still have a small picture of it. */
    fun mayCome(id: String): Boolean = client != null && id !in without
    /** It is on screen: its small picture is brought, once, and stays on this phone. While the link is gone it is waited for; one there is none
     *  of now keeps the sign of a file. */
    suspend fun look(file: ChatReplyFile) {
        val id = file.file ?: return; val from = client ?: return
        // (A film that came without its still: made late, or lying on another environment. An older engine has none, and it stays a card.)
        val film = com.waifucave.moss.phone.ui.zoomKind(file.name) == com.waifucave.moss.phone.ui.ZoomKind.Film
        if (id in small || (if (film) file.preview != null else !file.picture || file.shown == null && file.preview != null)) return
        val mine = fetched
        withContext(io) { mine?.small(id) }?.let { small = small + (id to it); return }
        while (true) {
            try {
                val bytes = from.libraryPreview("k.$id")
                if (bytes == null) { without = without + id; return }
                if (states[id]?.state == KeptFile.State.deleted) return
                withContext(io) { mine?.keepSmall(bytes, id) }
                small = small + (id to bytes); without = without - id
                return
            } catch (e: CancellationException) { throw e } catch (_: Exception) {
                if (from.connectionState() == ConnectionState.Connected) { without = without + id; return }
                while (from.connectionState() != ConnectionState.Connected) delay(Fetches.PAUSE_MS)
            }
        }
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
     *  when the person stops it. null: it isn't here; [refused] says why, unless it was stopped. [kept]: the library keeps it, and [key] is its id there. */
    suspend fun fetch(key: String, kept: Boolean, name: String, at: FileAt): File? {
        val mine = fetched ?: return null; val from = client ?: return null
        if (kept && states[key]?.state != KeptFile.State.deleted) withContext(io) { mine.at(key)?.also(mine::touch) }?.let { here = here + key; return it }
        refused = refused - key
        val way = Fetches.Way(from, mine, io, scope ?: CoroutineScope(currentCoroutineContext().minusKey(Job) + SupervisorJob()), metered)
        when (val got = fetches.fetch(key, kept, name, at, this, way)) {
            is Fetches.Got.Here -> return got.file
            is Fetches.Got.Refused -> refused = refused + (key to got.words)
            Fetches.Got.Gone, Fetches.Got.Stopped -> {}
        }
        // Its card says it, when the library knows: its environment went off, or the person deleted it.
        if (kept) ask(listOf(key))
        return null
    }
    fun stop(key: String) = fetches.stop(key)
    /** The very large one the person is asked about here. */
    val asks: Fetches.Large? get() = fetches.asks.firstOrNull { it.by === this }
    fun decide(yes: Boolean) { asks?.let { fetches.decide(it.key, yes) } }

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
        if (file.state == "too_large" && file.file == null) return "Too large for this device"
        word(file)?.let { return it }
        if (file.state !in setOf("ok", "unchecked", "attached", "too_large")) return "Unavailable"
        return line(key(file, message), file.file != null, size(file))
    }
    fun line(key: String, kept: Boolean, size: Long?): String? {
        coming[key]?.let { c ->
            val waits = if (c.waits) "Waiting for ${states[key]?.on ?: "your environment"}" else null
            val all = c.size?.takeIf { it > 2_000_000 } ?: return waits ?: "Getting it"
            return listOfNotNull(waits, of(c.got, all)).joinToString(" · ")
        }
        refused[key]?.let { return it }
        val on = if (!kept) null else if (key in here) "On this phone" else states[key]?.on?.let { "On $it" }
        return listOfNotNull(on, size?.let(::byteCount)).joinToString(" · ").ifEmpty { null }
    }

    companion object {
        /** What a file is told by: its id in the library, so it is one wherever it stands; else its place in its message. */
        fun key(file: ChatReplyFile, message: ChatMessage) = file.file ?: "${file.of ?: message.id}/${file.n}"
        /** "61 of 96 MB": the unit once, where both have the same. */
        fun of(got: Long, all: Long): String {
            val whole = byteCount(all); val unit = " " + whole.substringAfterLast(' ')
            return byteCount(got).removeSuffix(unit) + " of " + whole
        }
        /** One call asks about so many. */
        const val ASKED = 40
        const val AGAIN_MS = 20_000L
    }
}

/** What the library says of the files in the conversation shown. */
internal val LocalKeptFiles = staticCompositionLocalOf<KeptFiles?> { null }
