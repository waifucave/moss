package com.waifucave.moss.phone.ui

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.ui.openui.ReplyInterface
import com.waifucave.moss.phone.ui.openui.VisualLinks
import com.waifucave.moss.phone.ui.openui.accentText
import com.waifucave.moss.phone.ui.openui.LocalCardAccent
import com.waifucave.moss.phone.ui.openui.LocalNeutralReply
import com.waifucave.moss.phone.ui.openui.neutralReply
import kotlinx.coroutines.launch
import org.json.JSONObject

internal data class BasicItem(val title: String, val caption: String? = null, val url: String? = null,
    val file: Int? = null, val lat: Double = 0.0, val lon: Double = 0.0, val session: String? = null)
internal data class BasicPart(val type: String, val rows: List<BasicItem>)
internal val LocalOpenSession = staticCompositionLocalOf<suspend (String) -> Boolean> { { false } }

internal fun basicPart(source: String): BasicPart? {
    if (source.length > 24000) return null
    fun words(value: Any?, limit: Int = 120): String {
        require(value is String && value.isNotBlank() && value.length <= limit && value.none { it.isISOControl() })
        return value
    }
    return runCatching {
        val root = JSONObject(source)
        val type = words(root.get("type"))
        if (type == "session") {
            // One session, and `more` when there are several: an app from before `more` still shows the first one. A list in `items`,
            // as the other forms have it, reads the same.
            val all = ArrayList<JSONObject>()
            if (root.has("id") || root.has("title")) all.add(root)
            for (key in listOf("more", "items")) if (root.has(key)) root.getJSONArray(key).let { list -> for (i in 0 until list.length()) all.add(list.getJSONObject(i)) }
            require(all.size in 1..8)
            return@runCatching BasicPart(type, all.map { one ->
                val id = words(one.get("id"), 128)
                require(id.matches(Regex("[A-Za-z0-9._:-]+")))
                BasicItem(words(one.get("title")), session = id)
            }.distinctBy { it.session })
        }
        val items = root.getJSONArray("items")
        require(items.length() in 1..(if (type == "choices") 6 else 8))
        val rows = List(items.length()) { i ->
            if (type == "choices") return@List BasicItem(words(items.get(i), 80))
            val obj = items.getJSONObject(i)
            val title = if (type == "photos" && !obj.has("title")) "" else words(obj.get("title"))
            val caption = obj.opt("caption")?.let { words(it, 240) }
            when (type) {
                "links" -> {
                    val url = requireNotNull(VisualLinks.safe(words(obj.get("url"), 2048)))
                    require(url.startsWith("https://") && java.net.URI(url).rawUserInfo == null && VisualLinks.targetOf(url) != null)
                    BasicItem(title, caption, url)
                }
                "map" -> {
                    val lat = (obj.get("lat") as Number).toDouble()
                    val lon = (obj.get("lon") as Number).toDouble()
                    require(lat in -85.0..85.0 && lon in -180.0..180.0)
                    BasicItem(title, caption, lat = lat, lon = lon)
                }
                "photos" -> {
                    val n = (obj.get("file") as Number).toDouble()
                    require(n in 1.0..20.0 && n.toInt().toDouble() == n)
                    BasicItem(title, caption, file = n.toInt())
                }
                else -> error("Unknown bot part")
            }
        }
        BasicPart(type, rows)
    }.getOrNull()
}

/** A bot's reply as it stands in its conversation: words, each run in a bubble, and components, each on its own between them. */
internal sealed interface ReplyPiece {
    data class Words(val blocks: List<MdBlock>) : ReplyPiece
    /** Words around an interactive block: they share one bubble. */
    data class Mixed(val segments: List<MarkdownParser.Segment>) : ReplyPiece
    data class Part(val part: BasicPart) : ReplyPiece
    /** A table, in a bubble of its own below the words that lead to it. */
    data class Table(val table: MdBlock.Table) : ReplyPiece
    /** A block of code, in a bubble of its own too. */
    data class Code(val code: MdBlock.Code) : ReplyPiece
}

