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
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Only a closed, single-line shell fence. The environment compares the original reply and offset again. */
internal fun runnableLines(message: ChatMessage): List<TerminalLine> {
    val seq = EarlierShown.seqOfMessage(message.id) ?: return emptyList()
    if (EarlierShown.isShown(seq) || message.role != MessageRole.agent) return emptyList()
    val fence = Regex("(?im)^(\u0060{3,}|~{3,})[ \\t]*(?:bash|sh|shell|zsh|powershell|pwsh|ps1|cmd|bat)[ \\t]*\\r?\\n([^\\r\\n]{1,4000})\\r?\\n\\1[ \\t]*\\r?$")
    return fence.findAll(message.text).mapNotNull { m ->
        val text = m.groupValues[2]
        if (text.isBlank() || text.any { it.isISOControl() || Character.isIdentifierIgnorable(it) || (it != ' ' && it.isWhitespace()) }) null
        else TerminalLine(seq, m.range.first, text)
    }.toList()
}

@Composable
internal fun RunLines(model: ConversationModel, message: ChatMessage) {
    val id = model.currentSession?.id ?: return
    val lines = remember(message.id, message.text) { runnableLines(message) }
    if (lines.isEmpty()) return
    val op = rememberSheetOperation()
    op.Status()
    lines.forEach { line ->
        TextButton(enabled = !op.busy && !model.reconnecting, onClick = {
            op.run(phoneText("Couldn’t run this line in the session.")) {
                val tab = model.engine.code.runLine(id, line)
                model.terminal = tab
                model.page = CodePage.Terminal
            }
        }) { Text(phoneText("Run  {0}", line.text), fontFamily = FontFamily.Monospace) }
    }
}

@Composable
internal fun SessionTerminal(model: ConversationModel, row: SessionRow, op: SheetOperation) {
    val code = model.engine.code
    val id = row.id
    val all by code.terminalText.collectAsState()
    val active = model.terminal
    val scroll = rememberScrollState()
    val density = LocalDensity.current
    val configuration = androidx.compose.ui.platform.LocalConfiguration.current
    val cols = (minOf(580, configuration.screenWidthDp - 48) / (8.5f * density.fontScale)).toInt().coerceIn(2, 1000)
    val rows = (300 / (19f * density.fontScale)).toInt().coerceAtLeast(1)
    if (active == null) {
        TextButton(enabled = !op.busy, onClick = {
            op.run(phoneText("Couldn’t open a terminal on {0}.", row.computer)) {
                val tab = code.openTerminal(id, row.computer, cols, rows)
                model.shells = model.shells + tab
                model.terminal = tab
            }
        }) { Text(phoneText("New terminal on {0}", row.computer)) }
        model.shells.forEachIndexed { n, tab ->
            SheetRow(phoneText("Terminal {0}", n + 1), if (all[tab]?.ended == true) phoneText("Ended") else row.computer, false, "own-terminal") { model.terminal = tab }
        }
        CodeRead(id, { code.turnInfo(id) }) { details ->
            val highlighted = model.requestedPanel?.takeIf { it.what == "terminal" }?.tab
            details.tabs.sortedByDescending { it.id == highlighted }.forEach { tab ->
                SheetRow(if (tab.id == highlighted) phoneText("For review · ") + tab.title else tab.title, if (tab.away) phoneText("Offline") else if (tab.running) phoneText("Running") else phoneText("Ended"), false,
                    "join-terminal", enabled = !op.busy && !tab.away) {
                    model.terminal = tab.id
                }
            }
        }
        return
    }
    val front = inFront() && !model.reconnecting
    var ready by remember(active, front) { mutableStateOf(false) }
    var failed by remember(active, front) { mutableStateOf(false) }
    LaunchedEffect(model, active, front) {
        if (front) try { model.watchTerminal(active) { ready = true } }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { failed = true }
    }
    val output = all[active] ?: TerminalText()
    var line by remember(active) { mutableStateOf("") }
    TextButton({ model.terminal = null }) { Text(phoneText("All terminals")) }
    if (!ready) {
        if (failed) CodeNote(phoneText("Couldn’t join this terminal. Choose another tab or check the environment."))
        else LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    if (output.pipes) CodeNote(phoneText("This program uses plain text input and output."))
    SelectionContainer {
        Text(output.data, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace), softWrap = false,
            modifier = Modifier.fillMaxWidth().height(300.dp).verticalScroll(scroll).horizontalScroll(rememberScrollState()).testTag("terminal-output"))
    }
    LaunchedEffect(output.data) { scroll.scrollTo(scroll.maxValue) }
    if (!output.ended) {
        LaunchedEffect(active, cols, rows) {
            if (workReply { code.resizeTerminal(id, active, cols, rows) } == null) op.notice = phoneText("Couldn’t resize the terminal.")
        }
        CodeField(phoneText("Terminal input"), line, "terminal-input", false) { line = it }
        fun write(text: String, paste: Boolean, enter: Boolean = false) {
            op.run(phoneText("Input wasn’t confirmed. Check the terminal before sending again.")) {
                if (text.isNotEmpty()) code.writeTerminal(id, active, text, paste)
                if (enter) code.writeTerminal(id, active, "\r", false)
                if (paste && line == text) line = ""
            }
        }
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            TextButton({ write(line, true, true) }, enabled = !op.busy && line.length <= 65536) { Text(phoneText("Enter")) }
            TextButton({ write(line, true) }, enabled = !op.busy && line.length in 1..65536) { Text(phoneText("Paste")) }
            listOf("Ctrl+C" to "\u0003", "Tab" to "\t", "Esc" to "\u001b", "Up" to "\u001b[A", "Down" to "\u001b[B").forEach { (title, key) ->
                TextButton({ write(key, false) }, enabled = !op.busy) { Text(title) }
            }
        }
    } else CodeNote(output.exitCode?.let { phoneText("Exit code {0}", it) } ?: phoneText("Ended"))
    TextButton(enabled = !op.busy, onClick = {
        op.run {
            code.closeTerminal(id, active)
            model.shells = model.shells - active
            model.terminal = null
        }
    }) { Text(phoneText("Close terminal")) }
}

@Composable
internal fun ToolPictures(work: WorkBoard, message: ChatMessage, action: ToolAction) {
    val seq = EarlierShown.seqOfMessage(message.id) ?: return
    if (EarlierShown.isShown(seq)) return
    var show by remember(message.id) { mutableStateOf(false) }
    if (!show) TextButton({ show = true }) { Text(phoneText("Check for pictures")) }
    else CodeRead(message.id, { work.client.code.previews(work.id, action.callId, seq) }) { images ->
        if (images.isEmpty()) CodeNote(phoneText("No picture previews."))
        images.forEach { image ->
            val bitmap by produceState<android.graphics.Bitmap?>(null, image) {
                value = withContext(Dispatchers.Default) { android.graphics.BitmapFactory.decodeByteArray(image.bytes, 0, image.bytes.size) }
            }
            bitmap?.let { Image(it.asImageBitmap(), image.name, modifier = Modifier.fillMaxWidth().heightIn(max = 240.dp)) }
        }
    }
}
