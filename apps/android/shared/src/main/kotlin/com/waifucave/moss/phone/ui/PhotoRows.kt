package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.model.KeptFile
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.vm.KeptFiles
import com.waifucave.moss.phone.vm.LocalKeptFiles

/**
 * The pictures of one message stand in one row, however they came: a message sent with files is an event for its words and one for every ten files
 * (`withMessage`; the first of a message without words is the message itself), and until 2026-12-27 a bot could name its pictures in a `photos` block of its words. Only how they are drawn: old conversations show it
 * too. The desktop's `photoRows.ts` and the iPhone's `PhotoRows.swift` hold the same rules.
 */
internal object PhotoRows {
    /** The `photos` blocks of a reply, in order. */
    fun blocks(text: String): List<List<BasicItem>> = if ("moss-bot" !in text) emptyList() else
        readPart(ReplyPart.Component, text) {
            replyPieces(MarkdownParser.segments(text), always = true).orEmpty().filterIsInstance<ReplyPiece.Part>().filter { it.part.type == "photos" }.map { it.part.rows }
        }.orEmpty()

    /** The pictures that are a row of their own: two or more a bot sent. One stands as it is, and so do those of a coding session. */
    fun row(m: ChatMessage): List<ChatReplyFile> = if (m.role != MessageRole.bot || m.markdownOnly) emptyList() else m.files.filter { it.picture }.takeIf { it.size > 1 }.orEmpty()

    /** A block's pictures under its titles, and after those of the last block the message's other ones: they are one row. One that isn't there keeps its place. */
    fun row(blocks: List<List<BasicItem>>, at: Int, files: List<ChatReplyFile>): List<ChatReplyFile> {
        val pictures = files.filter { it.picture }
        val named = blocks.flatten().mapNotNull { it.file }.toSet()
        val row = blocks.getOrNull(at).orEmpty().map { item ->
            val file = pictures.firstOrNull { it.n == item.file } ?: ChatReplyFile(0, "", true, "missing")
            file.copy(title = item.title.ifEmpty { file.title }, caption = item.caption ?: file.caption)
        }
        return if (at == blocks.lastIndex) row + pictures.filter { it.n !in named } else row
    }

    /** A message's files as they stand on the page, which the swipe between open pictures goes by: those of its rows first, then the others. */
    fun standing(m: ChatMessage): List<ChatReplyFile> {
        if (m.files.size < 2 || m.role != MessageRole.bot || m.markdownOnly) return m.files
        val blocks = blocks(m.text)
        val first = if (blocks.isEmpty()) row(m) else blocks.indices.flatMap { row(blocks, it, m.files) }.filter { it.state != "missing" }
        return (first + m.files).distinctBy { it.of to it.n }
    }

    /** The conversation with each message's pictures in the first of its files' events, under the titles its words give them. Other files stay where they came. */
    fun joined(all: List<ChatMessage>): List<ChatMessage> {
        val sent = all.filter { (it.withMessage || it.text.isEmpty()) && it.message != null && it.role == MessageRole.bot && !it.takenBack && it.files.any { f -> f.picture } }.groupBy { it.message!! }
        if (sent.isEmpty()) return all
        val titles = all.filter { it.message in sent && it.role == MessageRole.bot && !it.withMessage && "moss-bot" in it.text && it.files.none { f -> f.picture } }
            .associate { it.message!! to blocks(it.text).flatten() }
        return all.mapNotNull { m ->
            val events = sent[m.message] ?: return@mapNotNull m
            val says = titles[m.message].orEmpty()
            val place = events.indexOfFirst { it === m }
            if (place < 0) return@mapNotNull if (!m.withMessage && says.isNotEmpty()) m.copy(photosBelow = true) else m
            val others = m.files.filter { !it.picture }
            if (place > 0) return@mapNotNull if (others.isEmpty()) null else m.copy(files = others)
            val pictures = events.flatMap { e -> e.files.filter { it.picture }.map { f -> f.copy(of = (f.of ?: e.id).takeIf { it != m.id }) } }.distinctBy { it.of to it.n }
            // Its numbers count the message's pictures.
            val titled = pictures.mapIndexed { i, f ->
                val said = says.firstOrNull { it.file == i + 1 }
                if (said == null || f.title != null || f.caption != null) f else f.copy(title = said.title.ifEmpty { null }, caption = said.caption)
            }
            m.copy(files = titled + others)
        }
    }
}

