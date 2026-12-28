package com.waifucave.moss.phone.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import com.hrm.latex.parser.LatexParser
import com.hrm.latex.parser.ParseDiagnostic
import com.hrm.latex.parser.visitor.AccessibilityVisitor
import com.hrm.latex.renderer.measure.LatexDimensions
import com.hrm.latex.renderer.measure.rememberLatexMeasurer
import com.hrm.latex.renderer.model.LatexConfig
import com.hrm.latex.renderer.model.LatexTheme
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Where formulas are in a reply: `$…$`, `$$…$$`, `\(…\)` and `\[…\]`. The rules are the desktop's (`math.tsx`) and the iPhone's
 * (`Formulas`); bubble-cases.json (`formulas`) is the table all three are read against. They are found before Markdown takes their
 * backslashes, underscores and stars; code and web addresses keep theirs. A formula's characters stay in the text with a mark on them, so
 * whatever doesn't draw it shows it as typed, and copying gives what was written.
 */
internal object Formulas {
    const val LONGEST = 8192

    /** A character of its own stands for each while Markdown is read (a private plane nobody writes in): this and a second half. */
    private const val FIRST = '\uDB80'
    private const val MOST = 1000

    /** On a line of its own. */
    fun display(source: String) = source.startsWith("$$") || source.startsWith("\\[")
    fun tex(source: String): String {
        val marks = if (display(source) || source.startsWith("\\")) 2 else 1
        return source.substring(marks, source.length - marks)
    }

    /** The formulas of one paragraph, in order. */
    fun find(t: String): List<IntRange> {
        val out = ArrayList<IntRange>()
        // One that is never closed is looked for once.
        val open = HashSet<Char>()
        var i = 0
        while (i < t.length) when (t[i]) {
            '$' -> { val end = formula(t, i, open); if (end > 0) { out.add(i until end); i = end } else i++ }
            '\\' -> { val end = formula(t, i, open); if (end > 0) { out.add(i until end); i = end } else i += 2 }
            '`' -> {
                val run = ticks(t, i)
                var j = i + run
                while (j < t.length) { val n = ticks(t, j); if (n == run) break; j += max(1, n) }
                i = if (j < t.length) j + run else i + run
            }
            ']' -> if (t.getOrNull(i + 1) != '(') i++ else {
                var depth = 0
                var j = i + 1
                while (j < t.length && !t[j].isWhitespace()) {
                    if (t[j] == '(') depth++ else if (t[j] == ')' && --depth == 0) break
                    j++
                }
                i = if (j < t.length) j else i + 2
            }
            'h', 'H' -> if (t.startsWith("https://", i, ignoreCase = true) || t.startsWith("http://", i, ignoreCase = true)) {
                while (i < t.length && !t[i].isWhitespace() && t[i] != '<' && t[i] != '>') i++
            } else i++
            else -> i++
        }
        return out
    }

    private fun ticks(t: String, from: Int): Int { var n = 0; while (from + n < t.length && t[from + n] == '`') n++; return n }
    private fun space(c: Char) = c == ' ' || c == '\t' || c == '\n'

    /** The end of the formula that begins at [start], or -1. */
    private fun formula(t: String, start: Int, open: MutableSet<Char>): Int {
        val next = t.getOrNull(start + 1) ?: return -1
        val slash = t[start] == '\\'
        if (if (slash) next != '(' && next != '[' else space(next)) return -1
        if (slash && next in open) return -1
        val display = if (slash) next == '[' else next == '$'
        var j = start + if (slash || display) 2 else 1
        var length = 0
        var last: Char? = null
        while (true) {
            if (j >= t.length) { if (slash) open.add(next); return -1 }
            val c = t[j]
            if (length > LONGEST || !display && c == '\n') return -1
            if (!slash && c == '$') {
                if (display) { if (t.getOrNull(j + 1) != '$') return -1; j++ }
                j++
                break
            }
            if (c == '\\') {
                val escaped = t.getOrNull(j + 1) ?: return -1
                if (!display && escaped == '\n') return -1
                j += 2
                if (slash && escaped == (if (display) ']' else ')')) break
                length += 2; last = escaped
            } else { length++; last = c; j++ }
        }
        // Money: "$5 and $10".
        if (length == 0) return -1
        if (!slash && !display && (last?.let(::space) == true || t.getOrNull(j) in '0'..'9')) return -1
        return j
    }

