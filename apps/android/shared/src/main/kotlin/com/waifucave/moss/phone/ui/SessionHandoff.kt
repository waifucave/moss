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
import androidx.compose.ui.platform.LocalContext
import com.waifucave.moss.phone.vm.*
import android.content.Intent
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Page by engine position, even across a page of tool events without a visible message. */
internal suspend fun exportConversation(client: EngineClient, id: String): ByteArray {
    val pages = ArrayDeque<String>()
    var before: Long? = null
    var low: Long? = null
    var size = 0L
    do {
        val page = client.history(id, before, 100, low, null)
        check(page.session == id)
        val text = buildString {
            page.messages.forEach { m ->
                if (!m.takenBack && m.role in listOf(MessageRole.user, MessageRole.agent) && m.text.isNotBlank()) {
                    appendLine(if (m.role == MessageRole.user) "## You" else "## Agent")
                    appendLine(); appendLine(m.text); appendLine()
                }
            }
        }
        size += text.length
        if (size > 16L * 1024 * 1024) throw PreviewTooLarge()
        pages.addFirst(text)
        if (!page.hasMore) break
        val time = page.messages.firstOrNull()?.at
        val next = page.low
        check(if (next != null) low == null || next < low else time != null && (before == null || time < before))
        low = next
        before = time ?: Long.MAX_VALUE
    } while (true)
    return pages.joinToString("").encodeToByteArray()
}

@Composable
internal fun ExportPanel(client: EngineClient, row: SessionRow) {
    var bytes by remember { mutableStateOf<ByteArray?>(null) }
    val op = rememberSheetOperation()
    CodeNote(phoneText("Save or share the messages and answers as Markdown. Files and tool steps stay in the session."))
    op.Status()
    val data = bytes
    if (data == null) {
        TextButton(enabled = !op.busy, onClick = {
            op.run(phoneText("Couldn’t read the complete session.")) {
                try { bytes = withContext(Dispatchers.IO) { exportConversation(client, row.id) } }
                catch (_: PreviewTooLarge) { op.notice = phoneText("This session is too large to export on the phone.") }
            }
        }) { Text(phoneText("Prepare export")) }
    } else HandoffActions((row.title ?: "Conversation") + ".md", data)
}

internal fun shareFile(context: Context, file: File) {
    val view = replyViewer(context, file, false)
    val send = Intent(Intent.ACTION_SEND).setType(view.type)
        .putExtra(Intent.EXTRA_STREAM, view.data).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(send, phoneText("Share file")))
}

/** Share the 16 dp text column of the heading and file name. At large type each action gets its own line. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FileActions(inTextColumn: Boolean, content: @Composable (PaddingValues) -> Unit) {
    if (inTextColumn) {
        FlowRow(Modifier.fillMaxWidth(), maxItemsInEachRow = if (largeText()) 1 else 3) {
            content(PaddingValues(horizontal = 16.dp, vertical = 8.dp))
        }
    } else {
        Row(Modifier.horizontalScroll(rememberScrollState())) { content(ButtonDefaults.TextButtonContentPadding) }
    }
}

@Composable
internal fun HandoffActions(name: String, data: ByteArray, inTextColumn: Boolean = false) {
    val context = LocalContext.current
    val op = rememberSheetOperation()
    val safe = FetchedFiles.safe(name)
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        if (uri != null) op.run(phoneText("Couldn’t save the file.")) {
            withContext(Dispatchers.IO) { requireNotNull(context.contentResolver.openOutputStream(uri)).use { it.write(data) } }
            op.notice = phoneText("Saved.")
        }
    }
    fun handoff(share: Boolean) = op.run(if (share) phoneText("Couldn’t share the file.") else phoneText("Couldn’t open the file.")) {
        val file = withContext(Dispatchers.IO) {
            val store = FetchedFiles(File(context.cacheDir, "reply-files/session"))
            val id = UUID.randomUUID().toString()
            check(store.fits(data.size.toLong()))
            try { store.add(data, id, 0); store.whole(id, safe, data.size.toLong()) }
            catch (e: Exception) { store.drop(id); throw e }
        }
        if (share) shareFile(context, file) else view(context, file, false)
    }
    FileActions(inTextColumn) { padding ->
        TextButton({ handoff(false) }, enabled = !op.busy, contentPadding = padding) { Text(phoneText("Open with")) }
        TextButton({ handoff(true) }, enabled = !op.busy, contentPadding = padding) { Text(phoneText("Share")) }
        TextButton({ if (runCatching { save.launch(safe) }.isFailure) op.notice = phoneText("No file picker is available.") }, enabled = !op.busy, contentPadding = padding) { Text(phoneText("Save a copy")) }
    }
    op.Status()
}

/** Fetch the whole output before offering the system document picker. A cancelled download creates no document. */
@Composable
internal fun rememberSaveCopy(id: String, name: String, op: SheetOperation, fetch: suspend () -> File?): () -> Unit {
    val context = LocalContext.current
    var pending by remember(id) { mutableStateOf<File?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val file = pending
        pending = null
        if (uri != null && file != null) op.run(phoneText("Couldn’t save the file.")) {
            withContext(Dispatchers.IO) {
                file.inputStream().use { source ->
                    requireNotNull(context.contentResolver.openOutputStream(uri)).use { target -> source.copyTo(target) }
                }
            }
            op.notice = phoneText("Saved.")
        }
    }
    return {
        op.run(phoneText("Couldn’t save the file.")) {
            pending = fetch()
            if (pending == null) op.notice = phoneText("The file didn’t download.")
            else if (runCatching { picker.launch(FetchedFiles.safe(name)) }.isFailure) {
                pending = null
                op.notice = phoneText("No file picker is available.")
            }
        }
    }
}

