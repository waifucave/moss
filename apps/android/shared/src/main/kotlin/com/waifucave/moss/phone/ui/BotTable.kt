package com.waifucave.moss.phone.ui

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.AlignmentLine
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.text
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.ceil

/** A table's words as they are drawn, and the writer's own alignment of its columns. */
internal class TableWords(val head: List<AnnotatedString>, val rows: List<List<AnnotatedString>>, own: List<ColumnEnd?>) {
    fun plain() = (listOf(head) + rows).joinToString("\n") { row -> row.joinToString(" | ") { it.text } }
    val ends = MarkdownTables.ends(rows.map { row -> row.map { it.text } }, own)
    val spokenHeading get() = phoneText("Table: ") + head.joinToString(", ") { Formulas.said(it) }
    /** A row as it is read out: what it is about, then each cell after its head. */
    fun said(row: List<AnnotatedString>): String = row.mapIndexedNotNull { i, cell ->
        val name = head.getOrNull(i)?.let(Formulas::said).orEmpty()
        val said = Formulas.said(cell)
        if (said.isBlank()) null else if (name.isEmpty()) said else "$name: $said"
    }.joinToString(". ")
}

@Composable
internal fun tableWords(table: MdBlock.Table) = TableWords(table.head.map { markdownText(it) }, table.rows.map { row -> row.map { markdownText(it) } }, table.ends)

/** A bot's table in a bubble of its own: the bubble's ground, with the table to its edges. */
@Composable
internal fun TableBubble(table: MdBlock.Table, /** The ground, and the table on it, while the thinking bubble becomes them. */ ground: Modifier? = null, comes: Modifier = Modifier) {
    val c = MossTheme.colors
    val kept = remember { KeptHeads() }
    Box(Modifier.testTag("table").keepsHeads(kept, grows = ground != null).then(ground ?: Modifier.background(c.botBubble, BUBBLE_SHAPE))) { Box(comes) { BotTable(tableWords(table), BubbleSize.horizontal, kept) } }
}

/** A plan scrolls in its own viewport. A transcript uses the measured conversation header. */
internal val LocalPlanTop = compositionLocalOf<Float?> { null }
internal val LocalCodePlan = compositionLocalOf { false }

@Composable
internal fun PlanText(text: String) {
    // The plan keeps its compact paragraph and heading sizes.
    CompositionLocalProvider(LocalCodePlan provides true) { MarkdownText(text, tables = true, bubble = true) }
}

/** The same cells and measuring rules on the Code page, with the desktop's square rim and raised header. */
@Composable
internal fun CodeTable(table: MdBlock.Table) {
    val c = MossTheme.colors
    val kept = remember { KeptHeads() }
    val words = tableWords(table)
    val frame = if (largeText()) Modifier.border(1.dp, c.stroke).semantics {
        if (words.rows.isNotEmpty()) { contentDescription = words.spokenHeading; heading() }
    } else Modifier.keepsHeads(kept, grows = false, code = true)
    Box(Modifier.testTag("code-table").then(frame).background(c.background)) {
        BotTable(words, edge = 10.dp, kept = kept, code = true)
    }
}

/** A long table that is scrolled past keeps its heads under the bot's name, and its ground's top edge with them. */
internal class KeptHeads {
    var top by mutableFloatStateOf(0f)
    var limit by mutableFloatStateOf(0f)
    var height by mutableIntStateOf(0)
    var heads by mutableIntStateOf(0)
    /** How far the heads stand under the table's own top. */
    val down: Float get() = (limit - top).coerceIn(0f, (height - heads).coerceAtLeast(0).toFloat())
}

