package com.waifucave.moss.phone.ui

import android.content.Intent
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BotState
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.model.fits
import com.waifucave.moss.phone.model.placeOf
import com.waifucave.moss.phone.model.plainWords
import com.waifucave.moss.phone.model.searchWords
import com.waifucave.moss.phone.vm.BotsListModel

/** What the search looks through. */
internal enum class SearchTab(val title: String, val prompt: String) {
    All("All", "Search bots and what was said"), Chats("Chats", "Search what was said"), Images("Images", "Search images"), Files("Files", "Search files"), Links("Links", "Search links")
}
/** A message found: its words on one line without Markdown's signs, and the web addresses in it, each once. */
internal class Found(val bot: Bot, val message: ChatMessage) {
    val id = bot.id + "/" + message.id
    val words: String by lazy { MarkdownParser.plainText(MarkdownParser.parse(message.text).filterNot { it is MdBlock.Code && it.language in PARTS }).replace('\n', ' ').trim() }
    /** The same as the search compares them. */
    val plain: String by lazy { plainWords(words) }
    val links: List<String> by lazy { ADDRESS.findAll(message.text).map { it.value.trimEnd('.', ',', ')', ';', ':', '!', '?') }.distinct().toList() }
    private companion object {
        /** What a reply draws as a part of its own (a session, a card): no words. */
        val PARTS = setOf("moss-bot", "openui-lang")
        val ADDRESS = Regex("https?://[^\\s<>\"\\])]+") }
}
/** One picture, file or link of a message. */
internal class FoundPiece(val id: String, val hit: Found, val name: String, val detail: String? = null, val preview: String? = null, val url: String? = null)

/** What a tab shows of everything that was said, newest first; the typed words narrow it. */
internal fun foundPieces(said: List<Found>, tab: SearchTab, typed: String): List<FoundPiece> {
    val wanted = searchWords(typed)
    return when (tab) {
        SearchTab.All, SearchTab.Chats -> emptyList()
        SearchTab.Images, SearchTab.Files -> said.flatMap { hit ->
            hit.message.files.filter { it.picture == (tab == SearchTab.Images) }.map { f -> FoundPiece("${hit.id}/${f.n}", hit, f.name, f.size?.let(::byteCount), f.preview) } +
                listOfNotNull(hit.message.file?.takeIf { tab == SearchTab.Files }?.let { FoundPiece(hit.id + "/file", hit, it.name, it.detail) })
        }.filter { fits(it.name + " " + it.hit.bot.name, wanted) }
        SearchTab.Links -> said.flatMap { hit -> hit.links.mapIndexed { i, url -> FoundPiece("${hit.id}/$i", hit, runCatching { java.net.URI(url).host }.getOrNull() ?: url, url = url) } }.filter { fits(it.url.orEmpty() + " " + it.hit.bot.name, wanted) }
    }
}

/**
 * The search over every bot: its tabs at the top, the field at the foot over the keyboard, and what is found between them. "All" finds bots by
 * name and what was said; the others list what the conversations hold, newest first, and the words typed narrow it.
 */
