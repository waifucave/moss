package com.waifucave.moss.phone.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.LocalKeptFiles
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotFiles(model: ConversationModel, client: com.waifucave.moss.phone.client.EngineClient, open: () -> Unit) {
    var all by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    if (all) { Box(Modifier.padding(bottom = LocalTabSpace.current)) { LibraryScreen(client) { all = false } }; return }
    AsksBeforeLarge(model.keptFiles)
    val c = MossTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var revision by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(model, revision) {
        loading = true
        failed = false
        try { model.loadFiles() } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
        loading = false
    }
    val rows = model.fileMessages
    Scaffold(containerColor = c.background, topBar = {
        TopAppBar(title = { NameText("Files", MossType.title, c.text) }, navigationIcon = { PanelButton(open, rail = true) },
            actions = { IconButton(onClick = { revision++ }) { Icon(MossIcon.Refresh.vector, "Refresh") } })
    }) { pad ->
        LazyColumn(Modifier.fillMaxSize().padding(pad), contentPadding = PaddingValues(start = 20.dp, top = 20.dp, end = 20.dp, bottom = 20.dp + LocalTabSpace.current),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            item { EnvironmentScreenRow() }
            item {
                Row(Modifier.fillMaxWidth().clickable { all = true }.heightIn(min = 48.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    Icon(MossIcon.Library.vector, null)
                    Spacer(Modifier.width(12.dp))
                    NameText("All files", MossType.name, c.text)
                }
            }
            item { NameText(model.title, MossType.title, c.text) }
            if (loading) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            if (failed) item { TextButton(onClick = { revision++ }) { Text("Couldn’t load files. Try again") } }
            if (!loading && !failed && rows.isEmpty()) item { Text("No files in this conversation yet.", color = c.secondary) }
            items(rows, key = { it.id }) { message ->
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(TimeText.divider(message.at, nowMs()), style = MossType.footnote, color = c.secondary)
                    CompositionLocalProvider(LocalKeptFiles provides model.keptFiles) {
                        ReplyFilesRow(message) { file -> scope.launch { openAttachment(context, model, message, file) } }
                    }
                }
            }
        }
    }
}
