package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.model.LibraryItem
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.vm.LibraryModel
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What kind of file it is, as the filter has them. */
internal enum class LibraryKind(val title: String) { Pictures("Pictures"), Documents("Documents"), Tables("Tables"), Other("Other");
    companion object { fun of(item: LibraryItem) = when (item.kind) { "picture" -> Pictures; "document", "page", "slides" -> Documents; "sheet" -> Tables; else -> Other } }
}
/** Two rows of a phone's page stand in the grid. */
internal const val LIBRARY_LATEST = 6
/** How the files stand: the latest as squares, the others as rows; narrowed all as rows, so that names can be read, and pictures alone all as squares. */
internal fun libraryParts(items: List<LibraryItem>, kind: LibraryKind?, of: String?, searched: Boolean): Pair<List<LibraryItem>, List<LibraryItem>> {
    val found = items.filter { (kind == null || LibraryKind.of(it) == kind) && (of == null || it.of == of) }
    val tiles = if (kind == LibraryKind.Pictures) found else if (kind != null || of != null || searched) emptyList() else found.take(LIBRARY_LATEST)
    return tiles to found.drop(tiles.size)
}
private fun LibraryItem.whose() = if (attached) "You" else if (own) "Yours" else of

/**
 * The Library: every file that was sent, by any bot or the person, the newest first. The latest stand in a grid at the top, the older ones as
 * rows of a card under it; at the foot the search and, beside it, what to show (a kind of file, one bot's).
 */
@Composable
internal fun LibraryPage(client: EngineClient, nav: @Composable () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val model = remember(client) { LibraryModel(client).also { it.kept.onThisPhone(context) } }
    var kind by remember { mutableStateOf<LibraryKind?>(null) }
    var from by remember { mutableStateOf<String?>(null) }
    val searched = model.query.isNotBlank()
    if (inFront()) LaunchedEffect(model, model.query) { if (model.loaded) delay(250); model.follow() }
    val (tiles, rows) = remember(model.items, kind, from, searched) { libraryParts(model.items, kind, from, searched) }
    // What is narrowed to may stand further down than what was read.
    LaunchedEffect(kind, from, model.items.size) { if (kind != null || from != null) model.items.lastOrNull()?.let { model.more(it) } }
    fun press(item: LibraryItem) { if (model.kept.coming[model.key(item)] != null) model.kept.stop(model.key(item)) else if (!model.away(item)) scope.launch { model.open(item)?.let { view(context, it, item.kind == "picture") } } }
    PlacePage("Library", nav, foot = {
        Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FootSearch(model.query, "Search files", Modifier.weight(1f)) { model.query = it }
            LibraryFilter(model.items, kind, from, { kind = it }, { from = it })
        }
    }) { pad ->
        if (!model.loaded) { Loading { model.load() }; return@PlacePage }
        LazyColumn(Modifier.fillMaxSize().testTag("library"), contentPadding = PaddingValues(start = 19.dp, end = 19.dp, top = pad.calculateTopPadding() + 10.dp, bottom = pad.calculateBottomPadding() + 20.dp)) {
            model.error?.let { item { Text(it, Modifier.padding(bottom = 10.dp), color = c.destructive, style = MossType.footnote) } }
            if (kind != null || from != null) item("chips") {
                Row(Modifier.padding(bottom = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    kind?.let { Chip(it.title) { kind = null } }
                    from?.let { Chip(it) { from = null } }
                }
            }
            if (model.items.isEmpty() || tiles.isEmpty() && rows.isEmpty()) item("none") {
                EmptyLine(if (model.failed) "Your environment can\u2019t be reached right now." else if (searched || kind != null || from != null) "Nothing found." else "What your bots send you shows up here.", Modifier.padding(top = 40.dp))
            }
            items(tiles.chunked(3), key = { it.first().id }) { line ->
                Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    line.forEach { item -> LibraryTile(model, item, Modifier.weight(1f)) { press(item) } }
                    repeat(3 - line.size) { Spacer(Modifier.weight(1f)) }
                }
            }
            if (rows.isNotEmpty() && tiles.isNotEmpty()) item("earlier") { Text("Earlier", style = MossType.line, color = c.quiet, modifier = Modifier.padding(start = 18.dp, top = 8.dp, bottom = 8.dp)) }
            itemsIndexed(rows, key = { _, it -> it.id }) { i, item ->
                LaunchedEffect(item.id, model.items.size) { model.more(item) }
                // One card, cut at its rows.
                val top = if (i == 0) BUBBLE_RADIUS else 0.dp; val foot = if (i == rows.lastIndex) BUBBLE_RADIUS else 0.dp
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(top, top, foot, foot)).background(c.botBubble)) {
                    if (i > 0) RowLine(70.dp)
                    LibraryLine(model, item) { press(item) }
                }
            }
            if (model.items.isNotEmpty()) model.foot?.let { item { Text(it, Modifier.padding(horizontal = 18.dp, vertical = 12.dp), color = c.quiet, style = MossType.footnote) } }
        }
    }
    AsksBeforeLarge(model.kept)
    model.deleting?.let { item ->
        AlertDialog(onDismissRequest = { model.deleting = null }, containerColor = c.card, title = { Text("Delete ${item.name}?") },
            text = { Text("It goes from the library on ${model.space?.on ?: item.on}, for all your devices. Its messages can't open it any more.") },
            confirmButton = { TextButton(onClick = { model.deleting = null; scope.launch { model.delete(item) } }) { Text("Delete", color = c.destructive) } },
            dismissButton = { TextButton(onClick = { model.deleting = null }) { Text("Keep it", color = c.text) } })
    }
}

