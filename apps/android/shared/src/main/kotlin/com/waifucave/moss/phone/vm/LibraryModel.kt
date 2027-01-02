package com.waifucave.moss.phone.vm

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.EnvironmentRefused
import com.waifucave.moss.phone.model.FileAt
import com.waifucave.moss.phone.model.LibraryAsk
import com.waifucave.moss.phone.model.LibraryItem
import com.waifucave.moss.phone.model.LibrarySpace
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.ui.phoneText
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** The library's list as the phone shows it, and what is done with a file of it. */
class LibraryModel(private val client: EngineClient) {
    val kept = KeptFiles(client)
    /** What of the library is asked for. */
    var ask by mutableStateOf(LibraryAsk())
    var query: String
        get() = ask.words
        set(words) { ask = ask.copy(words = words) }
    var items by mutableStateOf(emptyList<LibraryItem>()); private set
    var space by mutableStateOf<LibrarySpace?>(null); private set
    var loaded by mutableStateOf(false); private set
    var failed by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    /** The one the person is asked about before it is deleted. */
    var deleting by mutableStateOf<LibraryItem?>(null)
    private var next: String? = null
    /** The list whose next page is on its way: another list's doesn't wait for it. */
    private var paging: LibraryAsk? = null
    /** The next page was asked for and didn't come. Nothing on the page asks for it again, so the next reading of the list does. */
    private var missed = false

    /** What the list shown was asked for. */
    private var of: LibraryAsk? = null
    /** Deleted here: out of the list at once, also while the environment's still has it. */
    private val gone = mutableSetOf<String>()

    /** Reads the list, and again as long as the page is open: soon while the environment is still looking, else for what is made meanwhile. */
    suspend fun follow() {
        if (client is com.waifucave.moss.phone.demo.DemoEngineClient) { load(); return }
        while (true) delay(if (load()) AGAIN_ASKING_MS else AGAIN_OPEN_MS)
    }
    /** Whether the environment is still looking. */
    suspend fun load(): Boolean {
        val asked = ask
        val page = try { client.library(asked.copy(words = asked.words.trim()), null) } catch (e: CancellationException) { throw e } catch (_: Exception) {
            if (asked != ask) return false
            if (of != asked) { items = emptyList(); next = null; of = asked; missed = false }
            failed = true; loaded = true
            return false
        }
        if (asked != ask) return false
        // A later failure leaves the fresh prefix and its cursor together. A concurrent search or scroll wins.
        val before = items
        val depth = if (of == asked) (before.size + PAGE - 1) / PAGE else 1
        val fresh = page.items.toMutableList()
        var last = page
        var partial = false
        if (depth > 1 && last.asking) return true
        for (index in 1 until depth) {
            val cursor = last.next ?: break
            val later = try { client.library(asked.copy(words = asked.words.trim()), cursor) }
                catch (e: CancellationException) { throw e } catch (_: Exception) {
                    if (ask != asked || items !== before) return false
                    partial = true
                    break
                }
            last = later
            if (ask != asked || items !== before) return false
            if (last.asking || last.next == cursor) return true
            fresh.addAll(last.items)
        }
        if (of != asked || last.next == null) missed = false
        if (partial) missed = true
        items = fresh.filter { it.id !in gone }.distinctBy { it.id }
        next = last.next
        of = asked; failed = partial; loaded = !(items.isEmpty() && page.asking)
        readSpace()
        val unknown = items.mapNotNull { it.kept.firstOrNull() }.filter { it !in kept.states }
        if (unknown.isNotEmpty()) kept.ask(unknown)
        if (!partial && missed && ask == asked) items.lastOrNull()?.let { more(it) }
        return page.asking
    }
    private suspend fun readSpace() { try { space = client.librarySpace() } catch (e: CancellationException) { throw e } catch (_: Exception) {} }

    /** The last one shown came into view. */
    suspend fun more(after: LibraryItem) {
        val from = next; val asked = ask
        if (after.id != items.lastOrNull()?.id || from == null || paging == asked || of != asked) return
        paging = asked; missed = false
        try {
            val page = client.library(asked.copy(words = asked.words.trim()), from)
            if (asked != ask || of != asked) return
            if (next != from) { missed = true; return }
            val have = gone + items.map { it.id }; val new = page.items.filter { it.id !in have }
            items = items + new; next = page.next; failed = false
            kept.ask(new.mapNotNull { it.kept.firstOrNull() })
        } catch (e: CancellationException) { if (asked == ask) missed = true; throw e } catch (_: Exception) { if (asked == ask && of == asked && next == from) { missed = true; failed = true } } finally { if (paging == asked) paging = null }
    }
    suspend fun open(item: LibraryItem): File? = kept.fetch(key(item), item.kept.isNotEmpty(), item.name, FileAt.Library(item.id))
    /** The small pictures of its files, asked for once each as their row comes into view. */
    var previews by mutableStateOf(emptyMap<String, ByteArray>()); private set
    private val previewed = mutableSetOf<String>()
    suspend fun preview(item: LibraryItem) {
        if (item.kind != "picture" && item.kind != "video" || item.off || !previewed.add(item.id)) return
        try { client.libraryPreview(item.id)?.let { previews = previews + (item.id to it) } }
        catch (e: CancellationException) { previewed -= item.id; throw e } catch (_: Exception) { previewed -= item.id }
    }
    /** What it is told by, as on a message's card: the library's id for one it keeps. */
    fun key(item: LibraryItem) = item.kept.firstOrNull() ?: item.id
    suspend fun delete(item: LibraryItem) {
        error = null
        try { withContext(kotlinx.coroutines.NonCancellable) { client.removeFromLibrary(item.kept) } }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = (e as? EnvironmentRefused)?.words ?: "It wasn't deleted. Try again."; return }
        item.kept.forEach(kept::stop)
        withContext(kept.io) { item.kept.forEach { kept.fetched?.drop(it) } }
        gone += item.id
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
        val place = when {
            here(item) -> phoneText("On this phone")
            item.off -> phoneText("On {0}, which is off", item.on)
            main -> null
            else -> phoneText("On {0}", item.on)
        }
        return listOfNotNull(if (item.attached) phoneText("Sent by you") else if (item.own) phoneText("Yours") else item.of, place, item.size?.let(::byteCount)).joinToString(" · ")
    }
    val foot: String? get() = space?.let { s ->
        phoneText("{0} kept on {1}.", byteCount(s.bytes), s.on) + when (s.waiting) {
            0 -> ""
            1 -> phoneText(" 1 file is still being copied there.")
            else -> phoneText(" {0} files are still being copied there.", s.waiting)
        }
    }

    companion object {
        const val PAGE = 60
        const val AGAIN_ASKING_MS = 1_000L
        const val AGAIN_OPEN_MS = 10_000L
    }
}