@Composable
internal fun OutputRow(client: EngineClient, session: String, item: SessionOutputs.Item, libraryId: String? = null) {
    val context = LocalContext.current
    val kept = remember(client) { KeptFiles(client).also { it.onThisPhone(context) } }
    val op = rememberSheetOperation()
    val key = libraryId ?: "o.$session.${item.id}"
    var file by remember(key) { mutableStateOf<File?>(null) }
    var showing by remember(key) { mutableStateOf(false) }
    val save = rememberSaveCopy(key, item.name, op) {
        file?.takeIf { it.isFile } ?: kept.fetch(key, false, item.name, FileAt.Library(key))?.also { file = it }
    }
    if (showing) file?.let { MadePage(it) { showing = false } }
    val coming = kept.coming[key]
    Column {
        SheetRow(item.name, if (coming == null) null else phoneText("Stop download"), false, "open-output") {
            if (coming != null) kept.stop(key) else op.run(phoneText("Couldn’t open this output.")) {
                val got = kept.fetch(key, false, item.name, FileAt.Library(key))
                if (got != null) {
                    file = got
                    if (item.kind == "page" && renderablePage(item.name)) showing = true
                    else view(context, got, item.kind == "image")
                }
                else op.notice = kept.refused[key] ?: phoneText("The file didn’t download.")
            }
        }
        op.Status()
        FileActions(inTextColumn = true) { padding ->
            TextButton(save, enabled = !op.busy && coming == null, modifier = Modifier.testTag("save-output"), contentPadding = padding) { Text(phoneText("Save a copy")) }
            file?.let { got -> TextButton({ op.run { shareFile(context, got) } }, contentPadding = padding) { Text(phoneText("Share")) } }
        }
    }
    AsksBeforeLarge(kept)
}

@Composable
internal fun OutputPages(client: EngineClient, session: String, first: SessionOutputs) {
    var cursor by remember { mutableStateOf<String?>(null) }
    var more by remember { mutableStateOf(true) }
    var rows by remember { mutableStateOf(emptyList<LibraryItem>()) }
    val op = rememberSheetOperation()
    rows.forEach { item -> OutputRow(client, session, SessionOutputs.Item(item.id, item.name, item.kind), item.id) }
    op.Status()
    if (more) TextButton(enabled = !op.busy, onClick = { op.run(phoneText("Couldn’t read more outputs.")) {
        val page = client.library(LibraryAsk(session = session), cursor)
        val seen = first.items.mapTo(hashSetOf()) { "o.$session.${it.id}" }
        rows = (rows + page.items.filter { it.id.startsWith("o.$session.") && it.id !in seen }).distinctBy { it.id }
        more = page.next != null && page.next != cursor
        cursor = page.next
    } }) { Text(phoneText("More outputs")) }
}
