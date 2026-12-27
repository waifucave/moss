package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.BotMemoryFile
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** What a bot remembers, in its settings: its files as rows of a card, each opening to its text in place. Read only. */
@Composable
internal fun BotMemory(bot: String, name: String, client: EngineClient) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    var files by remember(bot) { mutableStateOf<List<BotMemoryFile>?>(null) }
    var failed by remember(bot) { mutableStateOf(false) }
    var texts by remember(bot) { mutableStateOf(emptyMap<String, String>()) }
    var open by remember(bot) { mutableStateOf(emptySet<String>()) }
    suspend fun load() {
        try { files = client.memory(bot); failed = false } catch (e: CancellationException) { throw e } catch (_: Exception) { files = emptyList(); failed = true }
    }
    LaunchedEffect(bot, client) { load() }
    /** Opened, its words are read; it opens once they are there. */
    fun press(file: BotMemoryFile) {
        if (file.path in open) { open = open - file.path; return }
        scope.launch {
            val words = try { client.memoryText(bot, file.path) } catch (e: CancellationException) { throw e } catch (_: Exception) { phoneText("It can’t be read right now.") }
            texts = texts + (file.path to words); open = open + file.path
        }
    }
    val all = files
    when {
        all == null -> Loading { load() }
        all.isEmpty() -> EmptyLine(if (failed) phoneText("Your environment can’t be reached right now.") else phoneText("What {0} remembers about you and your work shows up here.", name), Modifier.padding(top = 80.dp))
        else -> Column(Modifier.padding(horizontal = 19.dp).padding(top = 16.dp).testTag("bot-memory")) {
            RowsCard {
                all.forEachIndexed { i, file ->
                    if (i > 0) RowLine(18.dp)
                    val on = file.path in open
                    Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { press(file) }.semantics(mergeDescendants = true) { stateDescription = if (on) phoneText("Open") else phoneText("Closed") }
                        .heightIn(min = 54.dp).padding(horizontal = 18.dp, vertical = 15.dp).testTag("memory-file")) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            FadingText(file.name, MossType.chat, c.text, Modifier.weight(1f))
                            Text(SimpleDateFormat("d MMM", Locale.getDefault()).format(Date(file.at)), style = MossType.line, color = c.quiet)
                            Spacer(Modifier.width(8.dp))
                            Icon(MossIcon.ChevronDown.vector, null, Modifier.size(16.dp).rotate(if (on) 180f else 0f), tint = c.quiet)
                        }
                        if (on) Text(texts[file.path].orEmpty(), style = MossType.line, color = c.quiet, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
            Text(phoneText("{0} keeps this itself. Tell it in the chat what to forget or change.", name), style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
        }
    }
}
