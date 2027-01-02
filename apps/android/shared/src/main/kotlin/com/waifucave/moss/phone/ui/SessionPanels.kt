package com.waifucave.moss.phone.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.PanelTab
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.*
import java.io.File
import java.io.RandomAccessFile

internal enum class CodeAction { Unread, Rename, Pin, Unpin, Archive, Changes, Files, Options, FinishProject, NestUnder, TopLevel }

@Composable
internal fun SessionActionPanel(row: SessionRow, sessions: SessionsListModel, action: CodeAction?, archived: () -> Unit, initialPath: String? = null,
                                /** To the conversation, out of whatever this was opened from. */ toSession: (() -> Unit)? = null, close: () -> Unit) {
    if (action == null) return
    if (action == CodeAction.FinishProject) {
        if (row.isProjectLead) FinishProjectDialog(row, sessions, close)
        else LaunchedEffect(row.id) { close() }
        return
    }
    var title by remember(action) { mutableStateOf(row.title.orEmpty()) }
    var edit by remember { mutableStateOf<SessionEdit?>(when (action) {
        CodeAction.Pin, CodeAction.Unpin -> SessionEdit.Pinned(action == CodeAction.Pin)
        CodeAction.Unread -> SessionEdit.Unread
        CodeAction.Archive -> SessionEdit.Archived(true)
        CodeAction.TopLevel -> SessionEdit.Under(null)
        else -> null
    }) }
    var failed by remember { mutableStateOf(false) }
    var reason by remember { mutableStateOf<String?>(null) }
    val change = edit
    when {
        failed -> AlertDialog(onDismissRequest = close, title = { Text(phoneText("Couldn’t update the session")) },
            text = { reason?.let { Text(it) } },
            confirmButton = { TextButton(onClick = close) { Text("OK") } })
        change != null -> LaunchedEffect(change) {
            try {
                sessions.organize(row.id, change)
                close()
                if (action == CodeAction.Archive || action == CodeAction.Unread) archived()
            } catch (e: CancellationException) { throw e } catch (e: Exception) { reason = (e as? EnvironmentRefused)?.words; failed = true }
        }
        action == CodeAction.Rename -> AlertDialog(onDismissRequest = close, title = { Text(if (row.sideOf != null) phoneText("Rename") else phoneText("Rename session")) },
            text = {
                if (!row.isPrivate) KeptField("rename/${row.id}", title, { title = it }, base = row.title.orEmpty(), label = phoneText("Title"))
                OutlinedTextField(title, { title = it }, singleLine = true, label = { Text(phoneText("Title")) }, modifier = Modifier.testTag("session-rename"))
            },
            dismissButton = { TextButton(onClick = close) { Text(phoneText("Cancel")) } },
            confirmButton = { TextButton(enabled = title.isNotBlank() && title.length <= 200,
                onClick = { edit = SessionEdit.Title(title.trim()) }) { Text(phoneText("Save")) } })
        action == CodeAction.NestUnder -> NestSheet(SessionNest.places(row, sessions.rows), SessionNest.upper(row, sessions.rows)?.id, close) { edit = SessionEdit.Under(it) }
        else -> ReadPanel(row.id, sessions, action, initialPath, toSession ?: close, close)
    }
}

