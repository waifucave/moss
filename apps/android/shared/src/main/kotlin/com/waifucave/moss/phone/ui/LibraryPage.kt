package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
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
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.LibraryAsk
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

/** What kind of file it is, as the tabs have them; [asked]: as the engine names them. */
internal enum class LibraryKind(val title: String, val asked: List<String>) {
    All("All", emptyList()), Pictures("Pictures", listOf("picture")), Documents("Documents", listOf("document", "slides", "page")), Tables("Tables", listOf("sheet")), Other("Other", listOf("video", "sound", "file"))
}
/** How the files stand: the newest as squares, two full rows of them, the others as blocks; narrowed all as blocks, so that names can be read, and pictures alone all as squares. */
internal fun libraryParts(items: List<LibraryItem>, kind: LibraryKind, narrowed: Boolean, columns: Int): Pair<List<LibraryItem>, List<LibraryItem>> {
    val tiles = if (kind == LibraryKind.Pictures) items else if (narrowed) emptyList() else items.take(2 * columns)
    return tiles to items.drop(tiles.size)
}
/** So many stand beside each other. */
internal fun libraryColumns(width: Float, large: Boolean = false): Int = maxOf(3, ((width + 12) / 126).toInt()).let { if (large) maxOf(2, it * 2 / 3) else it }
/** Where a file leads: to its session, and to the chat of the bot it is of where the app has bots. */
internal class LibraryWays(val session: suspend (String) -> Boolean, val bot: ((String) -> Unit)? = null)
private fun LibraryItem.whose() = if (attached) phoneText("You") else if (own) phoneText("Yours") else of

/**
 * The Library, one for both apps: every file of the person's bots, sessions and agents, what they sent and what they made. The newest stand in a
 * grid of two full rows, each older one is a block; over them a tab for each kind, at the foot the search and beside it whose, which bot's and the
 * order. The iPhone's `LibraryView`.
 */
