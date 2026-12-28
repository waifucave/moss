package com.waifucave.moss.phone.ui

import com.waifucave.moss.phone.ui.openui.VisualLibrary
import com.waifucave.moss.phone.ui.openui.VisualLinks
import androidx.compose.foundation.background
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * A reply's Markdown, drawn as the desktop and the iPhone draw it: paragraphs, headings, bulleted and numbered lists
 * (nested), block quotes, fenced code, and bold, italic, strikethrough, code and links inline. The parser is this file's own
 * and pure (no Compose in [MarkdownParser]), so the tests read it directly.
 *
 * HTML is never interpreted: `<b>x</b>` stays those characters. Only http, https and mailto become links; any other target
 * (`javascript:`, `file:`, …) is drawn as its label, as text. Any fenced language is plain code. A fence with no end runs to
 * the end of the text, so a reply mid-stream already reads as code.
 */
sealed interface MdBlock {
    data class Paragraph(val inlines: List<MdInline>) : MdBlock
    data class Heading(val level: Int, val inlines: List<MdInline>) : MdBlock
    data class Quote(val blocks: List<MdBlock>) : MdBlock
    data class Code(val language: String?, val text: String) : MdBlock
    /** `start` is the first number of an ordered list, `null` for a bulleted one. */
    data class ListBlock(val start: Int?, val items: List<List<MdBlock>>) : MdBlock
    data object Rule : MdBlock
    /** A table, its cells by column; [ends] is the writer's own alignment of each. Read only where it is asked for ([MarkdownParser.parse]). */
    data class Table(val head: List<List<MdInline>>, val rows: List<List<List<MdInline>>>, val ends: List<ColumnEnd?>) : MdBlock
}

/** A run of text with its style; `link` is an allowed target (http, https, mailto) or `null`. */
data class MdInline(
    val text: String,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val strike: Boolean = false,
    val code: Boolean = false,
    val link: String? = null,
    /** The run is one formula, as it was written ([Formulas]). */
    val formula: Boolean = false,
)

object MarkdownParser {
    private val ALLOWED = setOf("http", "https", "mailto")

    /** The target if the one link rule (VisualLinks, the desktop's `safeLink`) lets it open, else `null`. The scheme comes back
     *  in lower case, the one form the system opens for every app. */
    fun safeLink(target: String): String? = VisualLinks.safe(target)

    /** Where a link goes, for whoever asks: a web link's host (a port other than the scheme's own after it, any `user@`
     *  before it left out), a mailto's address. */
    fun hostOf(link: String): String {
        VisualLinks.targetOf(link)?.let { return it }
        val scheme = link.substringBefore(':').lowercase()
        val rest = link.substring(scheme.length + 1)
        if (scheme == "mailto") return rest.substringBefore('?')
        val authority = rest.removePrefix("//").takeWhile { it != '/' && it != '\\' && it != '?' && it != '#' }
        return authority.substringAfterLast('@').lowercase()
    }

    /** A reply cut where a top-level `openui-lang` fence sits: the prose around it and each interface block's source. */
    sealed interface Segment {
        data class Prose(val text: String) : Segment
        /** Prose already read: the words before an interactive block in their bubble (`replyPieces`). */
        data class Words(val blocks: List<MdBlock>) : Segment
        data class Visual(val code: String, val botPart: Boolean = false) : Segment
    }

    /**
     * The reply as prose and interface blocks, in order (the desktop's `splitBlocks`). Only a fence of the language
     * `openui-lang` that opens at the top level is a block: one inside another fence, a list item or a quote stays what
     * the Markdown makes of it, a code block. A fence that never closes is prose. One linear pass.
     */
    fun segments(text: String): List<Segment> =
        readPart(ReplyPart.Markdown, text) { split(text) } ?: listOf(Segment.Words(listOf(literal(text))))