@Composable
internal fun BotSearch(model: BotsListModel, onOpen: (Bot) -> Unit, onMatch: (Bot, String) -> Unit, dismiss: () -> Unit) {
    val c = MossTheme.colors
    val now = nowMs()
    val still = LocalStill.current
    var tab by remember { mutableStateOf(SearchTab.All) }
    var typed by remember { mutableStateOf("") }
    val words = typed.trim()
    val wanted = remember(words) { searchWords(words) }
    var said by remember { mutableStateOf(emptyList<Found>()) }
    // The conversations are read once, when something first needs them.
    var reads by remember { mutableStateOf(false) }
    var reading by remember { mutableStateOf(false) }
    var incomplete by remember { mutableStateOf(false) }
    LaunchedEffect(tab, words.isEmpty()) { if (tab != SearchTab.All || words.isNotEmpty()) reads = true }
    LaunchedEffect(reads) {
        if (!reads) return@LaunchedEffect
        reading = true
        incomplete = !model.everythingSaid { bot, page -> said = (said + page.map { Found(bot, it) }).distinctBy { it.id }.sortedByDescending { it.message.at } }
        reading = false
    }
    val focus = remember { FocusRequester() }
    if (!still) LaunchedEffect(Unit) { withFrameNanos { }; runCatching { focus.requestFocus() } }
    BackHandler(onBack = dismiss)
    val bots = if (tab == SearchTab.All) model.rows.filter { fits(it.bot.name, wanted) } else emptyList()
    val messages = remember(said, tab, words) { if (tab == SearchTab.Chats || tab == SearchTab.All && words.isNotEmpty()) said.filter { hit -> hit.words.isNotEmpty() && wanted.all { it in hit.plain } } else emptyList() }
    val pieces = remember(said, tab, words) { foundPieces(said, tab, words) }
    Column(Modifier.fillMaxSize().background(c.background).systemBarsPadding().imePadding()) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 8.dp).testTag("search-tabs"), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            for (one in SearchTab.entries) Box(Modifier.clip(CircleShape).background(if (tab == one) c.barPill else Color.Transparent).clickable(role = Role.Tab) { tab = one }
                .semantics { selected = tab == one }.heightIn(min = 48.dp).padding(horizontal = 15.dp).testTag("search-" + one.name), contentAlignment = Alignment.Center) {
                Text(phoneText(one.title), style = MossType.chat.copy(fontWeight = FontWeight.Medium), color = if (tab == one) c.text else c.quiet)
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            LazyColumn(Modifier.fillMaxSize().testTag("search-found"), contentPadding = PaddingValues(vertical = 6.dp)) {
                items(bots, key = { "bot-" + it.id }) { row ->
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { onOpen(row.bot) }.heightIn(min = 56.dp).padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                        BotFace(row.bot.name, row.bot.face, (row.bot.state ?: BotState.idle).faceMood, 32.dp)
                        Spacer(Modifier.width(14.dp))
                        NameText(row.bot.name, MossType.chat, c.text)
                    }
                }
                items(messages, key = { "said-" + it.id }) { hit ->
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { onMatch(hit.bot, hit.message.id) }.heightIn(min = 56.dp).padding(start = 20.dp).testTag("match-" + hit.message.id)) {
                        Box(Modifier.padding(top = 12.dp)) { BotFace(hit.bot.name, hit.bot.face, size = 32.dp) }
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Column(Modifier.padding(end = 20.dp, top = 10.dp, bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    NameText(if (hit.message.role == MessageRole.user) phoneText("You to {0}", hit.bot.name) else hit.bot.name, MossType.chat.copy(fontWeight = FontWeight.Medium), c.text, Modifier.weight(1f))
                                    Text(TimeText.stamp(hit.message.at, now), style = MossType.footnote, color = c.quiet)
                                }
                                var over by remember(hit.id, words) { mutableStateOf(false) }
                                Text(marked(around(hit.words, words), words, c.text), Modifier.fadeEnd(over), style = MossType.line, color = c.quiet, maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Clip, onTextLayout = { over = it.hasVisualOverflow })
                            }
                            if (hit !== messages.last()) RowLine(0.dp)
                        }
                    }
                }
                if (tab == SearchTab.Images) items(pieces.chunked(3), key = { it.first().id }) { line ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 7.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        line.forEach { FoundPicture(it, Modifier.weight(1f)) { onMatch(it.hit.bot, it.hit.message.id) } }
                        repeat(3 - line.size) { Spacer(Modifier.weight(1f)) }
                    }
                } else items(pieces, key = { it.id }) { piece -> FoundRow(piece, now) { onMatch(piece.hit.bot, piece.hit.message.id) } }
                if (reading) item("reading") { LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp), color = c.text) }
                if (incomplete) item("incomplete") { Text(phoneText("Some messages couldn’t be searched."), style = MossType.footnote, color = c.quiet, modifier = Modifier.padding(20.dp)) }
            }
            if (!reading && !incomplete && bots.isEmpty() && messages.isEmpty() && pieces.isEmpty())
                EmptyLine(if (words.isEmpty()) phoneText("No {0} yet.", phoneText(tab.title).lowercase()) else phoneText("Nothing found for “{0}”.", words), Modifier.align(Alignment.Center))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FootSearch(typed, phoneText(tab.prompt), Modifier.weight(1f), focus) { typed = it }
            RoundButton(MossIcon.Close.vector, phoneText("Close the search"), onClick = dismiss)
        }
    }
}