@Composable
internal fun LibraryPage(client: EngineClient, bots: List<Bot>, ways: LibraryWays, nav: @Composable () -> Unit, computers: List<String>? = null) {
    val c = MossTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val model = remember(client) { LibraryModel(client).also { it.kept.onThisPhone(context) } }
    val ask = model.ask
    val kind = LibraryKind.entries.firstOrNull { it.asked == ask.kinds } ?: LibraryKind.All
    val code = computers != null
    val canCreate = code && "libraryCreate" in client.code.controls.collectAsState().value.features
    var creating by remember(client) { mutableStateOf(false) }
    var page by remember(client) { mutableStateOf<java.io.File?>(null) }
    var layout by remember { mutableStateOf(LibraryLayout.Automatic) }
    if (creating && canCreate) NewLibraryItem(client, model) { creating = false }
    page?.let { MadePage(it) { page = null } }
    val narrowed = ask.copy(words = ask.words.trim()) != LibraryAsk()
    // (Words are waited for a moment as they are typed; a tab or a choice asks at once.)
    var words by remember { mutableStateOf("") }
    if (inFront()) LaunchedEffect(model, ask) { if (model.loaded && ask.words != words) delay(250); words = ask.words; model.follow() }
    val zoom = LocalFileZoom.current
    val list = androidx.compose.foundation.lazy.rememberLazyListState()
    // Which line of the list a file stands in.
    val lineOf = remember { arrayOf<(String) -> Int?>({ null }) }
    fun kindOf(item: LibraryItem) = if (item.kind == "video") ZoomKind.Film else if (item.kind == "sound") ZoomKind.Sound else zoomKind(item.name, item.kind == "picture")
    /** What a press shows whole; one that lies only on an environment that is off can't be opened now. */
    fun whole(item: LibraryItem): ZoomedFile? {
        val kind = kindOf(item) ?: return null
        if (model.away(item)) return null
        val small = { model.previews[item.id]?.let { runCatching { BitmapFactory.decodeByteArray(it, 0, it.size) }.getOrNull() } }
        return ZoomedFile(item.id, item.name, kind, small, model.kept, model.key(item), look = { model.preview(item); withContext(Dispatchers.Default) { small() } }) { model.open(item) }
    }
    fun press(item: LibraryItem) {
        val key = model.key(item)
        if (model.kept.coming[key] != null) return model.kept.stop(key)
        if (model.away(item)) return
        // A picture or a film grows out of its place, and a swipe goes on to the next one of the list; any other file opens in an app that shows it.
        val file = whole(item)
        if (zoom != null && file != null) zoom.show(file, ZoomRow({ model.items.mapNotNull(::whole) }, more = { before ->
            // (The list begins with its first one; further back it goes on.)
            if (!before) {
                val had = model.items.count { kindOf(it) != null }
                while (model.items.count { kindOf(it) != null } == had) { val all = model.items.size; model.items.lastOrNull()?.let { model.more(it) }; if (model.items.size == all) break }
            }
        }, bring = { f -> lineOf[0](f.id)?.let { list.scrollToItem(it, -list.layoutInfo.viewportSize.height / 3) } }))
        else scope.launch { model.open(item)?.let { if (code && renderablePage(item.name)) page = it else view(context, it, item.kind == "picture") } }
    }
    var lost by remember { mutableStateOf(false) }
    fun leads(item: LibraryItem): Pair<String, () -> Unit>? {
        val session = item.session; val bot = item.bot; val toBot = ways.bot
        if (session != null) {
            val go: () -> Unit = { scope.launch { lost = !ways.session(session) } }
            return (if (item.chat) phoneText("Go to chat") else phoneText("Go to session")) to go
        }
        if (bot == null || toBot == null) return null
        val go: () -> Unit = { toBot(bot) }
        return phoneText("Go to chat") to go
    }
    PlacePage(phoneText("Library"), nav, foot = {
        Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FootSearch(model.query, phoneText("Search files"), Modifier.weight(1f)) { model.query = it }
            LibraryFilter(ask, if (ways.bot == null) emptyList() else bots, computers, layout, { layout = it }) { model.ask = it }
            if (canCreate) RoundButton(MossIcon.Plus.vector, phoneText("New file")) { creating = true }
        }
    }) { pad ->
        if (!model.loaded) { Loading { model.load() }; return@PlacePage }
        BoxWithConstraints {
            // (With the largest letters fewer stand beside each other, so that their names can be read.)
            val large = largeText()
            val columns = libraryColumns(maxWidth.value - 38, large)
            val (tiles, rows) = when (layout) {
                LibraryLayout.Automatic -> libraryParts(model.items, kind, narrowed, columns)
                LibraryLayout.Grid -> model.items to emptyList<LibraryItem>()
                LibraryLayout.List -> emptyList<LibraryItem>() to model.items
            }
            val beside = if (columns > 3 && !large) 2 else 1
            val head = 1 + (if (model.error != null) 1 else 0) + (if (ask.by != null || ask.bot != null || ask.computer != null || ask.sort != LibraryAsk.Sort.newest) 1 else 0)
            SideEffect { lineOf[0] = { id ->
                val lines = (tiles.size + columns - 1) / columns
                tiles.indexOfFirst { it.id == id }.takeIf { it >= 0 }?.let { head + it / columns }
                    ?: rows.indexOfFirst { it.id == id }.takeIf { it >= 0 }?.let { head + lines + (if (tiles.isNotEmpty()) 1 else 0) + it / beside }
            } }
            LazyColumn(Modifier.fillMaxSize().softFoot(pad.calculateBottomPadding()) { list.canScrollForward }.testTag("library"), list, contentPadding = PaddingValues(start = 19.dp, end = 19.dp, top = pad.calculateTopPadding() + 4.dp, bottom = pad.calculateBottomPadding() + 20.dp)) {
                item("kinds") { PlaceTabs(LibraryKind.entries.map { Triple(it, phoneText(it.title), "library-" + it.name) }, kind, Modifier.padding(bottom = 12.dp), wrap = large) { model.ask = ask.copy(kinds = it.asked) } }
                model.error?.let { item("error") { Text(phoneText(it), Modifier.padding(bottom = 10.dp), color = c.destructive, style = MossType.footnote) } }
                if (ask.by != null || ask.bot != null || ask.computer != null || ask.sort != LibraryAsk.Sort.newest) item("chips") {
                    Row(Modifier.padding(bottom = 14.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ask.computer?.let { Chip(it) { model.ask = ask.copy(computer = null) } }
                        ask.by?.let { Chip(phoneText(it.title)) { model.ask = ask.copy(by = null) } }
                        bots.firstOrNull { it.id == ask.bot }?.let { Chip(it.name) { model.ask = ask.copy(bot = null) } }
                        if (ask.sort != LibraryAsk.Sort.newest) Chip(phoneText(ask.sort.title)) { model.ask = ask.copy(sort = LibraryAsk.Sort.newest) }
                    }
                }
                if (model.items.isEmpty()) item("none") {
                    EmptyLine(if (model.failed) phoneText("Your environment can’t be reached right now.") else if (narrowed) phoneText("Nothing found.") else phoneText("What your bots and agents make, and what you send them, shows up here."), Modifier.padding(top = 40.dp))
                }
                items(tiles.chunked(columns), key = { it.first().id }) { line ->
                    LaunchedEffect(line.last().id, model.items.size) { model.more(line.last()) }
                    Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        line.forEach { item -> LibraryTile(model, item, leads(item), Modifier.weight(1f)) { press(item) } }
                        repeat(columns - line.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                if (rows.isNotEmpty() && tiles.isNotEmpty()) item("earlier") { Text(phoneText("Earlier"), style = MossType.line, color = c.quiet, modifier = Modifier.padding(start = 18.dp, top = 8.dp, bottom = 8.dp)) }
                items(rows.chunked(beside), key = { it.first().id }) { line ->
                    LaunchedEffect(line.last().id, model.items.size) { model.more(line.last()) }
                    Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        line.forEach { item -> LibraryLine(model, item, leads(item), Modifier.weight(1f)) { press(item) } }
                        repeat(beside - line.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                if (model.failed && model.items.isNotEmpty()) item("missing-files") {
                    Text(phoneText("Couldn’t load the rest of the files."), Modifier.padding(vertical = 10.dp), color = c.destructive, style = MossType.footnote)
                }
                if (model.items.isNotEmpty() && !narrowed) model.foot?.let { item("foot") { Text(it, Modifier.padding(horizontal = 18.dp, vertical = 12.dp), color = c.quiet, style = MossType.footnote) } }
            }
        }
    }
    if (lost) AlertDialog(onDismissRequest = { lost = false }, containerColor = c.card, title = { Text(phoneText("Couldn’t open it")) }, text = { Text(phoneText("Its session can’t be reached right now.")) }, confirmButton = { TextButton(onClick = { lost = false }) { Text("OK", color = c.text) } })
    AsksBeforeLarge(model.kept)
    model.deleting?.let { item ->
        AlertDialog(onDismissRequest = { model.deleting = null }, containerColor = c.card, title = { Text(phoneText("Delete {0}?", item.name)) },
            text = { Text(phoneText("It goes from the library on {0}, for all your devices. Its messages can't open it any more.", model.space?.on ?: item.on)) },
            confirmButton = { TextButton(onClick = { model.deleting = null; scope.launch { model.delete(item) } }) { Text(phoneText("Delete"), color = c.destructive) } },
            dismissButton = { TextButton(onClick = { model.deleting = null }) { Text(phoneText("Keep it"), color = c.text) } })
    }
}

/** What it is narrowed to, taken off by a press. */
@Composable
private fun Chip(name: String, off: () -> Unit) {
    val c = MossTheme.colors
    Row(Modifier.clip(CircleShape).background(c.softButton).clickable(role = Role.Button, onClick = off).semantics(mergeDescendants = true) { contentDescription = phoneText("{0}, remove", name) }.heightIn(min = 48.dp).padding(start = 14.dp, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = MossType.line, color = c.text); Spacer(Modifier.width(6.dp))
        Icon(MossIcon.Close.vector, null, Modifier.size(14.dp), tint = c.quiet)
    }
}

/** The search where the message box stands in a chat. */
@Composable
internal fun FootSearch(query: String, prompt: String, modifier: Modifier = Modifier, focus: androidx.compose.ui.focus.FocusRequester? = null, tag: String = "panel-search", change: (String) -> Unit) {
    val c = MossTheme.colors
    // It grows with the letters; at the largest the hint takes as many lines as it needs.
    val large = largeText(); val shape = if (large) RoundedCornerShape(26.dp) else CircleShape
    Row(modifier.heightIn(min = 48.dp).shadowed(shape).clip(shape).background(c.messageBox).padding(start = 14.dp, end = 4.dp, top = if (large) 6.dp else 0.dp, bottom = if (large) 6.dp else 0.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(MossIcon.Search.vector, null, Modifier.size(22.dp), tint = c.text)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (query.isEmpty()) FadingText(prompt, MossType.chat, c.quiet, maxLines = if (large) 3 else 1)
            BasicTextField(query, change, Modifier.fillMaxWidth().then(if (focus != null) Modifier.focusRequester(focus) else Modifier).testTag(tag).semantics { contentDescription = prompt }, singleLine = true, textStyle = MossType.chat.copy(color = c.text), cursorBrush = SolidColor(c.text))
        }
        if (query.isNotEmpty()) IconButton({ change("") }) { Icon(MossIcon.Close.vector, phoneText("Clear search"), Modifier.size(18.dp), tint = c.quiet) } else Spacer(Modifier.width(10.dp))
    }
}

private enum class LibraryLayout { Automatic, List, Grid }

@Composable
private fun LibraryFilter(ask: LibraryAsk, bots: List<Bot>, computers: List<String>?, layout: LibraryLayout, setLayout: (LibraryLayout) -> Unit, pick: (LibraryAsk) -> Unit) {
    val c = MossTheme.colors
    var open by remember { mutableStateOf(false) }
    val on = ask.by != null || ask.bot != null || ask.computer != null || ask.sort != LibraryAsk.Sort.newest
    Box {
        Box(Modifier.size(48.dp).shadowed().clip(CircleShape).background(if (on) c.inverse else c.messageBox).clickable(role = Role.Button) { open = true }.semantics { contentDescription = phoneText("Whose and order") }.testTag("library-filter"), contentAlignment = Alignment.Center) {
            Icon(MossIcon.FilterLines.vector, null, Modifier.size(22.dp), tint = if (on) c.onInverse else c.text)
        }
        DropdownMenu(open, { open = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card, modifier = Modifier.testTag("library-choices")) {
            @Composable fun choice(words: String, chosen: Boolean, to: LibraryAsk) = DropdownMenuItem({ Text(words) }, { open = false; pick(to) }, trailingIcon = if (chosen) ({ Icon(MossIcon.Check.vector, phoneText("Chosen"), Modifier.size(18.dp)) }) else null)
            choice(phoneText("All files"), ask.by == null, ask.copy(by = null))
            for (by in LibraryAsk.By.entries) if (by != LibraryAsk.By.bots || bots.isNotEmpty()) choice(phoneText(by.title), ask.by == by, ask.copy(by = by))
            HorizontalDivider(color = c.stroke)
            for (sort in LibraryAsk.Sort.entries) choice(phoneText(sort.title), ask.sort == sort, ask.copy(sort = sort))
            if (computers != null) {
                if (computers.size > 1 || ask.computer != null) {
                    HorizontalDivider(color = c.stroke)
                    choice(phoneText("All environments"), ask.computer == null, ask.copy(computer = null))
                    for (computer in computers.sorted()) choice(computer, ask.computer == computer, ask.copy(computer = computer))
                }
                HorizontalDivider(color = c.stroke)
                for (value in LibraryLayout.entries) DropdownMenuItem({ Text(phoneText(value.name)) }, { open = false; setLayout(value) },
                    trailingIcon = if (layout == value) ({ Icon(MossIcon.Check.vector, phoneText("Chosen"), Modifier.size(18.dp)) }) else null)
            }
            if (bots.size > 1) {
                HorizontalDivider(color = c.stroke)
                choice(phoneText("All bots"), ask.bot == null, ask.copy(bot = null))
                for (bot in bots) choice(bot.name, ask.bot == bot.id, ask.copy(bot = bot.id))
            }
        }
    }
}

/** The small picture of a picture. */
@Composable
private fun pictureOf(model: LibraryModel, item: LibraryItem): ImageBitmap? {
    LaunchedEffect(item.id) { model.preview(item) }
    val bytes = model.previews[item.id]
    return produceState<ImageBitmap?>(null, bytes) {
        value = bytes?.let { withContext(Dispatchers.Default) { runCatching { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() }.getOrNull() } }
    }.value
}

@Composable
private fun LibraryPreview(model: LibraryModel, item: LibraryItem, sign: androidx.compose.ui.unit.Dp, modifier: Modifier, /** On a film's picture the sign that it plays. */ plays: Boolean = false) {
    val c = MossTheme.colors
    val away = model.away(item)
    val picture = pictureOf(model, item)
    Box(modifier.background(if (away) c.softButton else c.fileGround), contentAlignment = Alignment.Center) {
        if (isGif(item.name) && !away) {
            GifPicture(picture, null, Modifier.fillMaxSize().testTag("library-small"), ContentScale.Crop, item.id,
                pixels = if (plays) 800 else 144) {
                val bytes = model.previews[item.id]
                when {
                    bytes != null && gifBytes(bytes) -> GifInput.Bytes(bytes)
                    model.key(item) !in model.kept.here && !com.waifucave.moss.phone.vm.Fetches.byItself(item.size, model.kept.metered()) -> null
                    else -> model.open(item)?.let(GifInput::Disk)
                }
            }
        } else if (picture != null) Image(picture, null, Modifier.fillMaxSize().testTag("library-small"), contentScale = ContentScale.Crop)
        else Icon(FileKind.sign(item.name).vector, null, Modifier.size(sign), tint = if (away) c.quiet else c.fileInk)
        if (plays && picture != null && item.kind == "video" && model.key(item) !in model.kept.coming) PlaySign(side = 36.dp)
        model.kept.coming[model.key(item)]?.let { FetchRing(it) }
        if (plays && !away && model.key(item) !in model.kept.coming && model.key(item) !in model.kept.here) DownloadSign()
    }
}

@Composable
private fun LibraryTile(model: LibraryModel, item: LibraryItem, leads: Pair<String, () -> Unit>?, modifier: Modifier, press: () -> Unit) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(20.dp)
    LibraryHold(model, item, leads, modifier, press) {
        LibraryPreview(model, item, 34.dp, Modifier.fillMaxWidth().aspectRatio(1f).zoomPlace(item.id, 20.dp).clip(shape).bubbleRim(shape), plays = true)
        Spacer(Modifier.height(7.dp))
        val lines = if (largeText()) Int.MAX_VALUE else 1
        FadingText(FileKind.short(item.name), MossType.footnote, c.text, maxLines = lines)
        FadingText(item.whose().orEmpty(), MossType.caption, c.quiet, maxLines = lines)
    }
}

@Composable
private fun LibraryLine(model: LibraryModel, item: LibraryItem, leads: Pair<String, () -> Unit>?, modifier: Modifier, press: () -> Unit) {
    val c = MossTheme.colors
    LibraryHold(model, item, leads, modifier.clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim(), press) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = 14.dp, end = 14.dp, top = 9.dp, bottom = 9.dp), verticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(13.dp)
            LibraryPreview(model, item, 22.dp, Modifier.size(40.dp).zoomPlace(item.id, 13.dp).clip(shape))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                val lines = if (largeText()) Int.MAX_VALUE else 1
                FadingText(FileKind.short(item.name), MossType.chat, if (model.away(item)) c.quiet else c.text, maxLines = lines)
                FadingText(libraryWords(model, item), MossType.footnote, c.quiet, maxLines = lines)
            }
            if (!model.away(item) && model.key(item) !in model.kept.coming && model.key(item) !in model.kept.here)
                Icon(MossIcon.DownCircle.vector, phoneText("Download"), Modifier.size(24.dp), tint = c.quiet)
        }
    }
}
/** "Juniper · PDF · 310 kB · 22 Nov"; while something is up with it, what. */
internal fun libraryWords(model: LibraryModel, item: LibraryItem): String {
    val key = model.key(item)
    if (key in model.kept.coming || key in model.kept.refused || model.away(item)) return model.line(item)
    return listOfNotNull(item.whose(), FileKind.word(item.name), item.size?.let(::byteCount), SimpleDateFormat(if (PhoneWords.language == "ja") "M月d日" else "d MMM", PhoneWords.locale).format(Date(item.at))).joinToString(" · ")
}