@Composable
private fun Modifier.keepsHeads(kept: KeptHeads, grows: Boolean, code: Boolean = false): Modifier {
    val rim = if (code) MossTheme.colors.stroke else rimColour()
    val limit = LocalPlanTop.current ?: (WindowInsets.systemBars.getTop(LocalDensity.current) + with(LocalDensity.current) { LocalTableTopHeight.current.toPx() })
    SideEffect { kept.limit = limit }
    return onGloballyPositioned { kept.top = it.positionInRoot().y }.drawWithContent {
        val down = kept.down
        val stands = Path().apply { addRoundRect(RoundRect(0f, down, size.width, size.height, CornerRadius(if (code) 0f else BUBBLE_RADIUS.toPx()))) }
        clipPath(stands) { this@drawWithContent.drawContent() }
        // The rim goes round the ground as it stands now; one that is still growing wears its own (`becomes`).
        if (!grows || down > 0f) drawRim(stands, rim)
    }
}

internal fun tableBaselineOffsets(baselines: List<Int>): List<Int> {
    val lowest = baselines.maxOrNull() ?: return emptyList()
    return baselines.map { if (it == AlignmentLine.Unspecified) 0 else lowest - it }
}

private val GAP = 10.dp
/** What the room between columns may be so that the edge of a wide table cuts one (`MarkdownTables.gap`). */
private val GAPS = listOf(10, 9, 11, 8, 12, 7, 13, 14, 15)
private val HEAD = TextStyle(fontSize = MossType.footnote.fontSize, lineHeight = MossType.footnote.lineHeight, fontWeight = FontWeight.SemiBold)
private val CELL = TextStyle(fontSize = MossType.line.fontSize, lineHeight = MossType.line.lineHeight, fontFeatureSettings = "tnum")
private val NAME = CELL.copy(fontWeight = FontWeight.Medium)
/** How much of the text's colour a head has. */
internal const val TABLE_HEAD = .68f

/**
 * A table: columns as wide as what is in them, a line between rows and no grid. Wider than its room it moves sideways by itself: the
 * first column, which says what a row is about, stays, and the far edge fades while there is more. At the largest text sizes there
 * is no room for columns: each row is a list of its own, a head beside every value.
 */