/** The words from just before what was typed; from it on where nothing near it parts them. */
internal fun around(words: String, typed: String): String {
    val at = placeOf(searchWords(typed), words)?.first ?: return words
    if (at <= 40) return words
    return words.substring(words.lastIndexOf(' ', at - 24).takeIf { it >= maxOf(0, at - 80) } ?: at).trim()
}

/** The found words stand out. */
internal fun marked(words: String, typed: String, ink: Color) = androidx.compose.ui.text.buildAnnotatedString {
    append(words)
    placeOf(searchWords(typed), words)?.let { addStyle(androidx.compose.ui.text.SpanStyle(fontWeight = FontWeight.Bold, color = ink), it.first, it.last + 1) }
}

@Composable
private fun FoundPicture(piece: FoundPiece, modifier: Modifier, open: () -> Unit) {
    val c = MossTheme.colors
    val shape = RoundedCornerShape(20.dp)
    val picture = remember(piece.preview) { piece.preview?.let { runCatching { val b = Base64.decode(it, Base64.DEFAULT); BitmapFactory.decodeByteArray(b, 0, b.size)?.asImageBitmap() }.getOrNull() } }
    Column(modifier.clickable(role = Role.Button, onClick = open).semantics(mergeDescendants = true) { contentDescription = "${piece.name}, ${piece.hit.bot.name}" }) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f).clip(shape).background(c.fileGround).bubbleRim(shape), contentAlignment = Alignment.Center) {
            if (picture != null) Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) else Icon(MossIcon.Image.vector, null, Modifier.size(34.dp), tint = c.fileInk)
        }
        Spacer(Modifier.height(6.dp))
        FadingText(FileKind.short(piece.name), MossType.footnote, c.text)
        FadingText(piece.hit.bot.name, MossType.caption, c.quiet)
    }
}

@Composable
private fun FoundRow(piece: FoundPiece, now: Long, open: () -> Unit) {
    val c = MossTheme.colors
    val context = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth().combinedClickable(role = Role.Button, onLongClickLabel = if (piece.url == null) null else phoneText("More"), onLongClick = { if (piece.url != null) menu = true }, onClick = open).heightIn(min = 60.dp).padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (piece.url == null) FileSign(piece.name) else Box(Modifier.size(40.dp).background(c.softButton, RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) { Icon(MossIcon.Link.vector, null, Modifier.size(22.dp), tint = c.quiet) }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                FadingText(if (piece.url == null) FileKind.short(piece.name) else piece.name, MossType.chat, c.text)
                FadingText(listOfNotNull(piece.hit.bot.name, if (piece.url == null) FileKind.word(piece.name) else null, piece.detail, TimeText.stamp(piece.hit.message.at, now)).joinToString(" · "), MossType.footnote, c.quiet)
            }
        }
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(24.dp), containerColor = c.card) {
            DropdownMenuItem({ Text(phoneText("Open link")) }, { menu = false; MarkdownParser.safeLink(piece.url!!)?.let { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(it))) } } })
            DropdownMenuItem({ Text(phoneText("Copy link")) }, { menu = false; copyMessage(context, piece.url!!, mine = true) })
        }
    }
}
