package com.waifucave.moss.phone.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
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
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.*
import java.io.File
import java.io.RandomAccessFile

internal enum class CodeAction { Rename, Pin, Unpin, Archive, Changes, Files, Options, FinishProject, NestUnder, TopLevel }

@Composable
internal fun SessionActionPanel(row: SessionRow, sessions: SessionsListModel, action: CodeAction?, archived: () -> Unit, close: () -> Unit) {
    if (action == null) return
    if (action == CodeAction.FinishProject) {
        if (row.isProjectLead) FinishProjectDialog(row, sessions, close)
        else LaunchedEffect(row.id) { close() }
        return
    }
    var title by remember(action) { mutableStateOf(row.title.orEmpty()) }
    var edit by remember { mutableStateOf<SessionEdit?>(when (action) {
        CodeAction.Pin, CodeAction.Unpin -> SessionEdit.Pinned(action == CodeAction.Pin)
        CodeAction.Archive -> SessionEdit.Archived(true)
        CodeAction.TopLevel -> SessionEdit.Under(null)
        else -> null
    }) }
    var failed by remember { mutableStateOf(false) }
    val change = edit
    when {
        failed -> AlertDialog(onDismissRequest = close, title = { Text(phoneText("Couldn’t update the session")) },
            confirmButton = { TextButton(onClick = close) { Text("OK") } })
        change != null -> LaunchedEffect(change) {
            try {
                sessions.organize(row.id, change)
                close()
                if (action == CodeAction.Archive) archived()
            } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
        }
        action == CodeAction.Rename -> AlertDialog(onDismissRequest = close, title = { Text(phoneText("Rename session")) },
            text = { OutlinedTextField(title, { title = it }, singleLine = true, label = { Text(phoneText("Title")) }, modifier = Modifier.testTag("session-rename")) },
            dismissButton = { TextButton(onClick = close) { Text(phoneText("Cancel")) } },
            confirmButton = { TextButton(enabled = title.isNotBlank() && title.length <= 200,
                onClick = { edit = SessionEdit.Title(title.trim()) }) { Text(phoneText("Save")) } })
        action == CodeAction.NestUnder -> NestSheet(SessionNest.places(row, sessions.rows), SessionNest.upper(row, sessions.rows)?.id, close) { edit = SessionEdit.Under(it) }
        else -> ReadPanel(row.id, sessions, action, close)
    }
}

@Composable
private fun ReadPanel(id: String, sessions: SessionsListModel, action: CodeAction, close: () -> Unit) {
    var path by remember { mutableStateOf("") }
    var file by remember { mutableStateOf(false) }
    var patch by remember { mutableStateOf<FileChange?>(null) }
    var changes by remember { mutableStateOf<SessionChanges?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf(false) }
    val c = MossTheme.colors
    fun back() {
        when {
            patch != null -> patch = null
            path.isNotEmpty() -> { path = path.substringBeforeLast('/', ""); file = false }
            else -> close()
        }
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = c.background) {
        BackHandler(path.isNotEmpty() || patch != null) { back() }
        Column(Modifier.fillMaxWidth().fillMaxHeight(.9f).padding(horizontal = 16.dp).testTag("panel-" + action.name)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (path.isNotEmpty() || patch != null) IconButton(onClick = { back() }) { Icon(MossIcon.ArrowLeft.vector, phoneText("Back")) }
                NameText(patch?.path ?: path.ifEmpty { phoneText(action.name) }, MossType.title, c.text, Modifier.weight(1f))
                TextButton(onClick = close) { Text(phoneText("Done")) }
            }
            val shown = patch
            when {
                action == CodeAction.Files -> key(path, file) {
                    if (file) FilePreview(id, path, sessions)
                    else FolderBrowser(id, path, sessions) { child, isFile -> path = child; file = isFile }
                }
                action == CodeAction.Options -> OptionsPanel(id, sessions)
                shown != null -> PatchView(shown)
                else -> {
                    LaunchedEffect(id, retry) {
                        error = false
                        try { changes = sessions.changes(id) }
                        catch (e: CancellationException) { throw e } catch (_: Exception) { error = true }
                    }
                    val result = changes
                    if (error) RetryPanel { retry++ }
                    else if (result == null) CircularProgressIndicator()
                    else LazyColumn {
                        result.notice?.let { item { Text(phoneText(it), color = c.secondary) } }
                        if (result.files.isEmpty() && result.notice == null) item { Text(phoneText("No changes")) }
                        items(result.files) { change ->
                            ListItem(headlineContent = { FadingText(change.path, MossType.body, c.text, maxLines = 2) },
                                supportingContent = { Text("${change.status}   +${change.added}   −${change.removed}") },
                                modifier = Modifier.clickable { patch = change }.testTag("changed-file"))
                        }
                    }
                }
            }
        }
    }
}