/** A press opens it; a hold leads back to where it is from, and deletes one that the library keeps. */
@Composable
private fun LibraryHold(model: LibraryModel, item: LibraryItem, leads: Pair<String, () -> Unit>?, modifier: Modifier, press: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val c = MossTheme.colors
    var menu by remember { mutableStateOf(false) }
    val coming = model.kept.coming[model.key(item)] != null
    val keeps = item.kept.isNotEmpty()
    val context = LocalContext.current
    val op = rememberSheetOperation()
    val save = rememberSaveCopy(item.id, item.name, op) { model.open(item) }
    val share = !model.away(item) && !coming && !op.busy
    fun send() { op.run(phoneText("Couldn’t share this file.")) { shareFile(context, requireNotNull(model.open(item))) } }
    val more = keeps || leads != null || share
    Box(modifier) {
        Column(Modifier.combinedClickable(role = Role.Button, enabled = !model.away(item) || more, onLongClickLabel = if (more) phoneText("More") else null, onLongClick = { if (more) menu = true }, onClick = press)
            .semantics(mergeDescendants = true) {
                contentDescription = (if (coming) phoneText("Stop getting ") else "") + "${item.name}, ${model.line(item)}"
                customActions = listOfNotNull(if (share) CustomAccessibilityAction(phoneText("Save a copy")) { save(); true } else null, if (share) CustomAccessibilityAction(phoneText("Share")) { send(); true } else null, leads?.let { (words, go) -> CustomAccessibilityAction(words) { go(); true } }, if (keeps) CustomAccessibilityAction(phoneText("Delete")) { model.deleting = item; true } else null)
            }, content = content)
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card) {
            leads?.let { (words, go) -> DropdownMenuItem({ Text(words) }, { menu = false; go() }) }
            if (share) DropdownMenuItem({ Text(phoneText("Save a copy")) }, { menu = false; save() })
            if (share) DropdownMenuItem({ Text(phoneText("Share")) }, { menu = false; send() })
            if (keeps) DropdownMenuItem({ Text(phoneText("Delete"), color = c.destructive) }, { menu = false; model.deleting = item })
        }
        op.Status()
    }
}