@Composable
private fun ReadPanel(id: String, sessions: SessionsListModel, action: CodeAction, initialPath: String?, toSession: () -> Unit, close: () -> Unit) {
    // The files are where they were left, while their tab is open.
    val kept = LocalPanels.current?.model?.panels?.takeIf { action == CodeAction.Files }
    val left = kept?.folder?.takeIf { initialPath == null }
    var path by remember { mutableStateOf(initialPath ?: left?.first.orEmpty()) }
    var file by remember { mutableStateOf(initialPath != null || left?.second == true) }
    SideEffect { kept?.folder = path to file }
    var search by remember(id) { mutableStateOf(false) }
    var hit by remember(id) { mutableStateOf<FolderHit?>(null) }
    val searchState = remember(id) { FolderSearch() }
    val canSearch = "fileSearch" in sessions.client.code.controls.collectAsState().value.features
    var patch by remember { mutableStateOf<FileChange?>(null) }
    var base by remember { mutableStateOf<String?>(null) }
    var target by remember { mutableStateOf<String?>(null) }
    var preview by remember { mutableStateOf<String?>(null) }
    val op = rememberSheetOperation()
    val code = sessions.client.code
    var changes by remember { mutableStateOf<SessionChanges?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf(false) }
    val c = MossTheme.colors
    // What isn't saved yet is asked about before the file it is of is left.
    val open = when { search -> hit?.path; preview != null -> preview; action == CodeAction.Files && file -> path; else -> null }
    val edit = open?.let { sessions.edit(id, it) }
    val here = key(edit) { rememberCoroutineScope() }
    var leaving by remember { mutableStateOf<(() -> Unit)?>(null) }
    // One that is being saved is kept with its words: it may wait for a card, which stands in the session behind this page.
    fun leave(then: () -> Unit) { if (edit?.saving == true) then() else if (edit?.dirty == true) leaving = then else { open?.let { sessions.endEdit(id, it) }; then() } }
    val shut by rememberUpdatedState { leave(close) }
    val unsaved by rememberUpdatedState(edit?.dirty == true && !edit.saving)
    fun back() = leave {
        when {
            hit != null -> hit = null
            search -> search = false
            preview != null -> preview = null
            patch != null -> patch = null
            path.isNotEmpty() -> { path = path.substringBeforeLast('/', ""); file = false }
            else -> close()
        }
    }
    val column = LocalPanelColumn.current
    val tab = PanelTab.Own(when (action) { CodeAction.Changes -> CodePage.Changes; CodeAction.Options -> CodePage.Options; else -> CodePage.Files })
    val within = search || path.isNotEmpty() || patch != null
    val page: @Composable () -> Unit = {
        BackHandler(search || path.isNotEmpty() || patch != null || unsaved) { back() }
        leaving?.let { then -> if (edit != null) UnsavedFile(edit, here, { leaving = null }) { sessions.endEdit(id, edit.path); leaving = null; then() } }
        Column(Modifier.fillMaxWidth().fillMaxHeight(if (column == null) .9f else 1f).testTag("panel-" + action.name)) {
            if (column != null) PanelHead(tab, { shut() }, within = within, before = ::leave)
            Column(Modifier.weight(1f).padding(horizontal = 16.dp)) {
            if (column == null || within || canSearch && action == CodeAction.Files) Row(verticalAlignment = Alignment.CenterVertically) {
                if (within) IconButton(onClick = { back() }) { Icon(MossIcon.ArrowLeft.vector, phoneText("Back")) }
                NameText(hit?.path ?: (if (search) phoneText("Search all files") else null) ?: preview ?: patch?.path ?: path.ifEmpty { if (column == null) phoneText(action.name) else "" }, MossType.title, c.text, Modifier.weight(1f))
                if (action == CodeAction.Files && !search && canSearch) {
                    TextButton({ search = true }, Modifier.testTag("find-files")) { Text(phoneText("Search all")) }
                }
                if (column == null) TextButton(onClick = { shut() }) { Text(phoneText("Done")) }
            }
            if (column == null) PanelTabs(tab, before = ::leave)
            val shown = patch
            when {
                search && hit == null -> if (canSearch) FolderResults(id, code, searchState) { picked ->
                    if (picked.folder) { search = false; path = picked.path; file = false }
                    else hit = picked
                } else CodeNote(phoneText("Search is unavailable on this connection."))
                search -> hit?.let { FilePreview(id, it.path, sessions, it.line, toSession, ::back) }
                action == CodeAction.Files -> key(path, file) {
                    if (file) {
                        val tabs = sessions.recentFiles(id)
                        if (tabs.size > 1) Row(Modifier.horizontalScroll(rememberScrollState())) {
                            tabs.forEach { tab -> FilterChip(path == tab, { if (path != tab) leave { path = tab } }, { Text(tab.substringAfterLast('/')) }) }
                        }
                        FilePreview(id, path, sessions, toSession = toSession, away = ::back)
                    }
                    else FolderBrowser(id, path, sessions) { child, isFile -> path = child; file = isFile }
                }
                action == CodeAction.Options -> OptionsPanel(id, sessions)
                preview != null -> key(preview) { FilePreview(id, requireNotNull(preview), sessions, toSession = toSession, away = ::back) }
                shown != null -> {
                    op.Status()
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        shown.mark?.let { mark ->
                            TextButton(enabled = !op.busy, onClick = {
                                op.run {
                                    code.markSeen(id, shown.sourcePath, mark, !shown.seen)
                                    patch = shown.copy(seen = !shown.seen)
                                    retry++
                                }
                            }) { Text(if (shown.seen) phoneText("Mark unseen") else phoneText("Mark seen")) }
                        }
                        if (shown.status != "deleted") TextButton({ preview = shown.sourcePath }) { Text(phoneText("Open file")) }
                    }
                    PatchView(shown, code, id, base, target)
                }
                else -> {
                    LaunchedEffect(id, retry, base, target) {
                        error = false
                        changes = null
                        try { changes = code.compare(id, base, target) }
                        catch (e: CancellationException) { throw e } catch (_: Exception) { error = true }
                    }
                    val result = changes
                    if (error) RetryPanel { retry++ }
                    else if (result == null) CircularProgressIndicator()
                    else LazyColumn {
                        item {
                            if (result.bases.isNotEmpty()) AdvancedChoice(phoneText("Compare with"), result.bases, result.bases.indexOf(result.base)) { base = result.bases[it] }
                            if (result.targets.isNotEmpty()) AdvancedChoice(phoneText("Compare"), result.targets, result.targets.indexOf(result.target)) { target = result.targets[it] }
                            val count = if (result.files.size == 1) phoneText("1 file") else phoneText("{0} files", result.files.size)
                            Text(count + "   +" + result.files.sumOf { it.added } + "   −" + result.files.sumOf { it.removed }, style = MossType.name)
                            if (LocalDemoExamples.current == null) PullRequests(id, code)
                        }
                        result.notice?.let { item { Text(it, color = c.secondary) } }
                        if (result.files.isEmpty() && result.notice == null) item { Text(phoneText("No changes")) }
                        items(result.files) { change ->
                            ListItem(headlineContent = { FadingText(change.path, MossType.body, c.text, maxLines = 2) },
                                supportingContent = { Text("${phoneText(change.status)}   +${change.added}   −${change.removed}" + if (change.seen) phoneText(" · Seen") else "") },
                                modifier = Modifier.clickable { patch = change }.testTag("changed-file"))
                        }
                    }
                }
            }
        }
        }
    }
    if (column != null) Beside(column, page) else ModalBottomSheet(onDismissRequest = { shut() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true,
        // Pulled down with something unsaved, it stays and asks.
        confirmValueChange = { to -> if (to == SheetValue.Hidden && unsaved) { shut(); false } else true }),
        containerColor = c.background) { page() }
}