/** What a piece says, for whoever answers it, reacts to it or copies it. */
internal val ReplyPiece.said: String get() = when (this) {
    is ReplyPiece.Words -> MarkdownParser.plainText(blocks)
    is ReplyPiece.Table -> MarkdownParser.plainText(listOf(table))
    is ReplyPiece.Code -> code.text
    is ReplyPiece.Part -> part.rows.joinToString("\n") { row -> listOfNotNull(row.title.ifEmpty { null }, row.url).joinToString(" ") }
    is ReplyPiece.Mixed -> segments.filterIsInstance<MarkdownParser.Segment.Words>().joinToString("\n") { MarkdownParser.plainText(it.blocks) }
}
/** The same for the line of a reply to it, and for the bot: a table and a map say what they are first. */
internal val ReplyPiece.inReply: String get() = when (this) {
    is ReplyPiece.Table -> "Table: " + (listOf(table.head) + table.rows).joinToString("\n") { row -> row.joinToString(", ") { cell -> cell.joinToString("") { it.text }.trim() } }
    is ReplyPiece.Part -> if (part.type == "map") "Map: " + part.rows.joinToString(", ") { it.title } else part.rows.joinToString("\n") { it.title }
    else -> said
}
/** Photos and questions can't be held. */
internal val ReplyPiece.holds: Boolean get() = this !is ReplyPiece.Part || part.type != "photos" && part.type != "choices"

private enum class PieceKind { Paragraph, Heading, Rich, Quote }

private fun kindOf(block: MdBlock) = when (block) {
    is MdBlock.Heading -> PieceKind.Heading
    is MdBlock.ListBlock, is MdBlock.Code -> PieceKind.Rich
    is MdBlock.Quote -> PieceKind.Quote
    is MdBlock.Table -> PieceKind.Rich
    is MdBlock.Paragraph, MdBlock.Rule -> if (tableRows(block)) PieceKind.Rich else PieceKind.Paragraph
}

/** Code that stands in a bubble of its own; an interactive block and a component that can't be read aren't it. */
private fun ownCode(block: MdBlock) = block is MdBlock.Code && block.language != "moss-bot" && block.language != "openui-lang"

/** A list cut at the code in its items: the words above it, the code, and the list going on with its numbers. An item's own words after
 *  its code lead what comes next. Code an item begins with stays beside its number. */
private fun cutAtCode(list: MdBlock.ListBlock): List<MdBlock> {
    if (list.items.none { item -> item.drop(1).any(::ownCode) }) return listOf(list)
    val out = ArrayList<MdBlock>()
    var items = ArrayList<List<MdBlock>>()
    var start = list.start
    fun flush(next: Int?) { if (items.isNotEmpty()) out.add(MdBlock.ListBlock(start, items)); items = ArrayList(); start = next }
    list.items.forEachIndexed { n, item ->
        var from = 0
        item.forEachIndexed { i, block ->
            if (i > 0 && ownCode(block)) {
                if (from == 0) items.add(item.subList(0, i)) else out.addAll(item.subList(from, i))
                flush(list.start?.let { it + n + 1 })
                out.add(block)
                from = i + 1
            }
        }
        if (from == 0) items.add(item) else out.addAll(item.subList(from, item.size))
    }
    flush(null)
    return out
}

/** Whether a block stands in the bubble of the block before it. */
private fun joins(before: PieceKind, kind: PieceKind) = before == PieceKind.Heading ||
    kind == PieceKind.Rich && (before == PieceKind.Paragraph || before == PieceKind.Rich) || kind == PieceKind.Quote && before == PieceKind.Quote

/**
 * The reply's pieces in the order it was written, or null when it is one bubble: it reads like someone texting. Every paragraph is a
 * piece of its own; a heading stays with what follows it, a list with the paragraph that introduces it, and a quote whole; a
 * table and code stand on their own, code in a list's item too: the list goes on in the next bubble. A rule between bubbles isn't drawn: the gap is one. A malformed component is words. The desktop's `replyPieces` and the
 * iPhone's `Markdown.pieces` hold the same rules.
 */