/** The session's own switches. What the environment says after a press is what shows. */
@Composable
private fun OptionsPanel(id: String, sessions: SessionsListModel) {
    var options by remember { mutableStateOf<SessionOptions?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf(false) }
    var refused by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val c = MossTheme.colors
    LaunchedEffect(id, retry) {
        error = false
        try { options = sessions.options(id) }
        catch (e: CancellationException) { throw e } catch (_: Exception) { error = true }
    }
    fun set(change: SessionOption) {
        scope.launch {
            refused = false
            try { sessions.setOption(id, change) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { refused = true }
            try { options = sessions.options(id) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { }
        }
    }
    val shown = options
    if (shown == null) { if (error) RetryPanel { retry++ } else CircularProgressIndicator() }
    else LazyColumn {
        if (refused) item { Text(phoneText("Couldn’t change this."), color = c.destructive) }
        item {
            ListItem(headlineContent = { Text(phoneText("Keep awake")) },
                supportingContent = { Text(phoneText("The environment doesn’t go to sleep until you archive this session or turn this off.")) },
                trailingContent = { SettingsSwitch(shown.awake, true, Modifier.testTag("session-awake")) { set(SessionOption.Awake(it)) } })
        }
        if (shown.connectors.isNotEmpty()) item { Text(phoneText("Connectors"), style = MossType.footnote, color = c.secondary, modifier = Modifier.padding(16.dp)) }
        items(shown.connectors) { item ->
            ListItem(headlineContent = { FadingText(item.name, MossType.body, c.text) },
                trailingContent = { SettingsSwitch(item.on, true, Modifier.testTag("connector-" + item.id)) { set(SessionOption.Connector(item.id, it)) } })
        }
    }
}

@Composable
private fun PatchView(change: FileChange) {
    val c = MossTheme.colors
    LazyColumn(Modifier.fillMaxSize().testTag("file-patch")) {
        change.from?.let { item { Text(phoneText("From {0}", it), color = c.secondary) } }
        if (change.lines.isEmpty()) item {
            Text(when { change.binary -> phoneText("Binary file"); change.tooLarge -> phoneText("Too large to compare"); else -> phoneText("No line changes") })
        }
        items(change.lines) { line ->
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
    LazyColumn {
        items(entries, key = { it.name }) { entry ->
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
    class TextFile(val lines: List<String>) : Preview
    class Picture(val bitmap: Bitmap, val pages: Int = 1) : Preview
    data object Unsupported : Preview
}

// PdfRenderer needs a seekable descriptor. Unlink the private file before writing any bytes.
private fun render(bytes: ByteArray, cache: File, page: Int): Preview {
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
    return Preview.TextFile(text.chunked(8192))
}

@Composable
private fun FilePreview(id: String, path: String, sessions: SessionsListModel) {
    val cache = LocalContext.current.cacheDir
    var bytes by remember { mutableStateOf<ByteArray?>(null) }
    var page by remember { mutableIntStateOf(0) }
    var retry by remember { mutableIntStateOf(0) }
    var result by remember { mutableStateOf<Preview?>(null) }
    var error by remember { mutableStateOf(false) }
    var tooLarge by remember { mutableStateOf(false) }
    LaunchedEffect(page, retry) {
        result = null; error = false
        try {
            val data = bytes ?: withContext(Dispatchers.IO) { sessions.file(id, path) }.also { bytes = it }
            result = withContext(Dispatchers.IO) { render(data, cache, page) }
        } catch (e: CancellationException) { throw e }
        catch (_: PreviewTooLarge) { tooLarge = true }
        catch (_: Exception) { error = true }
    }
    when (val preview = result) {
        null -> if (tooLarge) Text(phoneText("Preview is limited to 32 MB")) else if (error) RetryPanel { retry++ } else CircularProgressIndicator()
        Preview.Unsupported -> Text(phoneText("Preview supports text, pictures and PDFs"))
        is Preview.TextFile -> LazyColumn {
            if (preview.lines.isEmpty()) item { Text(phoneText("Empty file")) }
            items(preview.lines) { Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace)) }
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