@Composable
internal fun BotTable(table: TableWords, edge: Dp = 0.dp, kept: KeptHeads? = null, code: Boolean = false) {
    var failed by remember(table.head, table.rows) { mutableStateOf(false) }
    if (failed) {
        PlainReply(table.plain(), bubble = !code)
        return
    }
    if (largeText()) return TableAsLists(table, edge)
    val c = MossTheme.colors
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer(0)
    val scroll = rememberScrollState()
    val columns = maxOf(table.head.size, table.rows.maxOfOrNull { it.size } ?: 0)
    if (columns == 0) return
    val empty = AnnotatedString("")
    fun styleOf(row: Int, column: Int) = if (row < 0) HEAD else if (column == 0) NAME else CELL
    fun cell(row: Int, column: Int) = (if (row < 0) table.head else table.rows[row]).getOrElse(column) { empty }
    val rows = (if (table.head.isEmpty()) 0 else -1) until table.rows.size
    val headInk = if (code) c.text else c.text.copy(alpha = TABLE_HEAD)
    val headPictures = formulaPictures(table.head, HEAD, headInk)
    val cellPictures = formulaPictures(table.rows.flatten(), CELL, c.text)
    fun pictures(row: Int) = if (row < 0) headPictures else cellPictures
    val sizes = remember(table.head, table.rows, density, headPictures, cellPictures) {
        readPart(ReplyPart.Table, table.head.firstOrNull()?.text) {
            fun wide(words: AnnotatedString, style: TextStyle) = if (words.isEmpty()) 0f else ceil(measurer.measure(words, style, softWrap = false,
                placeholders = (if (style == HEAD) headPictures else cellPictures).rooms(words)).size.width.toFloat()) + 1
            val natural = List(columns) { col -> rows.maxOf { wide(cell(it, col), styleOf(it, col)) } }
            val word = List(columns) { col -> rows.maxOf { row -> wordsOf(cell(row, col)).maxOfOrNull { wide(it, styleOf(row, col)) } ?: 0f } }
            natural to word
        }
    }
    if (sizes == null) {
        PlainReply(table.plain(), bubble = !code)
        return
    }
    val letter = with(density) { CELL.fontSize.toPx() } * .54f
    // A column that holds a formula wider than words ever make it keeps all of it in sight.
    val whole = List(columns) { col -> rows.any { row -> Formulas.marks(cell(row, col)).any { m -> (pictures(row)[m.item]?.size?.widthPx ?: 0f) > letter * 11 } } }
    var room by remember { mutableIntStateOf(0) }
    val lines = remember { ArrayList<Float>() }
    val uri = LocalUriHandler.current
    val ground = if (code) c.background else c.botBubble
    val raised = if (code) c.softButton else ground
    val divisions = remember { ArrayList<Float>() }
    val ink = c.text
    Layout(
        modifier = Modifier
            .replyDrawing(ReplyPart.Table, table.head.firstOrNull()?.text.orEmpty()) { failed = true }
            .layout { measurable, bounds ->
                room = bounds.maxWidth
                val child = measurable.measure(bounds)
                layout(child.width, child.height) { child.place(0, 0) }
            }
            .fadesAtTheEnd(scroll, ink)
            .then(if (!code) Modifier else Modifier.drawWithContent {
                drawContent()
                // The first separator stays with the first column. The others slide behind it.
                val first = divisions.firstOrNull() ?: return@drawWithContent
                for ((i, right) in divisions.withIndex()) {
                    val x = if (i == 0) first else right - scroll.value
                    if (x >= first && x < size.width) drawLine(c.stroke, Offset(x, 0f), Offset(x, size.height), 1.dp.toPx())
                }
            })
            .horizontalScroll(scroll, enabled = scroll.maxValue > 0),
        content = {
            // A row is read whole, each value after its head; its links are there to open.
            for (row in rows) Box(Modifier.testTag(if (row < 0) "table-heads" else "table-row").clearAndSetSemantics {
                if (row < 0) { contentDescription = table.spokenHeading; heading() }
                else {
                    contentDescription = table.said(table.rows[row])
                    val links = table.rows[row].flatMap { words -> words.getLinkAnnotations(0, words.length).mapNotNull { (it.item as? LinkAnnotation.Url)?.url } }
                    if (links.isNotEmpty()) customActions = links.map { url -> CustomAccessibilityAction(phoneText("Open {0}", MarkdownParser.hostOf(url))) { uri.openUri(url); true } }
                }
            })
            for (row in rows) for (col in 0 until columns) Text(cell(row, col), Modifier.clearAndSetSemantics { text = cell(row, col); hideFromAccessibility() }, style = styleOf(row, col), inlineContent = pictures(row).inline(),
                color = if (row < 0) headInk else ink,
                textAlign = when (if (code && col == 0) ColumnEnd.Start else table.ends.getOrElse(col) { ColumnEnd.Start }) { ColumnEnd.Start -> TextAlign.Start; ColumnEnd.Center -> TextAlign.Center; ColumnEnd.End -> TextAlign.End })
            // The first column's ground, with a soft shade over what goes under it, for its cells and for its head; the lines; the heads' ground.
            fun column(ground: Color) = Modifier.drawBehind {
                val shade = 14.dp.toPx()
                drawRect(ground, size = Size(size.width - shade, size.height))
                val under = (scroll.value / shade).coerceIn(0f, 1f)
                if (under > 0f) drawRect(Brush.horizontalGradient(listOf(ground.copy(alpha = under), ground.copy(alpha = 0f)), size.width - shade, size.width), Offset(size.width - shade, 0f), Size(shade, size.height))
            }
            Box(column(ground))
            Box(column(raised))
            Box(Modifier.drawBehind { for (y in lines) drawLine(ink.copy(alpha = .1f), Offset(0f, y), Offset(size.width, y), 1.dp.toPx()) })
            Box(Modifier.background(raised).drawBehind { drawLine(if (code) c.stroke else ink.copy(alpha = .22f), Offset(0f, size.height), Offset(size.width, size.height), 1.dp.toPx()) })
        },
    ) { measurables, _ ->
        var gap = GAP.roundToPx(); val side = edge.roundToPx(); val shade = 14.dp.roundToPx()
        fun before(col: Int) = if (col == 0) side else gap
        fun after(col: Int) = if (col == columns - 1) side else gap
        val pads = (0 until columns).sumOf { before(it) + after(it) }
        val ends = List(columns) { table.ends.getOrElse(it) { ColumnEnd.Start } }
        val widths = MarkdownTables.widths(sizes.first, sizes.second, ends.mapIndexed { i, end -> end == ColumnEnd.End || whole[i] }, (room - pads - columns).toFloat(), letter, (room - before(0) - after(0)).toFloat(), (gap + side).toFloat()).map { ceil(it).toInt() }
        if (widths.sum() + pads > room) gap = MarkdownTables.gap(widths.map { it.toFloat() }, room.toFloat(), side.toFloat(), GAPS.map { it.dp.roundToPx().toFloat() }, 34.dp.toPx()).toInt()
        val count = rows.count()
        val cells = List(count) { r -> List(columns) { col -> measurables[count + r * columns + col].measure(Constraints.fixedWidth(widths[col])) } }
        val x = IntArray(columns); var at = 0
        for (col in 0 until columns) { x[col] = at + before(col); at += before(col) + widths[col] + after(col) }
        divisions.clear()
        if (code) for (col in 1 until columns) divisions.add((x[col] - before(col)).toFloat())
        val headed = table.head.isNotEmpty()
        // A formula taller than the letters pushes its cell's words down: the others go down with them, so a row stands on one line.
        val drop = rows.mapIndexed { r, row ->
            if ((0 until columns).none { Formulas.marks(cell(row, it)).isNotEmpty() }) null
            else tableBaselineOffsets(cells[r].map { it[FirstBaseline] })
        }
        val high = cells.mapIndexed { r, row ->
            val content = row.withIndex().maxOf { (col, cell) -> cell.height + (drop[r]?.get(col) ?: 0) }
            content + (if (code) 12.dp else if (headed && r == 0) 17.dp else 18.dp).roundToPx()
        }
        val y = IntArray(count); var down = 0
        for (r in 0 until count) { y[r] = down; down += high[r] }
        val heads = if (headed) high[0] else 0
        lines.clear(); for (r in (if (headed) 1 else 0) until count - 1) lines.add((y[r] + high[r]).toFloat())
        kept?.height = down; kept?.heads = heads
        val said = List(count) { measurables[it].measure(Constraints.fixed(at, high[it])) }
        val rest = count + count * columns
        val column = measurables[rest].measure(Constraints.fixed(x[0] + widths[0] + after(0) + shade, down))
        val corner = measurables[rest + 1].measure(Constraints.fixed(x[0] + widths[0] + after(0) + shade, (heads - 1).coerceAtLeast(0)))
        val ruled = measurables[rest + 2].measure(Constraints.fixed(at, down))
        val top = measurables[rest + 3].measure(Constraints.fixed(at, heads))
        layout(at, down) {
            said.forEachIndexed { r, box -> box.place(0, y[r], -1f) }
            if (columns > 1) {
                column.placeWithLayer(0, 0, 1f) { translationX = scroll.value.toFloat() }
                if (headed) corner.placeWithLayer(0, 0, 6f) { translationX = scroll.value.toFloat(); translationY = kept?.down ?: 0f }
            }
            ruled.place(0, 0, 3f)
            if (headed) top.placeWithLayer(0, 0, 4f) { translationY = kept?.down ?: 0f }
            for (r in 0 until count) for (col in 0 until columns) {
                val head = headed && r == 0
                val pinned = col == 0
                // Ordinary headings sit at the foot. A fraction needs the same baseline rule in either row.
                val top0 = y[r] + if (head && drop[r] == null) {
                    high[r] - cells[r][col].height - (if (code) 6.dp else 7.dp).roundToPx()
                } else (if (code) 6.dp else 9.dp).roundToPx() + (drop[r]?.get(col) ?: 0)
                val z = if (head) (if (pinned) 7f else 5f) else if (pinned) 2f else 0f
                cells[r][col].placeWithLayer(x[col], top0, z) {
                    if (pinned) translationX = scroll.value.toFloat()
                    if (head) translationY = kept?.down ?: 0f
                }
            }
        }
    }
}