/** The session's own switches. What the environment says after a press is what shows. */
@Composable
private fun OptionsPanel(id: String, sessions: SessionsListModel) {
    var options by remember(id) { mutableStateOf<SessionOptions?>(null) }
    var optionsRead by remember(id) { mutableIntStateOf(0) }
    var retry by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf(false) }
    var refused by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    LaunchedEffect(id, retry) {
        error = false
        try { options = sessions.options(id) }
        catch (e: CancellationException) { throw e } catch (_: Exception) { error = true }
    }
    fun set(change: SessionOption) {
        scope.launch {
            refused = null
            try {
                withContext(NonCancellable) { sessions.setOption(id, change) }
                options = options?.let { current ->
                    when (change) {
                        is SessionOption.Awake -> current.copy(awake = change.on)
                        is SessionOption.Connector -> current.copy(connectors = current.connectors.map { if (it.id == change.id) it.copy(on = change.on) else it })
                    }
                }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { refused = (e as? EnvironmentRefused)?.words ?: phoneText("Couldn’t change this.") }
            val read = ++optionsRead
            try {
                val now = sessions.options(id)
                if (read == optionsRead) options = now
            } catch (e: CancellationException) { throw e } catch (_: Exception) { }
        }
    }
    val shown = options
    if (shown == null) { if (error) RetryPanel { retry++ } else CircularProgressIndicator() }
    else LazyColumn {
        refused?.let { why -> item { Text(why, color = c.destructive) } }
        item {
            ListItem(headlineContent = { Text(phoneText("Keep awake")) },
                supportingContent = { Text(phoneText("The environment doesn’t go to sleep until you archive this session or turn this off.")) },
                trailingContent = { SettingsSwitch(shown.awake, true, Modifier.testTag("session-awake")) { set(SessionOption.Awake(it)) } })
        }
        if (shown.connectors.isNotEmpty()) item { Text(phoneText("Connectors"), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(16.dp)) }
        items(shown.connectors) { item ->
            ListItem(headlineContent = { FadingText(item.name, MossType.body, c.text) },
                trailingContent = { SettingsSwitch(item.on, true, Modifier.testTag("connector-" + item.id)) { set(SessionOption.Connector(item.id, it)) } })
            SessionPageLinks(item, id, sessions.client)
        }
    }
}

