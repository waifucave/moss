package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.PhoneRoutine
import kotlinx.coroutines.CancellationException
import java.text.DateFormat
import java.util.Date

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotRoutines(bot: Bot, client: EngineClient, openPanel: () -> Unit) {
    var rows by remember(bot.id) { mutableStateOf<List<PhoneRoutine>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    val c = MossTheme.colors
    LaunchedEffect(bot.id, revision) {
        failed = false
        try { rows = client.routines(bot.id).filter { it.bot == bot.id } }
        catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
    }
    Scaffold(containerColor = c.grouped, topBar = {
        TopAppBar(title = { NameText("Routines", MossType.title, c.text) },
            navigationIcon = { PanelButton(openPanel) },
            actions = { IconButton(onClick = { revision++ }) { Icon(Icons.Filled.Refresh, "Refresh") } })
    }) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize(), contentPadding = PaddingValues(start = 20.dp, top = 20.dp, end = 20.dp, bottom = 20.dp + LocalTabSpace.current),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            item { NameText(bot.name, MossType.title, c.text) }
            when {
                failed -> item { TextButton(onClick = { revision++ }) { Text("Couldn’t load routines. Try again") } }
                rows == null -> item { Loading { revision++ } }
                rows.isNullOrEmpty() -> item { Text("No routines", color = c.secondary) }
                else -> {
                    items(rows.orEmpty(), key = { it.id }) { routine ->
                        Column(Modifier.fillMaxWidth().cardSurface(c).padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            FadingText(routine.name, MossType.name, c.text, maxLines = 2)
                            Text(when (routine.state) {
                                "waiting-for-ok" -> "Waiting for approval"
                                "bot-removed" -> "Bot removed"
                                else -> routine.state.replaceFirstChar { it.uppercase() }
                            }, color = c.secondary)
                            routine.schedules.forEach { Text(it, color = c.text) }
                            routine.lastRunAt?.let {
                                Text("Last run " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(it)),
                                    color = c.secondary, style = MossType.footnote)
                            }
                            if (routine.state == "active") routine.nextRunAt?.let {
                                Text("Next run " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(it)),
                                    color = c.secondary, style = MossType.footnote)
                            }
                            routine.pausedWhy?.let { Text(it, color = c.secondary) }
                        }
                    }
                    item { Text("Run, pause, resume or edit routines on your environment.", color = c.secondary, style = MossType.footnote) }
                }
            }
        }
    }
}
