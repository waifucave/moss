package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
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
}

/** A run of text with its style; `link` is an allowed target (http, https, mailto) or `null`. */
data class MdInline(
    val text: String,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val strike: Boolean = false,
    val code: Boolean = false,
    val link: String? = null,
)

object MarkdownParser {
    private val ALLOWED = setOf("http", "https", "mailto")

    /** The target if its scheme is http, https or mailto, else `null`. */
    fun safeLink(target: String): String? {
        val t = target.trim()
        val scheme = t.substringBefore(':', "").lowercase()
        return t.takeIf { t.contains(':') && scheme in ALLOWED && t.length > scheme.length + 1 && t.none { it.isWhitespace() || it.isISOControl() } }
    }

    private val FENCE = Regex("""^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$""")
    private val HEADING = Regex("""^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$""")
    private val RULE = Regex("""^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$""")
    private val BULLET = Regex("""^( {0,3})([-*+])([ \t]+|$)""")
    private val ORDERED = Regex("""^( {0,3})(\d{1,9})([.)])([ \t]+|$)""")

    fun parse(text: String): List<MdBlock> = blocks(text.replace("\r\n", "\n").replace('\r', '\n').split('\n'))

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
            if (RULE.matches(line)) return null
            return Marker(false, 0, m.groupValues[1].length + 2, rest)
        }
        ORDERED.find(line)?.let { m ->
            val rest = line.substring(m.value.length)
            return Marker(true, m.groupValues[2].toIntOrNull() ?: 0, m.groupValues[1].length + m.groupValues[2].length + 2, rest)
        }
        return null
    }

    private fun startsBlock(line: String): Boolean =
        FENCE.matches(line) || HEADING.matches(line) || RULE.matches(line) || line.trimStart().startsWith(">") ||
            marker(line).let { it != null && it.rest.isNotBlank() && (!it.ordered || it.number == 1) }

    private fun blocks(lines: List<String>): List<MdBlock> {
        val out = ArrayList<MdBlock>()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) { i++; continue }
            val fence = FENCE.find(line)
            if (fence != null) {
                val mark = fence.groupValues[1]
                val lang = fence.groupValues[2].takeIf { it.isNotEmpty() }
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
            val heading = HEADING.find(line)
            if (heading != null) {
                out.add(MdBlock.Heading(heading.groupValues[1].length, inlines(heading.groupValues[2].trim())))
                i++; continue
            }
            if (RULE.matches(line)) { out.add(MdBlock.Rule); i++; continue }
            if (line.trimStart().startsWith(">")) {
                val inner = ArrayList<String>()
                while (i < lines.size && lines[i].trimStart().startsWith(">")) {
                    inner.add(lines[i].trimStart().removePrefix(">").removePrefix(" ")); i++
                }
                out.add(MdBlock.Quote(blocks(inner)))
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
                            break
                        }
                        if (indentOf(l) >= contentIndent) { body.add(dedent(l, contentIndent)); i++; continue }
                        val m = marker(l)
                        if (m != null) { if (m.ordered == first.ordered) next = m; break }
                        // A line that continues the item's last paragraph without being indented.
                        if (body.last().isNotBlank() && !startsBlock(l)) { body.add(l.trim()); i++; continue }
                        break
                    }
                    items.add(blocks(body))
                    cur = next
                }
                out.add(MdBlock.ListBlock(if (first.ordered) first.number else null, items))
                continue
            }
            val para = arrayListOf(line.trim())
            i++
            while (i < lines.size && lines[i].isNotBlank() && !startsBlock(lines[i])) { para.add(lines[i].trim()); i++ }
            out.add(MdBlock.Paragraph(inlines(para.joinToString("\n"))))
        }
        return out
    }

    // Inline.

    private val URL = Regex("""https?://[^\s<>]+[^\s<>.,;:!?)"'*_~\]]""")

    fun inlines(text: String): List<MdInline> {
        val out = ArrayList<MdInline>()
        inline(text, MdInline(""), out)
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

    private fun inline(s: String, style: MdInline, out: MutableList<MdInline>) {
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
                        inline(link.label, if (safe != null && style.link == null) style.copy(link = safe) else style, out)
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
                            inline(inner, st, out)
                            i = close + use
                            done = true
                        }
                    }
                    if (!done) { buf.append(s, i, i + n); i += n }
                }
                c == '~' && s.startsWith("~~", i) -> {
                    val close = s.indexOf("~~", i + 3)
                    val after = s.getOrNull(i + 2)
                    if (close < 0 || after == null || after.isWhitespace() || s[close - 1].isWhitespace()) { buf.append("~~"); i += 2 } else {
                        flush(); inline(s.substring(i + 2, close), style.copy(strike = true), out); i = close + 2
                    }
                }
                (c == 'h') && style.link == null && !style.code && (i == 0 || !s[i - 1].isLetterOrDigit()) && URL.matchAt(s, i) != null -> {
                    val m = URL.matchAt(s, i)!!
                    flush()
                    out.add(style.copy(text = m.value, link = m.value))
                    i += m.value.length
                }
                else -> { buf.append(c); i++ }
            }
        }
        flush()
    }

    /** The start of the next run of exactly `n` of `ch`, from `from`, or -1. */
    private fun findRun(s: String, ch: Char, n: Int, from: Int): Int {
        var i = from
        while (i < s.length) {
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
        while (i < s.length) {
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

    private class LinkAt(val label: String, val target: String, val end: Int)

    private fun linkAt(s: String, start: Int): LinkAt? {
        var depth = 0
        var i = start
        var close = -1
        while (i < s.length) {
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
        while (j < s.length) {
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

/** The runs as one string: styled, links through [LinkAnnotation] in the theme's link colour. */
@Composable
fun markdownText(runs: List<MdInline>, codeBackground: androidx.compose.ui.graphics.Color = MossTheme.colors.code): AnnotatedString {
    val link = MossTheme.colors.link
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
            if (target != null) {
                pushLink(LinkAnnotation.Url(target, TextLinkStyles(style.merge(SpanStyle(color = link)))))
                append(r.text); pop()
            } else {
                withStyle(style) { append(r.text) }
            }
        }
    }
}

/** A reply's Markdown, drawn block by block. Colours come from [MossTheme]. */
@Composable
fun MarkdownText(text: String, modifier: Modifier = Modifier) {
    val blocks = androidx.compose.runtime.remember(text) { MarkdownParser.parse(text) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) { blocks.forEach { MarkdownBlockView(it) } }
}

@Composable
private fun MarkdownBlockView(block: MdBlock) {
    val c = MossTheme.colors
    when (block) {
        is MdBlock.Paragraph -> Text(markdownText(block.inlines), style = MossType.body.copy(color = c.text))
        is MdBlock.Heading -> {
            val size = when (block.level) { 1 -> 22.sp; 2 -> 20.sp; 3 -> 18.sp; else -> 16.sp }
            Text(markdownText(block.inlines), style = MossType.body.copy(color = c.text, fontSize = size, lineHeight = size * 1.25f, fontWeight = FontWeight.SemiBold))
        }
        is MdBlock.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
            Box(Modifier.width(3.dp).fillMaxHeight().background(c.tertiary, RoundedCornerShape(2.dp)))
            Spacer(Modifier.width(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { block.blocks.forEach { MarkdownBlockView(it) } }
        }
        is MdBlock.Code -> Box(Modifier.fillMaxWidth().background(c.code, RoundedCornerShape(10.dp)).horizontalScroll(rememberScrollState()).padding(10.dp)) {
            Text(block.text, style = MossType.footnote.copy(fontFamily = FontFamily.Monospace, color = c.text, fontSize = 13.sp), softWrap = false)
        }
        is MdBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            block.items.forEachIndexed { n, item ->
                Row {
                    val bullet = block.start?.let { "${it + n}." } ?: "\u2022"
                    Text(bullet, style = MossType.body.copy(color = c.secondary), modifier = Modifier.widthIn(min = 22.dp).padding(end = 6.dp))
                    Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(4.dp)) { item.forEach { MarkdownBlockView(it) } }
                }
            }
        }
        MdBlock.Rule -> HorizontalDivider(color = c.stroke)
    }
}