@Composable
internal fun PatchView(change: FileChange, code: CodeTools? = null, id: String = "", base: String? = null, target: String? = null) {
    val c = MossTheme.colors
    var split by remember { mutableStateOf(false) }
    val gaps = remember(change.lines) { patchGaps(change.lines) }
    if (change.lines.isNotEmpty()) TextButton({ split = !split }) { Text(if (split) phoneText("Unified") else phoneText("Side by side")) }
    LazyColumn(Modifier.fillMaxSize().testTag("file-patch")) {
        change.from?.let { item { Text(phoneText("From {0}", it), color = c.secondary) } }
        if (change.lines.isEmpty()) item {
            Text(when { change.binary -> phoneText("Binary file"); change.tooLarge -> phoneText("Too large to compare"); else -> phoneText("No line changes") })
        }
        items(change.lines.size) { i ->
            val line = change.lines[i]
            if (code != null) gaps[i]?.let { gap -> UnchangedLines(gap, code, id, change.sourcePath, base, target) }
            if (split && line.kind != "header") {
                Row(Modifier.fillMaxWidth()) {
                    for (left in listOf(true, false)) {
                        val show = if (left) line.kind != "add" else line.kind != "del"
                        val number = if (left) line.old else line.new
                        val color = when { !show -> Color.Transparent; line.kind == "add" -> c.success.copy(alpha = .13f)
                            line.kind == "del" -> c.destructive.copy(alpha = .13f); else -> Color.Transparent }
                        Text(if (show) (number?.let { "$it  " } ?: "") + line.text else "", style = MossType.footnote.copy(fontFamily = FontFamily.Monospace),
                            modifier = Modifier.weight(1f).background(color).padding(3.dp))
                    }
                }
                return@items
            }
            // As on the iPhone: the words in their own colour, and what came or went on a tint.
            val ground = when (line.kind) { "add" -> c.success.copy(alpha = 0.13f); "del" -> c.destructive.copy(alpha = 0.13f); else -> Color.Transparent }
            val prefix = when (line.kind) { "add" -> "+"; "del" -> "−"; "header" -> ""; else -> " " }
            Text(prefix + line.text, modifier = Modifier.fillMaxWidth().background(ground).padding(vertical = 2.dp),
                style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), color = if (line.kind == "header") c.secondary else c.text)
        }
    }
}

@Composable
private fun RetryPanel(retry: () -> Unit) {
    Text(phoneText("Couldn’t open this item."))
    TextButton(onClick = retry) { Text(phoneText("Retry")) }
}

