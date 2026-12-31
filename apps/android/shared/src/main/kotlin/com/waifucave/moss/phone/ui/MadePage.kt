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
import android.util.Base64
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.client.EngineClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

internal fun renderablePage(name: String) = name.substringAfterLast('.', "").lowercase() in setOf("html", "htm", "md", "markdown")

/** The picture and source always come from the same retrieved bytes. The preview has no host or network bridge. */
@Composable
internal fun MadePage(file: File, close: () -> Unit) {
    val c = MossTheme.colors
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(color = c.background, modifier = Modifier.fillMaxSize().coversFaces()) {
            Column(Modifier.systemBarsPadding().padding(horizontal = 16.dp)) {
                var source by remember(file) { mutableStateOf(false) }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    NameText(file.name, MossType.title, c.text, Modifier.weight(1f))
                    TextButton(close) { Text(phoneText("Done")) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(!source, { source = false }, label = { Text(phoneText("Preview")) })
                    FilterChip(source, { source = true }, label = { Text(phoneText("Source")) })
                }
                if (file.length() > 32L * 1024 * 1024) {
                    CodeNote(phoneText("Preview is limited to 32 MB."))
                    val context = LocalContext.current
                    TextButton({ view(context, file, false) }) { Text(phoneText("Open with")) }
                    return@Column
                }
                CodeRead(file, { withContext(Dispatchers.IO) {
                    val bytes = file.readBytes()
                    bytes to bytes.decodeToString(throwOnInvalidSequence = true)
                } }) { (bytes, text) ->
                    HandoffActions(file.name, bytes)
                    if (source) {
                        val chunks = remember(text) { text.chunked(8192) }
                        SelectionContainer {
                            LazyColumn(Modifier.fillMaxSize().testTag("page-source")) {
                                items(chunks) { Text(it, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace)) }
                            }
                        }
                    } else if (file.extension.lowercase() in setOf("md", "markdown")) {
                        val blocks = remember(text) { MarkdownParser.parse(text, tables = true) }
                        LazyColumn(Modifier.fillMaxSize().testTag("page-preview"), verticalArrangement = Arrangement.spacedBy(10.dp),
                            contentPadding = PaddingValues(vertical = 10.dp)) {
                            items(blocks) { MarkdownBlockView(it, across = true) }
                        }
                    } else {
                        val data by produceState<String?>(null, bytes) {
                            value = withContext(Dispatchers.Default) { Base64.encodeToString(bytes, Base64.NO_WRAP) }
                        }
                        data?.let { encoded ->
                            AndroidView(factory = { context ->
                                WebView(context).apply {
                                    settings.allowFileAccess = false
                                    settings.allowContentAccess = false
                                    settings.blockNetworkLoads = true
                                    settings.javaScriptEnabled = false
                                    webViewClient = object : WebViewClient() {
                                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                                    }
                                    loadData(encoded, "text/html; charset=utf-8", "base64")
                                }
                            }, modifier = Modifier.fillMaxSize().testTag("page-preview"), onReset = null, onRelease = { it.stopLoading(); it.destroy() })
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun NewLibraryItem(client: EngineClient, model: LibraryModel, close: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var kind by remember { mutableStateOf(NewLibraryFile.Document) }
    var made by remember { mutableStateOf<CreatedFile?>(null) }
    val op = rememberSheetOperation()
    val context = LocalContext.current
    BottomSheet(phoneText("New file"), "library-create", close) {
        op.Status()
        val file = made
        if (file == null) {
            CodeField(phoneText("Name"), name, "new-file-name") { name = it.take(255) }
            NewLibraryFile.entries.forEach { option ->
                SheetRow(phoneText(option.title), null, kind == option, "new-" + option.extension, enabled = !op.busy) { kind = option }
            }
            Button(enabled = name.isNotBlank() && !op.busy, onClick = {
                val title = name.trim()
                op.run(phoneText("Creation wasn’t confirmed. Check the Library before trying again.")) {
                    made = client.code.createFile(title, kind)
                    model.ask = com.waifucave.moss.phone.model.LibraryAsk()
                    model.load()
                }
            }) { Text(phoneText("Create")) }
        } else {
            CodeNote(phoneText("Created {0}", file.name))
            TextButton(enabled = !op.busy, onClick = {
                op.run(phoneText("Couldn’t open the new file.")) {
                    val copy = model.kept.fetch(file.id, false, file.name, FileAt.Library(file.id))
                    view(context, requireNotNull(copy), false)
                }
            }) { Text(phoneText("Open with")) }
        }
    }
}