/** The far edge fades, with a soft shade of [ink], while there is more to see; [both]: the near one too, once it was moved (a table's first column stays there). */
internal fun Modifier.fadesAtTheEnd(scroll: ScrollState, ink: Color?, wide: Dp = 28.dp, both: Boolean = false): Modifier = graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
    drawContent()
    val left = scroll.maxValue - scroll.value
    val fade = wide.toPx()
    if (both && scroll.value > 0) {
        val more = (scroll.value / fade).coerceIn(0f, 1f)
        drawRect(Brush.horizontalGradient(listOf(Color.Black.copy(alpha = 1 - more), Color.Black), 0f, fade), Offset.Zero, Size(fade, size.height), blendMode = BlendMode.DstIn)
    }
    if (left > 0 && scroll.maxValue != Int.MAX_VALUE) {
        val more = (left / fade).coerceIn(0f, 1f)
        val from = Offset(size.width - fade, 0f)
        drawRect(Brush.horizontalGradient(listOf(Color.Black, Color.Black.copy(alpha = 1 - more)), from.x, size.width), from, Size(fade, size.height), blendMode = BlendMode.DstIn)
        if (ink != null) drawRect(Brush.horizontalGradient(listOf(ink.copy(alpha = 0f), ink.copy(alpha = .1f * more)), size.width - fade / 2, size.width), Offset(size.width - fade / 2, 0f), Size(fade / 2, size.height))
    }
}