@Composable
private fun FolderBrowser(id: String, path: String, sessions: SessionsListModel, open: (String, Boolean) -> Unit) {
    var entries by remember { mutableStateOf(emptyList<FolderItem>()) }
    var offset by remember { mutableLongStateOf(0L) }
    var next by remember { mutableStateOf<Long?>(null) }
    var error by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(offset, attempt) {
        loading = true; error = false
        try {
            val page = sessions.folder(id, path, offset)
            require(page.next == null || page.next > offset)
            val valid = requireNotNull(page.entries).filter { runCatching { childPath(path, it.name) }.isSuccess }
            entries = (entries + valid).distinctBy { it.name }
            next = page.next
        } catch (e: CancellationException) { throw e } catch (_: Exception) { error = true }
        finally { loading = false }
    }
    var filter by remember { mutableStateOf("") }
    CodeField(phoneText("Find in this folder"), filter, "file-search") { filter = it }
    LazyColumn {
        if (path.isEmpty() && sessions.recentFiles(id).isNotEmpty() && filter.isEmpty()) {
            item { WorkHeading(phoneText("Recent files")) }
            items(sessions.recentFiles(id)) { recent -> TextButton({ open(recent, true) }) { Text(recent) } }
            item { WorkHeading(phoneText("Folder")) }
        }
        items(entries.filter { it.name.contains(filter, true) }, key = { it.name }) { entry ->
            ListItem(headlineContent = { FadingText(entry.name, MossType.body, MossTheme.colors.text, maxLines = 2) },
                leadingContent = { Icon(if (entry.folder) MossIcon.Folder.vector else MossIcon.File.vector, null) },
                modifier = Modifier.clickable { open(childPath(path, entry.name), !entry.folder) })
        }
        item {
            when {
                error -> RetryPanel { attempt++ }
                loading -> CircularProgressIndicator()
                next != null -> TextButton(onClick = { next?.let { offset = it } }) { Text(phoneText("Load more")) }
                entries.isEmpty() -> Text(phoneText("Empty folder"))
            }
        }
    }
}

private sealed interface Preview {
    class TextFile(val lines: List<String>, val selected: Int?) : Preview
    class Picture(val bitmap: Bitmap, val pages: Int = 1) : Preview
    data object Unsupported : Preview
}