/** What it is narrowed to, taken off by a press. */
@Composable
private fun Chip(name: String, off: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.clip(CircleShape).background(c.softButton).clickable(role = Role.Button, onClick = off).semantics(mergeDescendants = true) { contentDescription = "$name, remove" }.heightIn(min = 34.dp).padding(start = 14.dp, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = MossType.line, color = c.text); Spacer(Modifier.width(6.dp))
        Icon(MossIcon.Close.vector, null, Modifier.size(14.dp), tint = c.quiet)
    }
}

/** The search where the message box stands in a chat. */
@Composable
internal fun FootSearch(query: String, prompt: String, modifier: Modifier = Modifier, focus: androidx.compose.ui.focus.FocusRequester? = null, tag: String = "panel-search", change: (String) -> Unit) {
    val c = MossTheme.colors
    Row(modifier.heightIn(min = 48.dp).shadowed().clip(CircleShape).background(c.messageBox).padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(MossIcon.Search.vector, null, Modifier.size(22.dp), tint = c.text)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (query.isEmpty()) FadingText(prompt, MossType.chat, c.quiet)
            BasicTextField(query, change, Modifier.fillMaxWidth().then(if (focus != null) Modifier.focusRequester(focus) else Modifier).testTag(tag).semantics { contentDescription = prompt }, singleLine = true, textStyle = MossType.chat.copy(color = c.text), cursorBrush = SolidColor(c.text))
        }
        if (query.isNotEmpty()) IconButton({ change("") }) { Icon(MossIcon.Close.vector, "Clear search", Modifier.size(18.dp), tint = c.quiet) } else Spacer(Modifier.width(10.dp))
    }
}

@Composable
private fun LibraryFilter(items: List<LibraryItem>, kind: LibraryKind?, from: String?, pick: (LibraryKind?) -> Unit, pickOf: (String?) -> Unit) {
    val c = MossTheme.colors
    var open by remember { mutableStateOf(false) }
    val on = kind != null || from != null
    Box {
        Box(Modifier.size(48.dp).shadowed().clip(CircleShape).background(if (on) c.inverse else c.messageBox).clickable(role = Role.Button) { open = true }.semantics { contentDescription = "Filter" }.testTag("library-filter"), contentAlignment = Alignment.Center) {
            Icon(MossIcon.FilterLines.vector, null, Modifier.size(22.dp), tint = if (on) c.onInverse else c.text)
        }
        DropdownMenu(open, { open = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card, modifier = Modifier.testTag("library-choices")) {
            @Composable fun choice(words: String, chosen: Boolean, act: () -> Unit) = DropdownMenuItem({ Text(words) }, { open = false; act() }, trailingIcon = if (chosen) ({ Icon(MossIcon.Check.vector, "Chosen", Modifier.size(18.dp)) }) else null)
            choice("All kinds", kind == null) { pick(null) }
            for (k in LibraryKind.entries.filter { k -> items.any { LibraryKind.of(it) == k } }) choice(k.title, kind == k) { pick(k) }
            HorizontalDivider(color = c.stroke)
            choice("Everyone's", from == null) { pickOf(null) }
            for (name in items.filter { !it.attached && !it.own }.mapNotNull { it.of }.distinct().sorted()) choice(name, from == name) { pickOf(name) }
        }
    }
}

/** A picture this phone has already, small. */
@Composable
private fun pictureHere(model: LibraryModel, item: LibraryItem): ImageBitmap? {
    val key = model.key(item)
    val here = item.kind == "picture" && item.kept.isNotEmpty() && key in model.kept.here
    return produceState<ImageBitmap?>(null, key, here) {
        value = if (!here) null else withContext(Dispatchers.IO) {
            runCatching {
                val file = model.kept.fetched?.at(key) ?: return@runCatching null
                val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.path, size)
                var by = 1
                while (maxOf(size.outWidth, size.outHeight) / by > 720) by *= 2
                BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = by })?.asImageBitmap()
            }.getOrNull()
        }
    }.value
}