    private fun split(text: String): List<Segment> {
        if (!text.contains(VisualLibrary.FENCE_TAG) && !text.contains("moss-bot")) return listOf(Segment.Prose(text))
        val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val out = ArrayList<Segment>()
        val prose = ArrayList<String>()
        fun flush() {
            if (prose.isNotEmpty()) { out.add(Segment.Prose(prose.joinToString("\n"))); prose.clear() }
        }
        var other: Fence? = null
        var listIndent = 0
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val open = other
            if (open != null) {
                prose.add(line)
                val t = line.trim()
                if (t.length >= open.mark.length && t.all { it == open.mark[0] }) other = null
                i++
                continue
            }
            if (line.isNotBlank()) {
                val m = marker(line)
                if (m != null) listIndent = m.contentIndent
                else if (indentOf(line) < listIndent) listIndent = 0
            }
            val fence = fenceOf(line)
            val top = fence != null && listIndent == 0 && marker(line) == null
            if (fence != null && top && (fence.lang == VisualLibrary.FENCE_TAG || fence.lang == "moss-bot")) {
                var close = -1
                var j = i + 1
                while (j < lines.size) {
                    val t = lines[j].trim()
                    if (t.length >= fence.mark.length && t.all { it == fence.mark[0] }) { close = j; break }
                    j++
                }
                if (close > 0) {
                    flush()
                    out.add(Segment.Visual(lines.subList(i + 1, close).joinToString("\n"), fence.lang == "moss-bot"))
                    i = close + 1
                    continue
                }
            }
            if (fence != null) other = fence
            prose.add(line)
            i++
        }
        flush()
        return out
    }

    /** Past this many characters a reply is drawn as plain text. */
    const val MAX_CHARS = 20_000
    /** Past this nesting (quotes, lists, emphasis, link labels) the rest is plain text. */
    const val MAX_DEPTH = 16
    /** How far an unmatched opener looks for its closer. */
    private const val WINDOW = 2_000

    /** The text of the blocks as it reads once drawn. [spoken]: what a screen reader says, a formula by what it means. */
    fun plainText(blocks: List<MdBlock>, spoken: Boolean = false): String = blocks.joinToString("\n") { b ->
        fun words(runs: List<MdInline>) = if (spoken) Formulas.said(runs) else runs.joinToString("") { it.text }
        when (b) {
            is MdBlock.Paragraph -> words(b.inlines)
            is MdBlock.Heading -> words(b.inlines)
            is MdBlock.Quote -> plainText(b.blocks, spoken)
            is MdBlock.Code -> b.text
            is MdBlock.ListBlock -> b.items.mapIndexed { n, item -> (b.start?.let { "${it + n}." } ?: "\u2022") + " " + plainText(item, spoken) }.joinToString("\n")
            MdBlock.Rule -> ""
            is MdBlock.Table -> (listOf(b.head) + b.rows).joinToString("\n") { row -> row.joinToString(" ") { words(it) } }
        }
    }

    /** A fence line: its run (3 or more of the same mark), its language word, or `null`. */
    private class Fence(val mark: String, val lang: String?)

    private fun fenceOf(line: String): Fence? {
        if (indentOf(line) > 3) return null
        val t = line.trim()
        val c = t.firstOrNull() ?: return null
        if (c != '`' && c != '~') return null
        var n = 0
        while (n < t.length && t[n] == c) n++
        if (n < 3) return null
        val info = t.substring(n).trim()
        if (c == '`' && info.contains('`')) return null
        return Fence(t.substring(0, n), info.takeWhile { !it.isWhitespace() }.ifEmpty { null })
    }

    /** A heading line: its level and its text, or `null`. */
    private fun headingOf(line: String): Pair<Int, String>? {
        if (indentOf(line) > 3) return null
        val t = line.trim()
        var n = 0
        while (n < t.length && t[n] == '#') n++
        if (n !in 1..6) return null
        if (n < t.length && t[n] != ' ' && t[n] != '\t') return null
        var body = t.substring(n).trim()
        // An optional closing run of `#`, set off by a space.
        val end = body.trimEnd('#')
        if (end.length < body.length && (end.isEmpty() || end.last() == ' ' || end.last() == '\t')) body = end.trim()
        return n to body
    }

    private fun isRule(line: String): Boolean {
        if (indentOf(line) > 3) return false
        val t = line.trim()
        val c = t.firstOrNull() ?: return false
        if (c != '-' && c != '*' && c != '_') return false
        var n = 0
        for (ch in t) { if (ch == c) n++ else if (ch != ' ' && ch != '\t') return false }
        return n >= 3
    }
    private val BULLET = Regex("""^( {0,3})([-*+])([ \t]+|$)""")
    private val ORDERED = Regex("""^( {0,3})(\d{1,9})([.)])([ \t]+|$)""")

    /** Table parsing is opt-in for answers and plans. Literal text and other Markdown callers keep their old rules. */
    fun parse(text: String, tables: Boolean = false): List<MdBlock> {
        if (text.isBlank()) return emptyList()
        // Past the cap the reply is text, so a huge one costs one pass and nothing more.
        // Its web addresses stay links: one cheap scan, no Markdown.
        return readPart(ReplyPart.Markdown, text) {
            if (text.length > MAX_CHARS) listOf(MdBlock.Paragraph(bareLinks(text)))
            else blocks(text.replace("\r\n", "\n").replace('\r', '\n').split('\n'), 0, tables)
        } ?: listOf(literal(text))
    }

    /** At most this many bare addresses are linked in a reply past [MAX_CHARS]. */
    private const val MAX_BARE_LINKS = 500

    /** A long reply as plain text with its bare http and https addresses linked (the scan a reply had before Markdown). */
    private fun bareLinks(text: String): List<MdInline> {
        val runs = ArrayList<MdInline>()
        var at = 0
        var n = 0
        for (m in URL.findAll(text)) {
            if (n >= MAX_BARE_LINKS) break
            val link = safeLink(m.value) ?: continue
            if (m.range.first > at) runs.add(MdInline(text.substring(at, m.range.first)))
            runs.add(MdInline(m.value, link = link))
            at = m.range.last + 1
            n++
        }
        if (at < text.length) runs.add(MdInline(text.substring(at)))
        return runs
    }

    private fun indentOf(s: String): Int {
        var n = 0
        for (ch in s) { if (ch == ' ') n++ else if (ch == '\t') n += 4 - n % 4 else break }
        return n
    }

    private fun dedent(s: String, by: Int): String {
        var n = 0; var i = 0
        while (i < s.length && n < by) {
            n += when (s[i]) { ' ' -> 1; '\t' -> 4 - n % 4; else -> break }
            i++
        }
        return s.substring(i)
    }

    private class Marker(val ordered: Boolean, val number: Int, val contentIndent: Int, val rest: String)

    private fun marker(line: String): Marker? {
        BULLET.find(line)?.let { m ->
            val rest = line.substring(m.value.length)
            if (isRule(line)) return null
            return Marker(false, 0, m.groupValues[1].length + 2, rest)
        }
        ORDERED.find(line)?.let { m ->
            val rest = line.substring(m.value.length)
            return Marker(true, m.groupValues[2].toIntOrNull() ?: 0, m.groupValues[1].length + m.groupValues[2].length + 2, rest)
        }
        return null
    }

    private fun startsBlock(line: String): Boolean =
        fenceOf(line) != null || headingOf(line) != null || isRule(line) || line.trimStart().startsWith(">") ||
            marker(line).let { it != null && it.rest.isNotBlank() && (!it.ordered || it.number == 1) }

    private fun blocks(lines: List<String>, depth: Int, tables: Boolean): List<MdBlock> {
        // Too deep: the rest is one paragraph of plain text.
        if (depth >= MAX_DEPTH) {
            val t = lines.joinToString("\n").trim()
            return if (t.isEmpty()) emptyList() else listOf(MdBlock.Paragraph(listOf(MdInline(t))))
        }
        val out = ArrayList<MdBlock>()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) { i++; continue }
            val fence = fenceOf(line)
            if (fence != null) {
                val mark = fence.mark
                val lang = fence.lang
                val body = ArrayList<String>()
                val opener = indentOf(line)
                i++
                while (i < lines.size) {
                    val t = lines[i].trim()
                    if (t.length >= mark.length && t.all { it == mark[0] }) { i++; break }
                    body.add(dedent(lines[i], opener)); i++
                }
                out.add(MdBlock.Code(lang, body.joinToString("\n")))
                continue
            }
            val heading = headingOf(line)
            if (heading != null) {
                out.add(MdBlock.Heading(heading.first, inlines(heading.second, depth)))
                i++; continue
            }
            if (isRule(line)) { out.add(MdBlock.Rule); i++; continue }
            if (line.trimStart().startsWith(">")) {
                val inner = ArrayList<String>()
                while (i < lines.size && lines[i].trimStart().startsWith(">")) {
                    inner.add(lines[i].trimStart().removePrefix(">").removePrefix(" ")); i++
                }
                out.add(MdBlock.Quote(blocks(inner, depth + 1, tables)))
                continue
            }
            val first = marker(line)
            if (first != null) {
                val items = ArrayList<List<MdBlock>>()
                var cur: Marker? = first
                while (cur != null) {
                    val body = arrayListOf(cur.rest)
                    val contentIndent = cur.contentIndent
                    i++
                    var next: Marker? = null
                    while (i < lines.size) {
                        val l = lines[i]
                        if (l.isBlank()) {
                            // A blank line stays in the item only if an indented line follows it.
                            var j = i
                            while (j < lines.size && lines[j].isBlank()) j++
                            if (j < lines.size && indentOf(lines[j]) >= contentIndent) { while (i < j) { body.add(""); i++ }; continue }
                            i = j
                            break
                        }
                        if (indentOf(l) >= contentIndent) { body.add(dedent(l, contentIndent)); i++; continue }
                        val m = marker(l)
                        if (m != null) { if (m.ordered == first.ordered) next = m; break }
                        // A line that continues the item's last paragraph without being indented.
                        if (body.last().isNotBlank() && !startsBlock(l)) { body.add(l.trim()); i++; continue }
                        break
                    }
                    items.add(blocks(body, depth + 1, tables))
                    cur = next
                }
                out.add(MdBlock.ListBlock(if (first.ordered) first.number else null, items))
                continue
            }
            if (tables && MarkdownTables.heads(lines, i)) {
                var end = i + 2
                while (end < lines.size && lines[end].isNotBlank() && !startsBlock(lines[end])) end++
                val table = lines.subList(i, end)
                out.add(readPart(ReplyPart.Table, line) { MarkdownTables.read(table) { inlines(it, depth) } }
                    ?: literal(table.joinToString("\n")))
                i = end
                continue
            }
            val para = arrayListOf(line.trim())
            i++
            while (i < lines.size && lines[i].isNotBlank() && !startsBlock(lines[i]) && !(tables && MarkdownTables.heads(lines, i))) { para.add(lines[i].trim()); i++ }
            out.add(MdBlock.Paragraph(inlines(para.joinToString("\n"), depth)))
        }
        return out
    }

    // Inline.

    private val URL = Regex("""https?://[^\s<>]+[^\s<>.,;:!?)"'*_~\]]""", RegexOption.IGNORE_CASE)

    fun inlines(text: String, depth: Int = 0, formulas: Boolean = true): List<MdInline> =
        readPart(ReplyPart.Markdown, text) { readInlines(text, depth, formulas) } ?: listOf(MdInline(text))

    private fun readInlines(text: String, depth: Int, formulas: Boolean): List<MdInline> {
        val held = if (formulas) Formulas.held(text) else null
        val out = ArrayList<MdInline>()
        inline(held?.first ?: text, MdInline(""), out, depth)
        // Neighbouring runs with the same style are one.
        val merged = ArrayList<MdInline>()
        for (r in out) {
            if (r.text.isEmpty()) continue
            val last = merged.lastOrNull()
            if (last != null && last.copy(text = "") == r.copy(text = "")) merged[merged.size - 1] = last.copy(text = last.text + r.text) else merged.add(r)
        }
        return if (held == null) merged else readPart(ReplyPart.Formula, text) { Formulas.back(merged, held.second) } ?: listOf(MdInline(text))
    }

    private fun isPunct(c: Char) = c in "\\`*_{}[]()#+-.!~<>|\"'&$%/:;=?@^,"

    private fun inline(s: String, style: MdInline, out: MutableList<MdInline>, depth: Int) {
        if (depth >= MAX_DEPTH) { out.add(style.copy(text = s)); return }
        val buf = StringBuilder()
        fun flush() { if (buf.isNotEmpty()) { out.add(style.copy(text = buf.toString())); buf.clear() } }
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '\\' && i + 1 < s.length && isPunct(s[i + 1]) -> { buf.append(s[i + 1]); i += 2 }
                c == '`' -> {
                    var n = 0
                    while (i + n < s.length && s[i + n] == '`') n++
                    val close = findRun(s, '`', n, i + n)
                    if (close < 0) { buf.append(s, i, i + n); i += n } else {
                        flush()
                        var body = s.substring(i + n, close).replace('\n', ' ')
                        if (body.length > 2 && body.startsWith(" ") && body.endsWith(" ") && body.isNotBlank()) body = body.substring(1, body.length - 1)
                        out.add(style.copy(text = body, code = true))
                        i = close + n
                    }
                }
                c == '[' -> {
                    val link = linkAt(s, i)
                    if (link == null) { buf.append(c); i++ } else {
                        flush()
                        val safe = safeLink(link.target)
                        // An unsafe target keeps its label as plain text.
                        val linked = safe != null && style.link == null
                        inline(link.label, if (linked) style.copy(link = safe) else style, out, depth + 1)
                        i = link.end
                    }
                }
                (c == '*' || c == '_') -> {
                    var n = 0
                    while (i + n < s.length && s[i + n] == c) n++
                    val after = s.getOrNull(i + n)
                    val before = s.getOrNull(i - 1)
                    val canOpen = after != null && !after.isWhitespace() && !(c == '_' && before != null && before.isLetterOrDigit())
                    var done = false
                    if (canOpen) {
                        val use = if (n >= 3) 3 else n
                        val close = findClose(s, c, use, i + n)
                        if (close >= 0) {
                            flush()
                            val inner = s.substring(i + n, close)
                            val extra = n - use
                            val st = when (use) {
                                3 -> style.copy(bold = true, italic = true)
                                2 -> style.copy(bold = true)
                                else -> style.copy(italic = true)
                            }
                            if (extra > 0) buf.append(c.toString().repeat(extra))
                            flush()
                            inline(inner, st, out, depth + 1)
                            i = close + use
                            done = true
                        }
                    }
                    if (!done) { buf.append(s, i, i + n); i += n }
                }
                c == '~' && s.startsWith("~~", i) -> {
                    val close = indexOfBounded(s, "~~", i + 3)
                    val after = s.getOrNull(i + 2)
                    if (close < 0 || after == null || after.isWhitespace() || s[close - 1].isWhitespace()) { buf.append("~~"); i += 2 } else {
                        flush(); inline(s.substring(i + 2, close), style.copy(strike = true), out, depth + 1); i = close + 2
                    }
                }
                (c == 'h' || c == 'H') && style.link == null && !style.code && (i == 0 || !s[i - 1].isLetterOrDigit()) -> {
                    val m = URL.matchAt(s, i)
                    if (m == null) { buf.append(c); i++; continue }
                    val link = safeLink(m.value)
                    if (link == null) { buf.append(m.value); i += m.value.length } else {
                        flush()
                        out.add(style.copy(text = m.value, link = link))
                        i += m.value.length
                    }
                }
                else -> { buf.append(c); i++ }
            }
        }
        flush()
    }

    /** The start of the next run of exactly `n` of `ch`, from `from`, or -1. */
    private fun findRun(s: String, ch: Char, n: Int, from: Int): Int {
        var i = from
        val limit = minOf(s.length, from + WINDOW)
        while (i < limit) {
            if (s[i] == ch) {
                var k = 0
                while (i + k < s.length && s[i + k] == ch) k++
                if (k == n) return i
                i += k
            } else i++
        }
        return -1
    }

    /** The closing run of `use` of `ch`: not after whitespace, and (for `_`) not inside a word. Skips code spans. */
    private fun findClose(s: String, ch: Char, use: Int, from: Int): Int {
        var i = from
        val limit = minOf(s.length, from + WINDOW)
        while (i < limit) {
            val c = s[i]
            if (c == '\\') { i += 2; continue }
            if (c == '`') {
                var n = 0
                while (i + n < s.length && s[i + n] == '`') n++
                val end = findRun(s, '`', n, i + n)
                i = if (end < 0) i + n else end + n
                continue
            }
            if (c == ch) {
                var k = 0
                while (i + k < s.length && s[i + k] == ch) k++
                val next = s.getOrNull(i + k)
                if (k == use && i > from && !s[i - 1].isWhitespace() && !(ch == '_' && next != null && next.isLetterOrDigit())) return i
                i += k
                continue
            }
            i++
        }
        return -1
    }

    private fun indexOfBounded(s: String, what: String, from: Int): Int {
        val limit = minOf(s.length - what.length, from + WINDOW)
        var i = from
        while (i <= limit) { if (s.startsWith(what, i)) return i; i++ }
        return -1
    }

    private class LinkAt(val label: String, val target: String, val end: Int)

    private fun linkAt(s: String, start: Int): LinkAt? {
        var depth = 0
        var i = start
        var close = -1
        val limit = minOf(s.length, start + WINDOW)
        while (i < limit) {
            when (s[i]) {
                '\\' -> i++
                '[' -> depth++
                ']' -> { depth--; if (depth == 0) { close = i; break } }
            }
            i++
        }
        if (close < 0 || close + 1 >= s.length || s[close + 1] != '(') return null
        var j = close + 2
        var paren = 1
        val t = StringBuilder()
        while (j < limit) {
            val c = s[j]
            if (c == '\n') return null
            if (c == '(') paren++
            if (c == ')') { paren--; if (paren == 0) break }
            t.append(c); j++
        }
        if (paren != 0) return null
        // `url "title"`: the title is dropped.
        val target = t.toString().trim().substringBefore(' ').trim('<', '>')
        return LinkAt(s.substring(start + 1, close), target, j + 1)
    }
}

