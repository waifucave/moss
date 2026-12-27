package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import kotlinx.coroutines.delay

/** Keep a page of matches when opening a file and coming back. A changed query invalidates its cursor. */
internal class FolderSearch {
    var query by mutableStateOf("")
    var mode by mutableStateOf(FileSearchMode.Both)
    var hits by mutableStateOf(emptyList<FolderHit>())
        private set
    var next by mutableStateOf<String?>(null)
        private set
    var cut by mutableStateOf(false)
        private set
    private var loaded: Pair<String, FileSearchMode>? = null
    var loading by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    val current get() = query.trim() to mode
    suspend fun read(code: CodeTools, id: String, more: Boolean = false) {
        if (more && loading) return
        val key = current
        if (key == loaded && !more) return
        val cursor = if (more) next ?: return else null
        if (!more) { hits = emptyList(); next = null; cut = false; loaded = null }
        if (key.first.isEmpty()) { failed = false; return }
        loading = true
        failed = false
        try {
            if (!more) delay(300)
            val page = code.findFiles(id, key.first, key.second, cursor)
            if (key != current) return
            hits = (hits + page.hits).distinct()
            next = page.next?.takeIf { it != cursor }
            cut = page.cut || (cursor != null && page.next == cursor)
            loaded = key
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { if (key == current) failed = true }
        finally { loading = false }
    }
}

@Composable
internal fun FolderResults(id: String, code: CodeTools, state: FolderSearch, pick: (FolderHit) -> Unit) {
    CodeField(phoneText("Find across the working folder"), state.query, "folder-query") { state.query = it.take(200) }
    AdvancedChoice(phoneText("Search"), FileSearchMode.entries.map { phoneText(it.label) }, state.mode.ordinal) { state.mode = FileSearchMode.entries[it] }
    key(state.current) {
        val scope = rememberCoroutineScope()
        LaunchedEffect(id, state.current) { state.read(code, id) }
        LazyColumn(state = rememberLazyListState()) {
            items(state.hits) { hit ->
                ListItem(headlineContent = { Text(hit.path + (hit.line?.let { phoneText(" · Line {0}", it) } ?: "")) },
                    supportingContent = { hit.text?.let { text -> FadingText(text, MossType.line, MossTheme.colors.secondary, maxLines = 3) } },
                    modifier = Modifier.clickable { pick(hit) }.testTag("file-result"))
            }
            item {
                when {
                    state.loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    state.failed -> TextButton({ scope.launch { state.read(code, id, state.next != null) } }) { Text(phoneText("Retry search")) }
                    state.next != null -> TextButton({ scope.launch { state.read(code, id, true) } }) { Text(phoneText("More results")) }
                    state.hits.isEmpty() && state.query.isNotBlank() && !state.cut -> CodeNote(phoneText("No matches."))
                }
                if (state.cut) CodeNote(phoneText("Only part of this folder was searched."))
            }
        }
    }
}

/** Split around the selected line, not at each newline of a multi-megabyte file. */
internal fun textChunks(text: String, line: Int?): Pair<List<String>, Int?> {
    if (line == null || line <= 0) return text.chunked(8192) to null
    var start = 0
    repeat(line - 1) {
        val end = text.indexOf('\n', start)
        if (end < 0) return text.chunked(8192) to null
        start = end + 1
    }
    if (start >= text.length) return text.chunked(8192) to null
    val end = text.indexOf('\n', start).takeIf { it >= 0 } ?: text.length
    val before = text.substring(0, start).chunked(8192)
    val chunks = before + text.substring(start, end).removeSuffix("\r").chunked(8192).ifEmpty { listOf("") } +
        text.substring((end + 1).coerceAtMost(text.length)).chunked(8192)
    return chunks to before.size
}
