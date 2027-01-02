package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.Sealed
import kotlinx.coroutines.CancellationException

/** The folders a session or chat works in beside its own: the person gives it one of its environment's, and takes it back. */
class FoldersModel(val row: SessionRow, private val client: EngineClient) {
    /** The ones it has; null: not read yet. */
    var given by mutableStateOf<List<String>?>(null)
        private set
    /** Folders of that environment the person started in last. */
    private var recent by mutableStateOf<List<String>>(emptyList())
    /** Why the last press did nothing, in the environment's words. */
    var refused by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var typed by mutableStateOf("")

    private val home = "home/${row.computer}/"
    /** The ones to pick from: neither its own folder nor one it has. */
    val offered: List<String> get() = recent.filter { it != row.root && it !in given.orEmpty() }

    suspend fun load() {
        read()
        recent = try { client.recentStart().roots.filter { it.startsWith(home) } } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
    }
    private suspend fun read() {
        try {
            val folders = client.messageBox(row.id).folders
            if (folders == null) refused = "This ${if (row.chat) "chat" else "session"} can’t be given folders."
            given = folders.orEmpty()
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            if (given == null) { given = emptyList(); refused = "${row.computer} can’t be reached now." }
        }
    }

    suspend fun add(path: String) {
        val at = path.trim()
        act(if (at.startsWith("home/") || at.startsWith("/")) at else home + at.removePrefix("~/"), true)
    }
    suspend fun addTyped() {
        if (busy || typed.isBlank()) return
        val sent = typed
        add(sent)
        if (refused == null && typed == sent) typed = ""
    }
    suspend fun remove(path: String) = act(path, false)

    private suspend fun act(path: String, on: Boolean) {
        if (busy) return
        busy = true; refused = null
        try {
            try {
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { client.act(row.id, BoxAct.Folder(path, on)) }
                given = given.orEmpty().filterNot { it == path } + if (on) listOf(path) else emptyList()
            }
            catch (e: CancellationException) { throw e }
            catch (e: EnvironmentRefused) { refused = Sealed.visible(e.words) }
            catch (_: Exception) { refused = "That didn’t work." }
            read()
        } finally { busy = false }
    }

    companion object {
        /** A session of the person's own takes some; a side chat only reads. */
        fun can(row: SessionRow) = row.kind == "coding" && row.bot == null && row.parent == null && row.sideOf == null
        /** A folder as it is written there: its place in the home folder. */
        fun words(path: String): String {
            val short = path.substringAfter("home/").substringAfter('/', "")
            return if (path.startsWith("home/") && short.isNotEmpty()) short else path
        }
    }
}