/** The iPhone's quiet grey: a command inside a sentence in MOSS Code. */
internal fun quietGrey(dark: Boolean) = if (dark) androidx.compose.ui.graphics.Color(0xFFADADAD) else androidx.compose.ui.graphics.Color(0xFF5C5C5C)

/** The runs as one string: styled, links through [LinkAnnotation] in the text colour, underlined (as on the desktop). */
@Composable
fun markdownText(runs: List<MdInline>, codeBackground: androidx.compose.ui.graphics.Color = MossTheme.colors.code,
                 link: androidx.compose.ui.graphics.Color = MossTheme.colors.link, underline: Boolean = true,
                 quietCode: androidx.compose.ui.graphics.Color? = null,
                 /** The text it goes into draws the known sites' signs ([LinkedWords]); else their names stand alone. */ signs: Boolean = false,
                 /** A bare address of a known site is said by its name; MOSS Code's answers keep the address, as on the iPhone. */ sites: Boolean = true): AnnotatedString {
    return readPart(ReplyPart.Markdown, runs.firstOrNull()?.text) { buildAnnotatedString {
        for (r in runs) {
            if (r.formula) { with(Formulas) { formula(r.text) }; continue }
            val style = SpanStyle(
                fontWeight = if (r.bold) FontWeight.Bold else null,
                fontStyle = if (r.italic) FontStyle.Italic else null,
                textDecoration = if (r.strike) TextDecoration.LineThrough else null,
                fontFamily = if (r.code) FontFamily.Monospace else null,
                // In MOSS Code a command inside a sentence is quiet letters of the text's own size, with no ground.
                color = if (r.code) quietCode ?: androidx.compose.ui.graphics.Color.Unspecified else androidx.compose.ui.graphics.Color.Unspecified,
                background = if (r.code && quietCode == null) codeBackground else androidx.compose.ui.graphics.Color.Unspecified,
                fontSize = if (r.code && quietCode == null) 14.sp else androidx.compose.ui.unit.TextUnit.Unspecified,
            )
            val target = r.link
            if (target != null) {
                pushLink(LinkAnnotation.Url(target, TextLinkStyles(style.merge(SpanStyle(color = link, textDecoration = if (underline) TextDecoration.Underline else null)))))
                val known = if (sites && KnownSite.bare(r.text, target)) KnownSite.of(target) else null
                if (known == null) append(r.text) else {
                    if (signs) { appendInlineContent("site-" + known.site.name, known.site.name); append("\u00A0") }
                    append(known.name)
                }
                pop()
            } else {
                withStyle(style) { append(r.text) }
            }
        }
    } } ?: AnnotatedString(runs.joinToString("") { it.text })
}