// PdfRenderer needs a seekable descriptor. Unlink the private file before writing any bytes.
private fun render(bytes: ByteArray, cache: File, page: Int, line: Int?): Preview {
    if (bytes.size >= 5 && String(bytes, 0, 5, Charsets.US_ASCII) == "%PDF-") {
        val temp = File.createTempFile("page", null, cache)
        return RandomAccessFile(temp, "rw").use { handle ->
            check(temp.delete())
            handle.write(bytes)
            handle.seek(0)
            ParcelFileDescriptor.dup(handle.fd).use { descriptor ->
                PdfRenderer(descriptor).use { pdf ->
                    pdf.openPage(page).use { p ->
                        val scale = 2000f / maxOf(p.width, p.height).coerceAtLeast(1)
                        val image = Bitmap.createBitmap((p.width * scale).toInt().coerceAtLeast(1),
                            (p.height * scale).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
                        image.eraseColor(android.graphics.Color.WHITE)
                        p.render(image, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        Preview.Picture(image, pdf.pageCount)
                    }
                }
            }
        }
    }
    val opts = BitmapFactory.Options().also { it.inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    if (opts.outWidth > 0 && opts.outHeight > 0) {
        opts.inJustDecodeBounds = false
        while (maxOf(opts.outWidth, opts.outHeight) / opts.inSampleSize.coerceAtLeast(1) > 3072) opts.inSampleSize = opts.inSampleSize.coerceAtLeast(1) * 2
        return Preview.Picture(requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)))
    }
    if (bytes.any { it == 0.toByte() }) return Preview.Unsupported
    val text = try { bytes.decodeToString(throwOnInvalidSequence = true) } catch (_: Exception) { return Preview.Unsupported }
    val (chunks, target) = textChunks(text, line)
    return Preview.TextFile(chunks, target)
}

@Composable
private fun FilePreview(id: String, path: String, sessions: SessionsListModel, line: Int? = null, /** Back to the session behind this page. */ toSession: (() -> Unit)? = null,
                        /** Back to where the file was opened. */ away: () -> Unit) {
    val cache = LocalContext.current.cacheDir
    var read by remember { mutableStateOf<SessionFile?>(null) }
    val bytes = read?.bytes
    var page by remember { mutableIntStateOf(0) }
    var retry by remember { mutableIntStateOf(0) }
    var result by remember { mutableStateOf<Preview?>(null) }
    var error by remember { mutableStateOf(false) }
    var tooLarge by remember { mutableStateOf(false) }
    LaunchedEffect(page, retry) {
        result = null; error = false
        try {
            val data = read ?: withContext(Dispatchers.IO) { sessions.file(id, path) }.also { read = it }
            sessions.viewed(id, path)
            result = withContext(Dispatchers.IO) { render(data.bytes, cache, page, line) }
        } catch (e: CancellationException) { throw e }
        catch (_: PreviewTooLarge) { tooLarge = true }
        catch (_: Exception) { error = true }
    }
    val canSave = "saveFile" in sessions.client.code.controls.collectAsState().value.features
    // One that was saved while this page was closed is done: the file is shown as the environment has it.
    LaunchedEffect(Unit) { sessions.edit(id, path)?.let { if (!it.dirty && !it.saving) sessions.endEdit(id, path) } }
    val edit = sessions.edit(id, path)
    if (edit != null) {
        // Read again once it is done: what is shown is what the environment has.
        val root = sessions.known(id)?.root
        val waits = root != null && LocalWaitingCards.current.any { it.asksToWrite(id, root, path) }
        FileEditor(edit, toSession.takeIf { waits }, away) { sessions.endEdit(id, path); read = null; retry++ }
        return
    }
    bytes?.let { HandoffActions(path.substringAfterLast('/'), it) }
    when (val preview = result) {
        null -> if (tooLarge) Text(phoneText("Preview is limited to 32 MB")) else if (error) RetryPanel { retry++ } else CircularProgressIndicator()
        Preview.Unsupported -> Text(phoneText("Use Open with to choose a compatible viewer."))
        is Preview.TextFile -> {
            var query by remember { mutableStateOf("") }
            var cannot by remember { mutableStateOf(false) }
            if (canSave) TextButton({ cannot = read?.let { !sessions.beginEdit(id, path, it) } ?: true }, Modifier.testTag("edit-file")) { Text(phoneText("Edit")) }
            if (cannot) CodeNote(phoneText("This file is too large to edit here."))
            CodeField(phoneText("Find in file"), query, "content-search") { query = it }
            val lines = remember(preview, query) { preview.lines.withIndex().filter { query.isEmpty() || it.value.contains(query, true) } }
            val state = androidx.compose.foundation.lazy.rememberLazyListState()
            LaunchedEffect(query, preview) {
                val at = if (query.isEmpty()) preview.selected ?: 0 else 0
                if (at in lines.indices) state.scrollToItem(at)
            }
            if (line != null && preview.selected == null) CodeNote(phoneText("The matching line is no longer in this file."))
            SelectionContainer {
                LazyColumn(state = state) {
                    if (lines.isEmpty()) item { Text(if (query.isBlank()) phoneText("Empty file") else phoneText("No matches")) }
                    items(lines) { chunk ->
                        val target = chunk.index == preview.selected
                        Text((if (target) "$line  " else "") + chunk.value, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace),
                            modifier = Modifier.fillMaxWidth().background(if (target) MossTheme.colors.softButton else Color.Transparent))
                    }
                }
            }
        }
        is Preview.Picture -> Column {
            Image(preview.bitmap.asImageBitmap(), path, modifier = Modifier.fillMaxWidth().weight(1f))
            if (preview.pages > 1) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                TextButton(enabled = page > 0, onClick = { page-- }) { Text(phoneText("Previous")) }
                Text("${page + 1} / ${preview.pages}")
                TextButton(enabled = page + 1 < preview.pages, onClick = { page++ }) { Text(phoneText("Next")) }
            }
        }
    }
}