    /** A paragraph with a character of its own for each formula, and the formulas; `null` when there are none. */
    fun held(t: String): Pair<String, List<String>>? {
        if ('$' !in t && "\\(" !in t && "\\[" !in t || FIRST in t) return null
        val found = find(t).take(MOST)
        if (found.isEmpty()) return null
        val out = StringBuilder()
        var at = 0
        found.forEachIndexed { n, range ->
            out.append(t, at, range.first).append(FIRST).append('\uDC00' + n)
            at = range.last + 1
        }
        out.append(t, at, t.length)
        return out.toString() to found.map(t::substring)
    }

    /** The formulas where their characters stand: marked, or plain where code or a link holds them. */
    fun back(runs: List<MdInline>, formulas: List<String>): List<MdInline> = runs.flatMap { run ->
        if (FIRST !in run.text) return@flatMap listOf(run)
        val link = run.link?.let { put(it, formulas) }
        if (run.code || link != null) return@flatMap listOf(run.copy(text = put(run.text, formulas), link = link))
        val out = ArrayList<MdInline>()
        var at = 0
        while (at < run.text.length) {
            val next = run.text.indexOf(FIRST, at)
            if (next != at) out.add(run.copy(text = run.text.substring(at, if (next < 0) run.text.length else next)))
            if (next < 0) break
            // In TeX a new line is a space.
            out.add(run.copy(text = formulas[run.text[next + 1] - '\uDC00'].replace('\n', ' '), formula = true))
            at = next + 2
        }
        out
    }
    private fun put(t: String, formulas: List<String>): String = buildString {
        var i = 0
        while (i < t.length) if (t[i] == FIRST && i + 1 < t.length) { append(formulas[t[i + 1] - '\uDC00']); i += 2 } else append(t[i++])
    }

    private val MARK = Regex("""\\[A-Za-z]+|\\.|[^\\]""", RegexOption.DOT_MATCHES_ALL)
    private val HOLDS = setOf("&", "\\\\", "\\color", "\\displaystyle", "\\textstyle", "\\scriptstyle", "\\scriptscriptstyle", "\\over", "\\atop", "\\choose", "\\tag",
        "\\rm", "\\bf", "\\it", "\\sf", "\\tt", "\\cal", "\\tiny", "\\small", "\\normalsize", "\\large", "\\Large", "\\LARGE", "\\huge", "\\Huge")

    /**
     * A formula in the pieces that may each begin a new line: cut before every "=" that stands in no bracket, fraction or table of its own and that
     * goes on from what is before it. The rules are the iPhone's too (bubble-cases.json, `breaks`).
     */
    fun pieces(tex: String): List<String> {
        val marks = MARK.findAll(tex).map { it.value }.toList()
        fun figure(mark: String?) = mark?.singleOrNull() in '0'..'9'
        val out = ArrayList<String>()
        val piece = ArrayList<String>()
        var depth = 0
        // The mark before, and whether another statement has begun since the last sign: its own sign belongs to it.
        var last = ""
        var another = false
        marks.forEachIndexed { i, mark ->
            if (last != "\\left" && last != "\\right") when {
                mark in setOf("{", "(", "[", "\\{", "\\lbrace", "\\left", "\\begin") -> depth++
                mark in setOf("}", ")", "]", "\\}", "\\rbrace", "\\right", "\\end") -> depth = max(0, depth - 1)
                depth > 0 -> {}
                // Rows of its own, and what holds for all that comes after it.
                mark in HOLDS -> return listOf(tex)
                mark == "," -> another = another || !(figure(last) && figure(marks.getOrNull(i + 1)))
                mark in setOf(";", "\\quad", "\\qquad", "\\implies", "\\iff", "\\Rightarrow", "\\Leftrightarrow") -> another = true
                mark == "\\text" -> another = another || marks.getOrNull(i + 1) == "{" && marks.getOrNull(i + 2) == " "
                mark == "=" -> {
                    if (!another && last != "^" && last != "_" && last != "\\not") {
                        val sign = piece.takeLastWhile { it in setOf(":", "<", ">", "=") }
                        repeat(sign.size) { piece.removeAt(piece.lastIndex) }
                        if (piece.any { it.isNotBlank() }) { out.add(piece.joinToString("").trim()); piece.clear() }
                        piece.addAll(sign)
                    }
                    another = false
                }
            }
            piece.add(mark)
            if (mark.isNotBlank()) last = mark
        }
        out.add(piece.joinToString("").trim())
        return if (out.size !in 2..12) listOf(tex) else out
    }

