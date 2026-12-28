package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.model.*
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/** The files on their way to this phone: each is fetched once at a time, whoever asks. A second press, in another message, in the library's page or after
 *  the conversation was left and opened again, joins the one under way. Used on the main thread. */
class Fetches {
    /** How far a file is. [waits]: the link is gone; it goes on when that is back. */
    data class Coming(val got: Long = 0, val size: Long? = null, val waits: Boolean = false)
    sealed interface Got {
        data class Here(val file: File) : Got
        /** Why it isn't here, for the person. */
        data class Refused(val words: String) : Got
        /** The library says it: it was deleted, or its environment went off. */
        data object Gone : Got
        data object Stopped : Got
    }
    /** A very large one on mobile data: asked once before it comes, where it was pressed last ([by]). */
    data class Large(val key: String, val name: String, val size: Long, val by: Any, internal val answer: CompletableDeferred<Boolean>)
    /** How one is fetched, by who asks first. [scope]: where it goes on coming when its screen is left. */
    class Way(val client: EngineClient, val files: FetchedFiles, val io: CoroutineDispatcher, val scope: CoroutineScope, val metered: () -> Boolean)

    var coming by mutableStateOf(emptyMap<String, Coming>()); private set
    /** The library's ids of those this phone has. */
    var here by mutableStateOf(emptySet<String>()); internal set
    var asks by mutableStateOf(emptyList<Large>()); private set
    private val jobs = mutableMapOf<String, Deferred<Got>>()
    private val pressed = mutableMapOf<String, Any>()

    /** [key]: what the file is told by: its id in the library, for one it keeps ([kept]). */
    suspend fun fetch(key: String, kept: Boolean, name: String, at: FileAt, by: Any, way: Way): Got {
        pressed[key] = by
        asks = asks.map { if (it.key == key) it.copy(by = by) else it }
        while (true) {
            // (One that was just stopped ends first; then it begins again, from what is there.)
            val under = jobs[key] ?: break
            if (under.isCancelled) under.join() else return result(under)
        }
        coming = coming + (key to Coming())
        val job = way.scope.async(start = CoroutineStart.UNDISPATCHED) {
            // One the library doesn't keep may have changed since: it is got anew each time, in a place of its own, beside what is open.
            val place = if (kept) key else "one-${UUID.randomUUID()}"
            var got: Got = Got.Stopped
            try { got = get(key, kept, place, name, at, way); got }
            finally {
                if (got is Got.Here) { if (kept) here = here + key } else if (!kept) way.files.drop(place)
                jobs.remove(key); pressed.remove(key); coming = coming - key
            }
        }
        if (!job.isCompleted) jobs[key] = job
        return result(job)
    }
    private suspend fun result(job: Deferred<Got>): Got = try { job.await() } catch (e: CancellationException) { currentCoroutineContext().ensureActive(); Got.Stopped }
    /** For pictures: files on their way that stand still. */
    internal fun pose(on: Map<String, Coming>) { coming = on }
    fun stop(key: String) { jobs[key]?.cancel(); decide(key, false) }
    fun stopAll() { jobs.keys.toList().forEach(::stop); here = emptySet() }
    fun decide(key: String, yes: Boolean) {
        val one = asks.firstOrNull { it.key == key } ?: return
        asks = asks - one
        one.answer.complete(yes)
    }

    private suspend fun get(key: String, kept: Boolean, place: String, name: String, at: FileAt, way: Way): Got {
        val client = way.client; val mine = way.files; val io = way.io
        var got = withContext(io) { mine.begun(place) }; var size: Long? = null; var tries = 0; var asked = false
        while (true) {
            try {
                val piece = client.filePiece(at, got)
                // What came before was of another content, or of another size.
                if (got > piece.size || (size != null && size != piece.size)) { withContext(io) { mine.restart(place) }; got = 0; size = null; continue }
                if (size == null) {
                    val left = piece.size - got
                    if (!withContext(io) { mine.fits(left) }) return Got.Refused("No room on this phone. It takes ${byteCount(left)} more.")
                    if (left > LARGE && !asked && way.metered()) { asked = true; if (!allows(key, name, left)) return Got.Stopped }
                    size = piece.size
                }
                withContext(io) { mine.add(piece.bytes, place, got) }
                got += piece.bytes.size
                coming = coming + (key to Coming(got, piece.size))
                if (piece.next == null) return Got.Here(withContext(io) { mine.whole(place, name, piece.size) })
                tries = 0
            } catch (e: CancellationException) { throw e }
            catch (e: EnvironmentRefused) { return Got.Refused(e.words) }
            catch (_: Exception) {
                // (It goes on from what is there, whatever became of it.)
                got = withContext(io) { mine.begun(place) }
                if (client.connectionState() == ConnectionState.Connected) {
                    if (kept) {
                        val state = try { client.keptFiles(listOf(key)).firstOrNull()?.state } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
                        if (state == KeptFile.State.deleted || state == KeptFile.State.away) return Got.Gone
                    }
                    if (++tries >= 3) return Got.Refused("Couldn't get it. Press to go on.")
                    delay(PAUSE_MS)
                } else {
                    waits(key, true)
                    while (client.connectionState() != ConnectionState.Connected) delay(PAUSE_MS)
                    waits(key, false)
                }
            }
        }
    }
    private fun waits(key: String, on: Boolean) { coming = coming + (key to (coming[key] ?: Coming()).copy(waits = on)) }
    private suspend fun allows(key: String, name: String, size: Long): Boolean {
        val ask = Large(key, name, size, pressed[key] ?: this, CompletableDeferred())
        asks = asks + ask
        try { return ask.answer.await() } finally { asks = asks.filterNot { it.key == key } }
    }

    companion object {
        /** This phone's one. */
        val shared = Fetches()
        const val LARGE = 100L * 1024 * 1024

        /** Whether a moving picture nobody pressed comes by itself. On mobile data only a small one of a known size does: else its first
         *  frame stands until it is pressed. */
        fun byItself(size: Long?, metered: Boolean): Boolean = if (metered) (size ?: Long.MAX_VALUE) <= 3L * 1024 * 1024 else (size ?: 0) <= LARGE
        /** Between two looks at a link that is gone, and before a piece that failed is asked for again. */
        const val PAUSE_MS = 1_000L
    }
}