internal fun replyPieces(segments: List<MarkdownParser.Segment>, always: Boolean = false): List<ReplyPiece>? {
    val out = ArrayList<ReplyPiece>()
    val run = ArrayList<MdBlock>()
    var drawn: MarkdownParser.Segment? = null
    var before: PieceKind? = null
    fun flush() {
        val visual = drawn
        if (visual != null) out.add(ReplyPiece.Mixed(listOfNotNull(run.takeIf { it.isNotEmpty() }?.let { MarkdownParser.Segment.Words(it.toList()) }, visual)))
        else if (run.isNotEmpty()) out.add(ReplyPiece.Words(run.toList()))
        run.clear(); drawn = null; before = null
    }
    for (segment in segments) {
        if (segment is MarkdownParser.Segment.Visual && !segment.botPart) {
            // An interactive block shares the bubble of the paragraph that introduces it.
            if (before == null || !joins(before!!, PieceKind.Rich)) flush()
            drawn = segment
            flush()
            continue
        }
        val part = (segment as? MarkdownParser.Segment.Visual)?.let { basicPart(it.code) }
        if (part != null) { flush(); out.add(ReplyPiece.Part(part)); continue }
        val blocks = if (segment is MarkdownParser.Segment.Visual) listOf(MdBlock.Code("moss-bot", segment.code)) else MarkdownParser.parse(MarkdownTables.whole((segment as MarkdownParser.Segment.Prose).text), tables = true)
        for (block in blocks.flatMap { if (it is MdBlock.ListBlock) cutAtCode(it) else listOf(it) }) {
            if (block == MdBlock.Rule) { flush(); continue }
            if (block is MdBlock.Table) { flush(); out.add(ReplyPiece.Table(block)); continue }
            if (block is MdBlock.Code && ownCode(block)) { flush(); out.add(ReplyPiece.Code(block)); continue }
            val kind = kindOf(block)
            if (before == null || !joins(before!!, kind)) flush()
            run.add(block)
            before = kind
        }
    }
    flush()
    return out.takeIf { o -> always || o.size > 1 || o.any { it is ReplyPiece.Part || it is ReplyPiece.Table || it is ReplyPiece.Code } }
}

/** How many bubbles and components a message of the bot's stands as. */
internal fun bubblesOf(m: ChatMessage): Int =
    if (m.role != MessageRole.bot || m.markdownOnly) 1 else maxOf(1, replyPieces(MarkdownParser.segments(m.text), always = true)?.size ?: 1)

/** Words that may take the whole column where they need it: a list, code, a rule or a table's rows. */
internal fun wideWords(blocks: List<MdBlock>) = blocks.any { it is MdBlock.ListBlock || it is MdBlock.Code || it == MdBlock.Rule || tableRows(it) }
private fun tableRows(block: MdBlock) = MarkdownParser.plainText(listOf(block)).lineSequence().any { it.trim().startsWith('|') && it.count { ch -> ch == '|' } >= 2 }

@Composable
internal fun BasicReply(part: BasicPart, message: ChatMessage, reply: ReplyInterface, openFile: ((ChatReplyFile) -> Unit)?,
    /** What the person said next: the option of a choice they took. */
    replied: String? = null,
    /** The options' ground and the options themselves while the thinking bubble becomes them. */
    ground: Modifier? = null, options: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val c = MossTheme.colors
    var pending by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    CompositionLocalProvider(LocalCardAccent provides reply.accent, LocalNeutralReply provides neutralReply()) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when (part.type) {
                "choices" -> Choices(part.rows.map { it.title }, replied, !pending && !reply.running && reply.canPress, ground, options) { words ->
                    pending = true
                    scope.launch { try { failed = !reply.send(words) } finally { pending = false } }
                }
                // One whose start is shown right here doesn't stand twice.
                "session" -> { val repeated = LocalRepeatedSessions.current; SessionBlocks(part.rows.filter { message.id to it.session.orEmpty() !in repeated }) }
                "links" -> BlockColumn {
                    part.rows.forEach { item ->
                        LinkBlock(item.title, item.caption ?: item.url?.let { runCatching { java.net.URI(it).host }.getOrNull() }.orEmpty(), enabled = !pending, url = item.url) {
                            if (item.url != null) failed = runCatching { uri.openUri(item.url) }.isFailure
                        }
                    }
                }
                "photos" -> Photos(part.rows, message, openFile)
                "map" -> BasicPlaces(part.rows)
            }
            if (failed) Text(phoneText("That didn’t work. Try again."), style = MossType.footnote, color = c.secondary)
        }
    }
}

/** The person's own bubble, which a choice under a bot's message matches in size. */
internal object BubbleSize {
    val horizontal = 16.dp
    val vertical = 13.dp
}
/** A bot's choice stands on a bubble's ground; its options are this far inside it and round with it. */
private val choiceInset = 6.dp
internal val choiceShape = RoundedCornerShape(BUBBLE_RADIUS - choiceInset)
/** How much of the bubble's text colour an option's ground takes, one that is pressed or was taken, and the words of one that can't be pressed now. */
internal const val CHOICE_FILL = 0.08f
internal const val CHOICE_TAKEN = 0.18f
internal const val CHOICE_WAITS = 0.75f