/** A reply's Markdown, drawn block by block. Colours come from [MossTheme]. */
@Composable
fun MarkdownText(text: String, modifier: Modifier = Modifier, speaker: String? = null, tables: Boolean = false, across: Boolean = false,
                 bubble: Boolean = tables) =
    MarkdownBlocks(androidx.compose.runtime.remember(text, tables, across) {
        val source = if (tables && text.length <= MarkdownParser.MAX_CHARS) MarkdownTables.whole(text) else text
        MarkdownParser.parse(source, tables = tables || across)
    }, modifier, speaker, bubble = bubble, across = across)

@Composable
internal fun MarkdownBlocks(blocks: List<MdBlock>, modifier: Modifier = Modifier, speaker: String? = null, /** In a bot's bubble: a heading is as large as the words. */ bubble: Boolean = false,
                            /** Across the page in MOSS Code: the blocks keep the room of [AnswerRhythm]. */ across: Boolean = false) {
    // A screen reader says the reply as it reads once drawn, not the Markdown marks. Where there is a heading it is one there too, so the
    // blocks are read one by one, the first led by who says it.
    val headed = bubble && blocks.any { it is MdBlock.Heading }
    val said = if (speaker == null || headed || MarkdownTables.holds(blocks)) modifier else modifier.semantics(mergeDescendants = true) {
        contentDescription = "$speaker: ${MarkdownParser.plainText(blocks, spoken = true)}"
    }
    Column(said, verticalArrangement = Arrangement.spacedBy(if (across) 0.dp else 8.dp)) {
        blocks.forEachIndexed { n, block ->
            if (across) Box(Modifier.padding(top = if (n == 0) 0.dp else AnswerRhythm.gap(blocks[n - 1], block).dp)) { MarkdownBlockView(block, across = true) }
            else if (!headed || block is MdBlock.Table) MarkdownBlockView(block, bubble)
            else Box(Modifier.semantics(mergeDescendants = true) {
                contentDescription = (if (n == 0 && speaker != null) "$speaker: " else "") + MarkdownParser.plainText(listOf(block), spoken = true)
                if (block is MdBlock.Heading) heading()
            }) { MarkdownBlockView(block, true) }
        }
    }
}