private val PHOTO_HIGH = 214.dp

@Composable
internal fun BoxScope.DownloadSign() {
    val c = MossTheme.colors
    Icon(MossIcon.DownCircle.vector, phoneText("Download"),
        Modifier.align(Alignment.TopEnd).padding(8.dp).background(c.card, CircleShape).padding(5.dp).size(24.dp), tint = c.text)
}

/** Photos side by side to swipe through, each a card on a bubble's ground: the photo in its own shape, and its words, where it has any, right under it. */
@Composable
internal fun PhotoRow(files: List<ChatReplyFile>, message: ChatMessage, onOpen: ((ChatReplyFile) -> Unit)?) {
    val c = MossTheme.colors
    val shown = LocalKeptFiles.current
    val library = shown ?: remember { KeptFiles(null) }
    val context = LocalContext.current
    val ids = files.mapNotNull { it.file }
    LaunchedEffect(shown, ids) { shown?.let { it.onThisPhone(context); it.follow(ids) } }
    // (Again when the environment it lies on is back.)
    LaunchedEffect(shown, ids, ids.map { library.states[it]?.state == KeptFile.State.away }) { shown?.let { it.onThisPhone(context); files.forEach { f -> it.look(f) } } }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val room = maxWidth
        val scroll = rememberScrollState()
        // (One that has room for all its photos leaves a swipe to the message, which answers it.)
        Row(Modifier.testTag("photo-row").horizontalScroll(scroll, enabled = scroll.maxValue > 0).height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            files.forEachIndexed { i, f ->
                val there = f.n > 0 && f.state != "missing"
                val key = KeptFiles.key(f, message)
                val coming = if (there) library.coming[key] else null
                val small = f.file?.let { library.small[it] }
                val picture = remember(f.picture, f.preview, small) { pictureOf(f, small) }
                val shape = picture?.let { it.width.toFloat() / it.height.coerceAtLeast(1) } ?: 1f
                // How it stands, only where a press can't bring it.
                val word = if (there) library.word(f) ?: library.refused[key] else null
                // Its small picture may still come: until then its place is empty.
                val waits = there && shown != null && f.preview == null && word == null && f.file != null && library.mayCome(f.file)
                val name = if (coming != null) phoneText("Stop getting ") + (f.title ?: f.name) else f.title ?: if (f.name.isEmpty()) phoneText("Photo") else phoneText("Picture: ") + f.name
                val said = listOfNotNull(phoneText("{0}, {1} of {2}", name, i + 1, files.size), f.caption, word).joinToString(", ")
                val worded = f.title != null || f.caption != null || word != null
                Column(Modifier.width((PHOTO_HIGH * shape).coerceIn(140.dp, maxOf(140.dp, room * 0.88f)))
                    // The cards are of one height; a row without words has none for them.
                    .fillMaxHeight()
                    .then(if (there) Modifier.zoomPlace(ZoomedFile.place(f, message), BUBBLE_RADIUS) else Modifier).clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim()
                    .clickable(enabled = onOpen != null && there && (!library.shut(f) || coming != null), role = Role.Button) { if (coming != null) library.stop(key) else onOpen?.invoke(f) }
                    .semantics(mergeDescendants = true) { contentDescription = said }) {
                    Box(Modifier.fillMaxWidth().height(PHOTO_HIGH), contentAlignment = Alignment.Center) {
                        if (picture != null || (there && isGif(f.name) && !library.shut(f))) ReplyPicture(picture?.asImageBitmap(), null, Modifier.fillMaxSize(), f, message, ContentScale.Crop, small)
                        else if (!waits) Text(phoneText("Photo unavailable"), style = MossType.line, color = c.quiet)
                        if (coming != null) FetchRing(coming)
                        else if (there && onOpen != null && !library.shut(f) && key !in library.here) DownloadSign()
                    }
                    if (worded) Column(Modifier.padding(start = BubbleSize.horizontal, end = BubbleSize.horizontal, top = 10.dp, bottom = BubbleSize.vertical), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        f.title?.let { Text(it, style = MossType.chat, color = c.text) }
                        f.caption?.let { Text(it, style = MossType.footnote, color = c.quiet) }
                        word?.let { Text(it, style = MossType.footnote, color = c.quiet) }
                    }
                }
            }
        }
    }
}