/** The options of a choice in one bubble, one under the other and all as wide as the widest. [taken]: the one the person took. */
@Composable
internal fun Choices(options: List<String>, taken: String?, enabled: Boolean, ground: Modifier? = null, inside: Modifier = Modifier, onPick: (String) -> Unit) {
    val c = MossTheme.colors
    BoxWithConstraints {
        Column(Modifier.widthIn(max = ReplyStyle.Bubbles.proseWidth(maxWidth + 44.dp, false)).width(IntrinsicSize.Max)
            .testTag("choices").then(ground ?: Modifier.background(c.botBubble, BUBBLE_SHAPE)).padding(choiceInset).then(inside),
            verticalArrangement = Arrangement.spacedBy(choiceInset)) {
            val marked = options.indexOf(taken)
            options.forEachIndexed { n, words -> Choice(words, enabled, chosen = n == marked) { onPick(words) } }
        }
    }
}

/** An option: a rounded rectangle, a grey a little off the bubble's, its words in the bubble's text colour. Under the finger it is a
 *  clear step greyer; the one the person took stays so, with a check. */
@Composable
internal fun Choice(words: String, enabled: Boolean, chosen: Boolean = false, onClick: () -> Unit) {
    val ink = MossTheme.colors.text
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    Row(Modifier.fillMaxWidth().clip(choiceShape).background(ink.copy(alpha = if (chosen || pressed) CHOICE_TAKEN else CHOICE_FILL))
        .clickable(touch, null, enabled = enabled, role = Role.Button, onClick = onClick)
        .semantics { if (chosen) selected = true }
        .heightIn(min = 44.dp).padding(horizontal = 14.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(words, Modifier.weight(1f), style = MossType.chat, color = if (enabled || chosen) ink else ink.copy(alpha = CHOICE_WAITS))
        if (chosen) Icon(MossIcon.Check.vector, null, Modifier.padding(start = 10.dp).size(18.dp), tint = ink)
    }
}

private val PHOTO_HIGH = 214.dp

/** Photos side by side to swipe through, each a card on a bubble's ground: the photo in its own shape, and its words right under it. */
@Composable
private fun Photos(items: List<BasicItem>, message: ChatMessage, openFile: ((ChatReplyFile) -> Unit)?) {
    val files = message.files
    val c = MossTheme.colors
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val room = maxWidth
        Row(Modifier.horizontalScroll(rememberScrollState()).height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items.forEach { item ->
                val file = files.firstOrNull { it.n == item.file && it.picture }
                val picture = remember(file) { file?.preview?.let { encoded ->
                    runCatching {
                        val data = Base64.decode(encoded, Base64.DEFAULT)
                        BitmapFactory.decodeByteArray(data, 0, data.size)?.asImageBitmap()
                    }.getOrNull()
                } }
                val shape = picture?.let { it.width.toFloat() / it.height.coerceAtLeast(1) } ?: 1f
                val name = item.title.ifEmpty { file?.name ?: phoneText("Photo") }
                Column(Modifier.width((PHOTO_HIGH * shape).coerceIn(140.dp, room * 0.88f)).fillMaxHeight().then(if (file == null || picture == null) Modifier else Modifier.zoomPlace(ZoomedFile.place(file.n, message.rowId), BUBBLE_RADIUS)).clip(BUBBLE_SHAPE).background(c.botBubble).bubbleRim()
                    .clickable(enabled = openFile != null && file != null && picture != null, role = Role.Button) { file?.let { openFile?.invoke(it) } }) {
                    if (picture != null) Image(picture, name, Modifier.fillMaxWidth().height(PHOTO_HIGH), contentScale = androidx.compose.ui.layout.ContentScale.Crop)
                    else Box(Modifier.fillMaxWidth().height(PHOTO_HIGH), contentAlignment = Alignment.Center) { Text(phoneText("Photo unavailable"), style = MossType.line, color = c.quiet) }
                    if (item.title.isNotEmpty() || item.caption != null) Column(Modifier.padding(start = BubbleSize.horizontal, end = BubbleSize.horizontal, top = 10.dp, bottom = BubbleSize.vertical), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        if (item.title.isNotEmpty()) Text(item.title, style = MossType.chat, color = c.text)
                        item.caption?.let { Text(it, style = MossType.footnote, color = c.quiet) }
                    }
                }
            }
        }
    }
}