/** The room above each block of an answer drawn across the page in MOSS Code (the iPhone's numbers): words stand well apart, a heading
 * holds on to what it opens, the points of a list stay together. */
internal object AnswerRhythm {
    const val WORDS = 29
    const val HEADING = 26
    const val OPENED = 14
    const val POINT = 7

    fun gap(a: MdBlock, b: MdBlock): Int = when {
        b is MdBlock.Heading -> if (a is MdBlock.Heading) OPENED else HEADING
        b is MdBlock.Paragraph && (a is MdBlock.Paragraph || a is MdBlock.ListBlock) -> WORDS
        else -> OPENED
    }
}

/** The person's own colour for words to press on the page: darker in light and lighter in dark as far as it takes to read there. */
@Composable
internal fun codeLink(): androidx.compose.ui.graphics.Color {
    val c = MossTheme.colors
    val seam = codeAccent()
    return androidx.compose.runtime.remember(seam, c.dark) { readableOn(seam, c.background, c.text) }
}

/** `colour` moved towards `end` until it stands 4.5 to 1 against `ground`. */
internal fun readableOn(colour: androidx.compose.ui.graphics.Color, ground: androidx.compose.ui.graphics.Color, end: androidx.compose.ui.graphics.Color): androidx.compose.ui.graphics.Color {
    for (step in 0..20) {
        val mixed = androidx.compose.ui.graphics.lerp(colour, end, step / 20f)
        val a = mixed.luminance()
        val b = ground.luminance()
        if ((maxOf(a, b) + 0.05f) / (minOf(a, b) + 0.05f) >= 4.5f) return mixed
    }
    return end
}

