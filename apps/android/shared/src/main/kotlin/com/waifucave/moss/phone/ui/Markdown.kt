package com.waifucave.moss.phone.ui

import com.waifucave.moss.phone.ui.openui.VisualLibrary
import com.waifucave.moss.phone.ui.openui.VisualLinks
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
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
    /** A note beside a link (its real host), drawn small and muted. */
    val muted: Boolean = false,
)

object MarkdownParser {
    private val ALLOWED = setOf("http", "https", "mailto")

    /** The target if the one link rule (VisualLinks, the desktop's `safeLink`) lets it open, else `null`. The scheme comes back
     *  in lower case, the one form the system opens for every app. */
    fun safeLink(target: String): String? = VisualLinks.safe(target)

    /** Where a link goes, for the note beside it: a web link's host (a port other than the scheme's own after it, any `user@`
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
    fun segments(text: String): List<Segment> {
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

    /** The text of the blocks as it reads once drawn (what a screen reader says). */
    fun plainText(blocks: List<MdBlock>): String = blocks.joinToString("\n") { b ->
        when (b) {
            is MdBlock.Paragraph -> b.inlines.joinToString("") { it.text }
            is MdBlock.Heading -> b.inlines.joinToString("") { it.text }
            is MdBlock.Quote -> plainText(b.blocks)
            is MdBlock.Code -> b.text
            is MdBlock.ListBlock -> b.items.mapIndexed { n, item -> (b.start?.let { "${it + n}." } ?: "\u2022") + " " + plainText(item) }.joinToString("\n")
            MdBlock.Rule -> ""
            is MdBlock.Table -> (listOf(b.head) + b.rows).joinToString("\n") { row -> row.joinToString(" ") { cell -> cell.joinToString("") { it.text } } }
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

    /** [tables]: a bot's answer draws its tables; elsewhere (MOSS Code) their rows stay the lines they are. */
    fun parse(text: String, tables: Boolean = false): List<MdBlock> {
        if (text.isBlank()) return emptyList()
        // Past the cap the reply is text, so a huge one costs one pass and nothing more.
        // Its web addresses stay links: one cheap scan, no Markdown.
        if (text.length > MAX_CHARS) return listOf(MdBlock.Paragraph(bareLinks(text)))
        return blocks(text.replace("\r\n", "\n").replace('\r', '\n').split('\n'), 0, tables)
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
                out.add(MarkdownTables.read(lines.subList(i, end)) { inlines(it, depth) })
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

    fun inlines(text: String, depth: Int = 0): List<MdInline> {
        val out = ArrayList<MdInline>()
        inline(text, MdInline(""), out, depth)
        // Neighbouring runs with the same style are one.
        val merged = ArrayList<MdInline>()
        for (r in out) {
            if (r.text.isEmpty()) continue
            val last = merged.lastOrNull()
            if (last != null && last.copy(text = "") == r.copy(text = "")) merged[merged.size - 1] = last.copy(text = last.text + r.text) else merged.add(r)
        }
        return merged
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
                        if (linked) {
                            val label = link.label.trim().lowercase()
                            val host = hostOf(safe!!)
                            val shown = label == safe.lowercase() || label == host
                            // A link's words may not be where it goes: the real host is drawn beside them.
                            if (host.isNotEmpty() && !shown) out.add(style.copy(text = " ($host)", muted = true))
                        }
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
                (c == 'h' || c == 'H') && style.link == null && !style.code && (i == 0 || !s[i - 1].isLetterOrDigit()) && URL.matchAt(s, i) != null -> {
                    val m = URL.matchAt(s, i)!!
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

/** The runs as one string: styled, links through [LinkAnnotation] in the text colour, underlined (as on the desktop). */
@Composable
fun markdownText(runs: List<MdInline>, codeBackground: androidx.compose.ui.graphics.Color = MossTheme.colors.code,
                 link: androidx.compose.ui.graphics.Color = MossTheme.colors.link): AnnotatedString {
    val muted = MossTheme.colors.secondary
    return buildAnnotatedString {
        for (r in runs) {
            val style = SpanStyle(
                fontWeight = if (r.bold) FontWeight.Bold else null,
                fontStyle = if (r.italic) FontStyle.Italic else null,
                textDecoration = if (r.strike) TextDecoration.LineThrough else null,
                fontFamily = if (r.code) FontFamily.Monospace else null,
                background = if (r.code) codeBackground else androidx.compose.ui.graphics.Color.Unspecified,
                fontSize = if (r.code) 14.sp else androidx.compose.ui.unit.TextUnit.Unspecified,
            )
            val target = r.link
            if (r.muted) {
                withStyle(SpanStyle(color = muted, fontSize = 13.sp)) { append(r.text) }
            } else if (target != null) {
                pushLink(LinkAnnotation.Url(target, TextLinkStyles(style.merge(SpanStyle(color = link, textDecoration = TextDecoration.Underline)))))
                append(r.text); pop()
            } else {
                withStyle(style) { append(r.text) }
            }
        }
    }
}

/** A reply's Markdown, drawn block by block. Colours come from [MossTheme]. */
@Composable
fun MarkdownText(text: String, modifier: Modifier = Modifier, speaker: String? = null, tables: Boolean = false) =
    MarkdownBlocks(androidx.compose.runtime.remember(text, tables) { MarkdownParser.parse(if (tables) MarkdownTables.whole(text) else text, tables) }, modifier, speaker, bubble = tables)

@Composable
internal fun MarkdownBlocks(blocks: List<MdBlock>, modifier: Modifier = Modifier, speaker: String? = null, /** In a bot's bubble: a heading is as large as the words. */ bubble: Boolean = false) {
    // A screen reader says the reply as it reads once drawn, not the Markdown marks. Where there is a heading it is one there too, so the
    // blocks are read one by one, the first led by who says it.
    val headed = bubble && blocks.any { it is MdBlock.Heading }
    val said = if (speaker == null || headed) modifier else modifier.semantics(mergeDescendants = true) {
        contentDescription = "$speaker: ${MarkdownParser.plainText(blocks)}"
    }
    Column(said, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEachIndexed { n, block ->
            if (!headed) MarkdownBlockView(block, bubble)
            else Box(Modifier.semantics(mergeDescendants = true) {
                contentDescription = (if (n == 0 && speaker != null) "$speaker: " else "") + MarkdownParser.plainText(listOf(block))
                if (block is MdBlock.Heading) heading()
            }) { MarkdownBlockView(block, true) }
        }
    }
}

@Composable
internal fun MarkdownBlockView(block: MdBlock, bubble: Boolean = false) {
    val c = MossTheme.colors
    val words = if (bubble) MossType.chat else MossType.body
    when (block) {
        is MdBlock.Paragraph -> Text(markdownText(block.inlines), style = words.copy(color = c.text))
        // In a bubble a heading doesn't shout: the words' own size, bold, whatever its level.
        is MdBlock.Heading -> if (bubble) Text(markdownText(block.inlines), style = words.copy(color = c.text, fontWeight = FontWeight.Bold)) else {
            val size = when (block.level) { 1 -> 22.sp; 2 -> 20.sp; 3 -> 18.sp; else -> 16.sp }
            Text(markdownText(block.inlines), style = MossType.body.copy(color = c.text, fontSize = size, lineHeight = size * 1.25f, fontWeight = FontWeight.SemiBold))
        }
        is MdBlock.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
            Box(Modifier.width(3.dp).fillMaxHeight().background(c.tertiary, RoundedCornerShape(2.dp)))
            Spacer(Modifier.width(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { block.blocks.forEach { MarkdownBlockView(it, bubble) } }
        }
        is MdBlock.Code -> Box(Modifier.fillMaxWidth().background(c.code, RoundedCornerShape(10.dp)).horizontalScroll(rememberScrollState()).padding(10.dp)) {
            Text(block.text, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace, color = c.text, fontSize = 13.sp), softWrap = false)
        }
        is MdBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            block.items.forEachIndexed { n, item ->
                Row {
                    val bullet = block.start?.let { "${it + n}." } ?: "\u2022"
                    Text(bullet, style = words.copy(color = if (bubble) c.quiet else c.secondary), modifier = Modifier.widthIn(min = 22.dp).padding(end = 6.dp))
                    Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(4.dp)) { item.forEach { MarkdownBlockView(it, bubble) } }
                }
            }
        }
        MdBlock.Rule -> HorizontalDivider(color = c.stroke)
        is MdBlock.Table -> BotTable(tableWords(block))
    }
}
