package com.waifucave.moss.phone.ui

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.model.LibraryItem
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.vm.KeptFiles
import com.waifucave.moss.phone.vm.LibraryModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A file that is on its way goes on coming when its screen is left. */
private val fetches = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

/** Where this phone keeps files, and what the way there costs. */
@SuppressLint("MissingPermission") // The engine's part asks for it.
internal fun KeptFiles.onThisPhone(context: Context) {
    val app = context.applicationContext
    fetched = FetchedFiles(java.io.File(app.cacheDir, "reply-files/kept"))
    scope = fetches
    metered = { runCatching { app.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered }.getOrDefault(false) }
}

/** Every file of the person's: what the bots and agents made and what was sent, wherever it lies. A press gets one and opens it; one the library keeps can be deleted. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LibraryScreen(client: EngineClient, onBack: () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val model = remember(client) { LibraryModel(client).also { it.kept.onThisPhone(context) } }
    BackHandler(onBack = onBack)
    if (inFront()) LaunchedEffect(model, model.query) {
        if (model.loaded) delay(250)
        model.follow()
    }
    Scaffold(containerColor = c.background, topBar = {
        TopAppBar(title = { NameText(phoneText("All files"), MossType.title, c.text) }, navigationIcon = { RoundButton(MossIcon.ArrowLeft.vector, phoneText("Back"), onClick = onBack) })
    }, bottomBar = { Box(Modifier.navigationBarsPadding().imePadding()) { BottomSearch(model.query, phoneText("Search files")) { model.query = it } } }) { pad ->
        LazyColumn(Modifier.fillMaxSize().padding(pad).testTag("library"), contentPadding = PaddingValues(vertical = 8.dp)) {
            model.error?.let { item { Text(it, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), color = c.destructive, style = MossType.footnote) } }
            if (!model.loaded) item { LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) }
            else if (model.items.isEmpty()) item {
                Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (model.failed) { Text(phoneText("The library can't be read now"), color = c.secondary); TextButton(onClick = { scope.launch { model.load() } }) { Text(phoneText("Try again")) } }
                    else Text(if (model.query.isNotBlank()) phoneText("No file by that name") else phoneText("What your bots and agents make shows here"), color = c.secondary)
                }
            }
            items(model.items, key = { it.id }) { item ->
                LaunchedEffect(item.id, model.items.size) { model.more(item) }
                LibraryRow(model, item) { scope.launch { model.open(item)?.let { view(context, it, item.kind == "picture") } } }
            }
            if (model.items.isNotEmpty()) model.foot?.let { item { Text(it, Modifier.padding(horizontal = 20.dp, vertical = 12.dp), color = c.secondary, style = MossType.footnote) } }
        }
    }
    AsksBeforeLarge(model.kept)
    model.deleting?.let { item ->
        AlertDialog(onDismissRequest = { model.deleting = null }, containerColor = c.card, title = { Text(phoneText("Delete {0}?", item.name)) },
            text = { Text(phoneText("It goes from the library on {0}, for all your devices. Its messages can't open it any more.", model.space?.on ?: item.on)) },
            confirmButton = { TextButton(onClick = { model.deleting = null; scope.launch { model.delete(item) } }) { Text(phoneText("Delete"), color = c.destructive) } },
            dismissButton = { TextButton(onClick = { model.deleting = null }) { Text(phoneText("Keep it"), color = c.text) } })
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LibraryRow(model: LibraryModel, item: LibraryItem, open: () -> Unit) {
    val c = MossTheme.colors
    val coming = model.kept.coming[model.key(item)]
    val away = model.away(item)
    val line = model.line(item)
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth()
            .combinedClickable(enabled = !away || item.kept.isNotEmpty(), onLongClickLabel = if (item.kept.isEmpty()) null else phoneText("Delete"),
                onLongClick = { if (item.kept.isNotEmpty()) menu = true }) { if (coming != null) model.kept.stop(model.key(item)) else if (!away) open() }
            .semantics(mergeDescendants = true) {
                contentDescription = (if (coming == null) "" else phoneText("Stop getting ")) + "${item.name}, $line"
                if (item.kept.isNotEmpty()) customActions = listOf(CustomAccessibilityAction(phoneText("Delete")) { model.deleting = item; true })
            }
            .padding(horizontal = 20.dp, vertical = 10.dp).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(kindIcon(item.kind).vector, null, tint = c.secondary, modifier = Modifier.size(24.dp))
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                FadingText(item.name, MossType.name, c.text, maxLines = 2)
                Text(line, style = MossType.footnote, color = c.secondary)
            }
            if (coming != null) { Spacer(Modifier.width(16.dp)); FetchRing(coming) }
        }
        DropdownMenu(menu, { menu = false }) { DropdownMenuItem({ Text(phoneText("Delete"), color = c.destructive) }, { menu = false; model.deleting = item }) }
    }
}

private fun kindIcon(kind: String) = when (kind) {
    "page" -> MossIcon.Globe
    "sheet" -> MossIcon.Table
    "slides" -> MossIcon.Slides
    "picture" -> MossIcon.Image
    "video" -> MossIcon.Video
    "sound" -> MossIcon.Music
    else -> MossIcon.File
}

/** How far a file is that is on its way, with the mark that stops it. */
@Composable
internal fun FetchRing(coming: com.waifucave.moss.phone.vm.Fetches.Coming) {
    val c = MossTheme.colors
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
        val part = coming.size?.let { if (it == 0L) 1f else (coming.got.toDouble() / it).toFloat() } ?: 0f
        CircularProgressIndicator(progress = { part.coerceAtLeast(0.03f) }, Modifier.fillMaxSize(), color = c.text, strokeWidth = 2.dp, trackColor = c.text.copy(alpha = 0.15f))
        Box(Modifier.size(8.dp).background(c.text, RoundedCornerShape(1.5.dp)))
    }
}

/** Before a very large file comes over mobile data, the person is asked once. */
@Composable
internal fun AsksBeforeLarge(kept: KeptFiles) {
    val ask = kept.asks ?: return
    val c = MossTheme.colors
    AlertDialog(onDismissRequest = { kept.decide(false) }, containerColor = c.card, title = { Text(phoneText("Get it on mobile data?")) }, text = { Text(phoneText("{0} is {1}.", ask.name, byteCount(ask.size))) },
        confirmButton = { TextButton(onClick = { kept.decide(true) }) { Text(phoneText("Get it"), color = c.text) } },
        dismissButton = { TextButton(onClick = { kept.decide(false) }) { Text(phoneText("Not now"), color = c.text) } })
}