    /** Whether one can be drawn, and what it says when it is read out. */
    class Read(val drawable: Boolean, val said: String)
    private val kept = object : LinkedHashMap<String, Read>(64, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Read>?) = size > 256
    }
    private val PAGES = Regex("""\d{3,}(?:\.\d*)?\s*(?:em|ex|pt|mu|cm|mm|in|bp|pc)|\d{2,}(?:\.\d*)?\s*(?:cm|in|pc)""")

    fun read(source: String): Read = synchronized(kept) { kept[source] } ?:
        (readPart(ReplyPart.Formula, source) { judged(source) } ?: Read(false, source)).also { synchronized(kept) { kept[source] = it } }

    private fun judged(source: String): Read {
        val tex = tex(source)
        // One that asks for a size of pages stays as typed.
        if (tex.isBlank() || PAGES.containsMatchIn(tex)) return Read(false, source)
        val read = LatexParser().parseWithDiagnostics(tex)
        // The renderer draws what it doesn't know in red: here such a formula is as it was typed.
        if (read.diagnostics.any { it.severity == ParseDiagnostic.Severity.ERROR || it.category == ParseDiagnostic.Category.UNKNOWN_COMMAND }) return Read(false, source)
        // A minus is no pause.
        val said = AccessibilityVisitor.describe(read.document).replace(Regex("-(?!th root)"), " minus ").replace(Regex("\\s+"), " ").trim()
        return Read(true, said.ifEmpty { source })
    }

    /** The runs' words as they are said. */
    fun said(runs: List<MdInline>): String = runs.joinToString("") { if (it.formula) read(it.text).said else it.text }

    private const val TAG = "formula"
    /** A formula among the words: drawn where the text has its picture ([formulaPictures]), else as typed. */
    fun AnnotatedString.Builder.formula(source: String) {
        if (!read(source).drawable) { append(source); return }
        pushStringAnnotation(TAG, source)
        appendInlineContent(TAG + source, source)
        pop()
    }
    fun marks(words: AnnotatedString): List<AnnotatedString.Range<String>> = words.getStringAnnotations(TAG, 0, words.length)
    fun id(source: String) = TAG + source
    fun said(words: AnnotatedString): String {
        val marks = marks(words)
        if (marks.isEmpty()) return words.text
        return buildString {
            var at = 0
            for (m in marks) { append(words.text, at, m.start); append(read(m.item).said); at = m.end }
            append(words.text, at, words.length)
        }
    }
}

/** Reads the formulas' fonts as the app opens: without them the first formula would be drawn with others, and again at another size. */
@Composable
internal fun FormulaFonts() { rememberLatexMeasurer() }

/** A formula measured at the size of the words around it, and what draws it. */
internal class FormulaPicture(val size: LatexDimensions, val placeholder: Placeholder, val drawn: @Composable () -> Unit, val inline: InlineTextContent, pieces: () -> BrokenFormula?) {
    /** How it goes on in the next line when it is wider than its room; `null` when it can't. */
    val broken by lazy(LazyThreadSafetyMode.NONE, pieces)
    /** The renderer keeps some room beside a formula. */
    val beside get() = (size.widthPx - size.contentWidthPx) / 2
}

/** The measures of a formula's pieces, and how they stand when it takes more than one line. [space] is between two of them, [letters] the size of the words around it. */
internal class FormulaLines(val widths: List<Float>, val space: Float, val letters: Float) {
    /**
     * Which pieces each line has and how far in the later lines begin, under the first sign where there is room for that; `null` when a piece is
     * wider than the room.
     */
    fun lines(room: Float): Pair<List<IntRange>, Float>? {
        indents@ for (indent in listOf(widths.first() + space, letters, 0f)) {
            val lines = ArrayList<IntRange>()
            var from = 0
            var end = 0f
            for (i in widths.indices) {
                if (i > from && end + space + widths[i] <= room + .5f) { end += space + widths[i]; continue }
                if (i > from) { lines.add(from until i); from = i }
                end = (if (lines.isEmpty()) 0f else indent) + widths[i]
                if (end > room + .5f) continue@indents
            }
            lines.add(from..widths.lastIndex)
            return lines to indent
        }
        return null
    }
}
internal class BrokenFormula(val pieces: List<FormulaPicture>, val measures: FormulaLines)