@Composable
private fun LibraryPreview(model: LibraryModel, item: LibraryItem, sign: androidx.compose.ui.unit.Dp, modifier: Modifier) {
    val c = MossTheme.colors
    val away = model.away(item)
    val picture = pictureHere(model, item)
    Box(modifier.background(if (away) c.softButton else c.fileGround), contentAlignment = Alignment.Center) {
        if (picture != null) Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Icon(FileKind.sign(item.name).vector, null, Modifier.size(sign), tint = if (away) c.quiet else c.fileInk)
        model.kept.coming[model.key(item)]?.let { FetchRing(it) }
    }
}

@Composable
private fun LibraryTile(model: LibraryModel, item: LibraryItem, modifier: Modifier, press: () -> Unit) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(20.dp)
    LibraryHold(model, item, modifier, press) {
        LibraryPreview(model, item, 34.dp, Modifier.fillMaxWidth().aspectRatio(1f).clip(shape).bubbleRim(shape))
        Spacer(Modifier.height(7.dp))
        FadingText(FileKind.short(item.name), MossType.footnote, c.text)
        FadingText(item.whose().orEmpty(), MossType.caption, c.quiet)
    }
}

@Composable
private fun LibraryLine(model: LibraryModel, item: LibraryItem, press: () -> Unit) {
    val c = MossTheme.colors
    LibraryHold(model, item, Modifier.fillMaxWidth(), press) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = 18.dp, end = 16.dp, top = 9.dp, bottom = 9.dp), verticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(13.dp)
            LibraryPreview(model, item, 22.dp, Modifier.size(40.dp).clip(shape))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                FadingText(FileKind.short(item.name), MossType.chat, if (model.away(item)) c.quiet else c.text)
                FadingText(libraryWords(model, item), MossType.footnote, c.quiet)
            }
        }
    }
}
/** "Juniper · PDF · 310 kB · 22 Nov"; while something is up with it, what. */
internal fun libraryWords(model: LibraryModel, item: LibraryItem): String {
    val key = model.key(item)
    if (key in model.kept.coming || key in model.kept.refused || model.away(item)) return model.line(item)
    return listOfNotNull(item.whose(), FileKind.word(item.name), item.size?.let(::byteCount), SimpleDateFormat("d MMM", Locale.getDefault()).format(Date(item.at))).joinToString(" · ")
}

/** A press opens it, a hold deletes one that the library keeps. */
@Composable
private fun LibraryHold(model: LibraryModel, item: LibraryItem, modifier: Modifier, press: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    var menu by remember { mutableStateOf(false) }
    val coming = model.kept.coming[model.key(item)] != null
    val keeps = item.kept.isNotEmpty()
    Box(modifier) {
        Column(Modifier.combinedClickable(enabled = !model.away(item) || keeps, onLongClickLabel = if (keeps) "Delete" else null, onLongClick = { if (keeps) menu = true }, onClick = press)
            .semantics(mergeDescendants = true) {
                contentDescription = (if (coming) "Stop getting " else "") + "${item.name}, ${model.line(item)}"
                if (keeps) customActions = listOf(CustomAccessibilityAction("Delete") { model.deleting = item; true })
            }, content = content)
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card) { DropdownMenuItem({ Text("Delete", color = c.destructive) }, { menu = false; model.deleting = item }) }
    }
}