/** The words of a cell, each with its own look; a line may also end after a hyphen. */
private fun wordsOf(words: AnnotatedString): List<AnnotatedString> = Regex("[^\\s-]+-*|-+").findAll(Formulas.marks(words).fold(words.text) { t, m -> t.replaceRange(m.start, m.end, "x".repeat(m.end - m.start)) }).map { words.subSequence(it.range.first, it.range.last + 1) }.toList()

@Composable
private fun ListWords(words: AnnotatedString, style: TextStyle) = FormulaWords(words, style, share = .7f) { part, own, pictures -> Text(part, own, style = style, inlineContent = pictures) }

@Composable
private fun TableAsLists(table: TableWords, edge: Dp) {
    val ink = MossTheme.colors.text
    Column(Modifier.padding(horizontal = edge, vertical = if (edge > 0.dp) BubbleSize.vertical else 0.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        table.rows.forEachIndexed { n, row ->
            if (n > 0) HorizontalDivider(color = ink.copy(alpha = .16f))
            Column(Modifier.testTag("table-row").clearAndSetSemantics { contentDescription = table.said(row) }, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                row.firstOrNull()?.takeIf { it.isNotEmpty() }?.let { ListWords(it, MossType.body.copy(fontWeight = FontWeight.SemiBold, color = ink)) }
                row.drop(1).forEachIndexed { i, cell ->
                    if (cell.isNotEmpty()) Column {
                        table.head.getOrNull(i + 1)?.let { ListWords(it, HEAD.copy(color = ink.copy(alpha = TABLE_HEAD))) }
                        ListWords(cell, MossType.body.copy(color = ink))
                    }
                }
            }
        }
        // Nothing written under them yet.
        if (table.rows.isEmpty()) {
            val names = buildAnnotatedString {
                table.head.forEachIndexed { index, cell -> if (index > 0) append(", "); append(cell) }
            }
            Box(Modifier.clearAndSetSemantics { contentDescription = table.spokenHeading; heading() }) {
                ListWords(names, HEAD.copy(color = ink.copy(alpha = TABLE_HEAD)))
            }
        }
    }
}