/** The pictures of the formulas in [words], by their source. */
@Composable
internal fun formulaPictures(words: List<AnnotatedString>, style: TextStyle, ink: Color = style.color): Map<String, FormulaPicture> {
    val sources = remember(words) { words.flatMap { w -> Formulas.marks(w).map { it.item } }.distinct() }
    if (sources.isEmpty()) return emptyMap()
    val density = LocalDensity.current
    val dark = isSystemInDarkTheme()
    // The maths letters are smaller than the phone's at the same size.
    val config = remember(style.fontSize, ink) { LatexConfig(fontSize = style.fontSize * 1.12f, theme = LatexTheme.light(color = ink)) }
    val measurer = rememberLatexMeasurer(config)
    val letters = rememberTextMeasurer(1)
    // The middle of the words' own line, above the line they stand on: a picture is set about it.
    val middle = remember(style, density) {
        val line = letters.measure("x", style.copy(lineHeight = TextUnit.Unspecified))
        line.firstBaseline - line.size.height / 2f
    }
    // Dropping one picture exposes its original inline text, including the delimiters. A new
    // source starts fresh. This also covers a failure in a later measure or draw pass.
    val failed = remember(sources) { mutableStateMapOf<String, Boolean>() }
    val available = remember(sources, measurer, middle, dark) {
        // A piece that fails takes the [whole] formula with it.
        fun picture(source: String, whole: String): FormulaPicture? = readPart(ReplyPart.Formula, whole) {
            val tex = Formulas.tex(source).let { if (Formulas.display(source)) "$$$it$$" else "$$it$" }
            val size = measurer.measure(tex, config, dark) ?: return@readPart null
            val content = measurer.inlineContent(tex, config, dark) ?: return@readPart null
            if (!size.contentWidthPx.toFloat().isFinite() || !size.heightPx.toFloat().isFinite() || !size.baselinePx.toFloat().isFinite() ||
                size.contentWidthPx <= 0f || size.heightPx <= 0f || size.widthPx > 16_000f || size.heightPx > 16_000f) return@readPart null
            // The renderer keeps some room beside a formula; the words' own spaces are enough.
            val beside = ((size.widthPx - size.contentWidthPx) / 2).roundToInt()
            val half = max(size.baselinePx - middle, size.heightPx - size.baselinePx + middle)
            val room = with(density) { Placeholder(ceil(size.contentWidthPx).toSp(), (2 * half).toSp(), PlaceholderVerticalAlign.TextCenter) }
            val drawn: @Composable () -> Unit = {
                Box(Modifier.replyDrawing(ReplyPart.Formula, whole) { failed[whole] = true }) { content.children("") }
            }
            FormulaPicture(size, room, drawn, InlineTextContent(room) {
                Box(Modifier.wrapContentSize(Alignment.TopStart, unbounded = true).offset { IntOffset(-beside, (half + middle - size.baselinePx).roundToInt()) }) { drawn() }
            }) {
                val words = Formulas.tex(source)
                val parts = Formulas.pieces(words).map { source.replaceFirst(words, it) }
                val pieces = if (parts.size < 2) emptyList() else parts.mapNotNull { if (Formulas.read(it).drawable) picture(it, whole) else null }
                if (pieces.isEmpty() || pieces.size != parts.size) null else {
                    val widths = pieces.map { it.size.contentWidthPx }
                    BrokenFormula(pieces, FormulaLines(widths, max(0f, size.contentWidthPx - widths.sum()) / (widths.size - 1), with(density) { style.fontSize.toPx() }))
                }
            }
        }
        sources.mapNotNull { source -> picture(source, source)?.let { source to it } }.toMap()
    }
    return if (failed.isEmpty()) available else available.filterKeys { it !in failed }
}

internal fun Map<String, FormulaPicture>.inline(): Map<String, InlineTextContent> = entries.associate { Formulas.id(it.key) to it.value.inline }
internal fun Map<String, FormulaPicture>.rooms(words: AnnotatedString): List<AnnotatedString.Range<Placeholder>> =
    Formulas.marks(words).mapNotNull { m -> this[m.item]?.let { AnnotatedString.Range(it.placeholder, m.start, m.end) } }

/**
 * Words with the formulas in them drawn. One on a line of its own, and one wider than the line, stands by itself: when it is wider than its
 * room it goes on in the next line before an equals sign, or else moves sideways; the others flow with the words. [text] draws words with the
 * pictures they hold.
 */
