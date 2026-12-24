package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.FileAt
import com.waifucave.moss.phone.model.LibraryItem
import com.waifucave.moss.phone.model.LibrarySpace
import com.waifucave.moss.phone.model.byteCount
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withContext

/** The library's list as the phone shows it, and what is done with a file of it. */
class LibraryModel(private val client: EngineClient) {
    val kept = KeptFiles(client)
    var query by mutableStateOf("")
    var items by mutableStateOf(emptyList<LibraryItem>()); private set
    var space by mutableStateOf<LibrarySpace?>(null); private set
    var loaded by mutableStateOf(false); private set
    var failed by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    /** The one the person is asked about before it is deleted. */
    var deleting by mutableStateOf<LibraryItem?>(null)
    private var next: String? = null
    private var paging = false

    suspend fun load() {
        val asked = query
        try {
            val page = client.library(asked, null)
            if (asked != query) return
            items = page.items; next = page.next; failed = false
        } catch (e: CancellationException) { throw e } catch (_: Exception) { if (asked != query) return; failed = true }
        loaded = true
        readSpace()
        kept.ask(items.mapNotNull { it.kept.firstOrNull() })
    }
    private suspend fun readSpace() { try { space = client.librarySpace() } catch (e: CancellationException) { throw e } catch (_: Exception) {} }

    /** The last one shown came into view. */
    suspend fun more(after: LibraryItem) {
        val from = next
        if (after.id != items.lastOrNull()?.id || from == null || paging) return
        paging = true
        try {
            val asked = query; val page = client.library(asked, from)
            if (asked != query) return
            val have = items.map { it.id }.toSet(); val new = page.items.filter { it.id !in have }
            items = items + new; next = page.next
            kept.ask(new.mapNotNull { it.kept.firstOrNull() })
        } catch (e: CancellationException) { throw e } catch (_: Exception) {} finally { paging = false }
    }
    suspend fun open(item: LibraryItem): File? = kept.fetch(key(item), item.kept.isNotEmpty(), item.name, FileAt.Library(item.id))
    /** What it is told by, as on a message's card: the library's id for one it keeps. */
    fun key(item: LibraryItem) = item.kept.firstOrNull() ?: item.id
    suspend fun delete(item: LibraryItem) {
        error = null
        try { client.removeFromLibrary(item.kept) } catch (e: CancellationException) { throw e } catch (_: Exception) { error = "It wasn't deleted. Try again."; return }
        item.kept.forEach(kept::stop)
        withContext(kept.io) { item.kept.forEach { kept.fetched?.drop(it) } }
        items = items.filterNot { it.id == item.id }
        readSpace()
    }

    private fun here(item: LibraryItem) = item.kept.firstOrNull()?.let { it in kept.here } == true
    /** It can't be had now: only on an environment that is off, and not on this phone. */
    fun away(item: LibraryItem) = item.off && !here(item)
    /** The line under its name. */
    fun line(item: LibraryItem): String {
        val key = key(item)
        if (key in kept.coming || key in kept.refused) kept.line(key, item.kept.isNotEmpty(), item.size)?.let { return it }
        // The main environment's name stands once, under the list.
        val main = space?.on.equals(item.on, ignoreCase = true)
        val place = if (here(item)) "On this phone" else if (item.off) "On ${item.on}, which is off" else if (main) null else "On ${item.on}"
        return listOfNotNull(if (item.attached) "Sent by you" else if (item.own) "Yours" else item.of, place, item.size?.let(::byteCount)).joinToString(" · ")
    }
    val foot: String? get() = space?.let { s ->
        "${byteCount(s.bytes)} kept on ${s.on}." + when (s.waiting) { 0 -> ""; 1 -> " 1 file is still being copied there."; else -> " ${s.waiting} files are still being copied there." }
    }
}