@Composable
internal fun MarkdownBlockView(block: MdBlock, bubble: Boolean = false, across: Boolean = false) {
    val c = MossTheme.colors
    val words = if (bubble) MossType.chat else MossType.body
    when (block) {
        is MdBlock.Paragraph -> if (across) {
            val style = MossType.body.copy(color = c.text, lineHeight = 24.sp)
            FormulaWords(markdownText(block.inlines, link = codeLink(), underline = false, quietCode = quietGrey(c.dark), sites = false), style, share = .84f, centred = true) { words, own, pictures ->
                Text(words, own, style = style, inlineContent = pictures)
            }
        }
            else LinkedWords(markdownText(block.inlines, signs = true), style = words.copy(color = c.text), hugs = bubble)
        // In a bubble a heading doesn't shout: the words' own size, bold, whatever its level.
        is MdBlock.Heading -> if (bubble) LinkedWords(markdownText(block.inlines, signs = true), style = words.copy(color = c.text, fontWeight = FontWeight.Bold), hugs = true) else {
            val size = when (block.level) { 1 -> 22.sp; 2 -> 20.sp; 3 -> 18.sp; else -> 16.sp }
            LinkedWords(markdownText(block.inlines, signs = !across, sites = !across), style = MossType.body.copy(color = c.text, fontSize = size, lineHeight = size * 1.25f, fontWeight = FontWeight.SemiBold))
        }
        is MdBlock.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
            Box(Modifier.width(3.dp).fillMaxHeight().background(c.tertiary, RoundedCornerShape(2.dp)))
            Spacer(Modifier.width(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { block.blocks.forEach { MarkdownBlockView(it, bubble, across) } }
        }
        is MdBlock.Code -> Box(Modifier.fillMaxWidth().background(c.code, RoundedCornerShape(10.dp)).horizontalScroll(rememberScrollState()).padding(10.dp)) {
            val look = LocalCodeAppearance.current
            val drawn = androidx.compose.runtime.remember(block, c.dark, c.secondary, look) {
                if (look == null) AnnotatedString(block.text) else CodeColours.coloured(block.text, block.language, c.dark, c.secondary, look.theme)
            }
            Text(drawn, style = MossType.footnote.copy(fontFamily = look?.font ?: FontFamily.Monospace, color = c.text, fontSize = 13.sp), softWrap = false)
        }
        is MdBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(if (across) AnswerRhythm.POINT.dp else 4.dp)) {
            block.items.forEachIndexed { n, item ->
                // Beside a formula taller than the letters the mark stands on the words' own line.
                val tall = (item.firstOrNull() as? MdBlock.Paragraph)?.inlines?.any { it.formula } == true
                if (across) Row {
                    // Numbers end where the column does; a point's own disc stands in it, as high as the middle of a capital.
                    val unit = with(androidx.compose.ui.platform.LocalDensity.current) { 1.sp.toDp() }
                    val number = block.start?.let { "${it + n}." }
                    if (number != null) Text(number, style = MossType.body.copy(color = c.text, lineHeight = 24.sp, textAlign = androidx.compose.ui.text.style.TextAlign.End), modifier = Modifier.widthIn(min = unit * 21).then(if (tall) Modifier.alignBy(FirstBaseline) else Modifier))
                    else Box(Modifier.width(unit * 21).height(unit * 19).then(if (tall) Modifier.alignBy { it.measuredHeight * 17 / 19 } else Modifier), contentAlignment = androidx.compose.ui.Alignment.Center) {
                        Box(Modifier.size(unit * 7).background(c.text, androidx.compose.foundation.shape.CircleShape))
                    }
                    Spacer(Modifier.width(8.dp))
                    Column(Modifier.weight(1f, fill = false).then(if (tall) Modifier.alignBy(FirstBaseline) else Modifier), verticalArrangement = Arrangement.spacedBy(AnswerRhythm.POINT.dp)) { item.forEach { MarkdownBlockView(it, bubble, true) } }
                } else Row {
                    val bullet = block.start?.let { "${it + n}." } ?: "\u2022"
                    Text(bullet, style = words.copy(color = if (bubble) c.quiet else c.secondary), modifier = Modifier.widthIn(min = 22.dp).padding(end = 6.dp).then(if (tall) Modifier.alignBy(FirstBaseline) else Modifier))
                    Column(Modifier.weight(1f, fill = false).then(if (tall) Modifier.alignBy(FirstBaseline) else Modifier), verticalArrangement = Arrangement.spacedBy(4.dp)) { item.forEach { MarkdownBlockView(it, bubble) } }
                }
            }
        }
        MdBlock.Rule -> HorizontalDivider(color = c.stroke)
        is MdBlock.Table -> if (across || LocalCodePlan.current) CodeTable(block) else BotTable(tableWords(block))
    }
}