@Composable
internal fun FormulaWords(words: AnnotatedString, style: TextStyle, share: Float, centred: Boolean = false, text: @Composable (AnnotatedString, Modifier, Map<String, InlineTextContent>) -> Unit) {
    if (Formulas.marks(words).isEmpty()) return text(words, Modifier, emptyMap())
    val pictures = formulaPictures(listOf(words), style)
    val density = LocalDensity.current
    val room = with(density) { (minOf(LocalConfiguration.current.screenWidthDp, 760) * share).dp.toPx() }
    val inline = remember(pictures) { pictures.inline() }
    val parts = remember(words, pictures, room) {
        val out = ArrayList<Pair<AnnotatedString?, String?>>()
        fun line(from: Int, to: Int) {
            var a = from; var b = to
            while (a < b && words.text[a].isWhitespace()) a++
            while (b > a && words.text[b - 1].isWhitespace()) b--
            if (a < b) out.add(words.subSequence(a, b) to null)
        }
        var at = 0
        for (m in Formulas.marks(words)) {
            val picture = pictures[m.item] ?: continue
            if (!Formulas.display(m.item) && picture.size.widthPx <= room) continue
            line(at, m.start); out.add(null to m.item); at = m.end
        }
        line(at, words.length)
        out
    }
    @Composable fun line(part: AnnotatedString) = text(part, if (Formulas.marks(part).isEmpty()) Modifier else Modifier.semantics { contentDescription = Formulas.said(part) }, inline)
    val single = parts.singleOrNull()?.first
    if (single != null) return line(single)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((part, source) in parts) if (part != null) line(part) else if (source != null) {
            val picture = pictures[source]
            if (picture == null) { line(AnnotatedString(source)); continue }
            Box(if (centred) Modifier.fillMaxWidth() else Modifier, contentAlignment = Alignment.Center) {
                val scroll = rememberScrollState()
                // What it has, before the scrolling gives it as much as it wants.
                val seen = remember { mutableIntStateOf(Int.MAX_VALUE) }
                Box(Modifier.testTag("reply-formula").semantics { contentDescription = Formulas.read(source).said }
                    .layout { formula, limits ->
                        if (limits.hasBoundedWidth) seen.intValue = limits.maxWidth
                        val placed = formula.measure(limits)
                        layout(placed.width, placed.height) { placed.place(0, 0) }
                    }
                    // As wide as the letters are large: it falls on a sign, not only on what is between two. A table's shade would stand in the middle of a bubble.
                    .fadesAtTheEnd(scroll, null, wide = maxOf(28.dp, with(density) { style.fontSize.toDp() }), both = true).horizontalScroll(scroll)) { Lines(picture) { seen.intValue } }
            }
        }
    }
}

/** A formula in one line, or in several where it is wider than [room] and its pieces fit in it. What it says is said around it. */
@Composable
private fun Lines(picture: FormulaPicture, room: () -> Int) {
    val density = LocalDensity.current
    val broken = remember(picture) { picture.broken }
    Layout({
        for (one in listOf(picture) + broken?.pieces.orEmpty())
            Box(with(density) { Modifier.requiredSize(one.size.widthPx.toDp(), one.size.heightPx.toDp()) }) { one.drawn() }
    }, Modifier.clearAndSetSemantics {}) { parts, _ ->
        val stand = broken?.takeIf { picture.size.widthPx > room() + .5f }?.measures?.lines(room() - 2 * picture.beside)
        if (broken == null || stand == null) {
            val whole = parts[0].measure(Constraints())
            return@Layout layout(whole.width, whole.height) { whole.place(0, 0) }
        }
        val (lines, indent) = stand
        val measures = broken.measures
        val pieces = broken.pieces
        val placed = parts.drop(1).map { it.measure(Constraints()) }
        val between = measures.letters * .35f
        val rises = lines.map { line -> line.maxOf { pieces[it].size.baselinePx } }
        val falls = lines.map { line -> line.maxOf { pieces[it].size.heightPx - pieces[it].size.baselinePx } }
        val starts = lines.indices.map { if (it == 0) 0f else indent }
        val widths = lines.mapIndexed { n, line -> starts[n] + line.sumOf { measures.widths[it].toDouble() }.toFloat() + measures.space * (line.count() - 1) }
        layout(ceil(widths.max() + 2 * picture.beside).toInt(), ceil(rises.sum() + falls.sum() + between * (lines.size - 1)).toInt()) {
            var y = 0f
            lines.forEachIndexed { n, line ->
                var x = picture.beside + starts[n]
                for (i in line) {
                    placed[i].place((x - pieces[i].beside).roundToInt(), (y + rises[n] - pieces[i].size.baselinePx).roundToInt())
                    x += measures.widths[i] + measures.space
                }
                y += rises[n] + falls[n] + between
            }
        }
    }
}
