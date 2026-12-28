package com.waifucave.moss.phone.ui

/** Where a column's cells stand. */
enum class ColumnEnd { Start, Center, End }

/**
 * Tables in a bot's answer: reading them, what their columns hold, one that is still being written, and the page a copied answer
 * goes with. Pure; `plugins/moss/plugins/conversation/bubble-cases.json` holds the cases the desktop (`replyTables.ts`) and the
 * iPhone (`BotTable.swift`) read the same way.
 */
object MarkdownTables {
    private val RULE = Regex(":?-+:?")
    private val BAR = Regex("^ {0,3}\\|")
    private val FENCE = Regex("^ {0,3}(?:`{3}|~{3})")
    /** The size of a number, not a head: |x| = 3. */
    private val SIZE = Regex("^\\s*\\|[^|\\s]+\\|\\s*[^|\\s\\w]")
    private const val MONEY = "$€£¥₹"
    private val NUMBER = Regex("^[~≈<>≤≥±+−-]*\\s?[$MONEY]?\\s?[+−-]?\\d[\\d.,:/'’\\s]*(?:[%$MONEY×°]|\\p{L}{1,4})?$")
    private val NOTHING = Regex("(?:[-–—?]|n/?a)?", RegexOption.IGNORE_CASE)

    /** A row's cells as written; a bar after a backslash belongs to its cell. */
    internal fun cells(line: String): List<String> {
        val s = line.trim()
        val out = ArrayList<String>()
        val cell = StringBuilder()
        var i = if (s.startsWith("|")) 1 else 0
        while (i < s.length) {
            if (s[i] == '\\' && i + 1 < s.length && s[i + 1] == '|') { cell.append('|'); i += 2; continue }
            if (s[i] == '|') {
                out.add(cell.toString().trim()); cell.clear()
                if (i == s.length - 1) return out
            } else cell.append(s[i])
            i++
        }
        out.add(cell.toString().trim())
        return out
    }

    private fun isRule(cells: List<String>, count: Int) = cells.size == count && cells.all(RULE::matches)

    /** Whether a table begins at this line: its heads, with the rule of dashes under them. */
    fun heads(lines: List<String>, at: Int): Boolean {
        val rule = lines.getOrNull(at + 1) ?: return false
        if (!(lines[at].contains('|') || rule.contains('|')) || !rule.contains('-')) return false
        return isRule(cells(rule), cells(lines[at]).size)
    }

    /** The table these lines are: every row as long as the heads. */
    fun read(lines: List<String>, words: (String) -> List<MdInline>): MdBlock.Table {
        val heads = cells(lines[0])
        val ends = cells(lines[1]).map { when { it.startsWith(':') && it.endsWith(':') && it.length > 1 -> ColumnEnd.Center; it.endsWith(':') -> ColumnEnd.End; it.startsWith(':') -> ColumnEnd.Start; else -> null } }
        val rows = lines.drop(2).map { line -> cells(line).let { row -> List(heads.size) { words(row.getOrElse(it) { "" }) } } }
        return MdBlock.Table(heads.map(words), rows, ends)
    }

    /** Where each column stands: a column of numbers at the end, so they can be compared; any other as the writer says, else at the
     *  start. The first column says what a row is about, and stays at the start. */
    fun ends(rows: List<List<String>>, own: List<ColumnEnd?>): List<ColumnEnd> = own.mapIndexed { at, end ->
        val column = rows.map { it.getOrElse(at) { "" }.trim() }
        val number = at > 0 && end != ColumnEnd.Center && column.any(NUMBER::matches) && column.all { NUMBER.matches(it) || NOTHING.matches(it) }
        if (number) ColumnEnd.End else end ?: ColumnEnd.Start
    }

    /** Don't resize a running table for every character of its newest row.
     * Keep the original text for Copy. Fences and ordinary prose remain literal. */
    fun writing(text: String): String {
        if ('|' !in text || text.endsWith('\n')) return whole(text)
        val lines = text.split('\n')
        var first = lines.lastIndex
        if (!BAR.containsMatchIn(lines[first])) return text
        while (first > 0 && BAR.containsMatchIn(lines[first - 1])) first--
        if (lines.lastIndex - first >= 2 && heads(lines, first) &&
            lines.take(first).count(FENCE::containsMatchIn) % 2 == 0 &&
            (!lines.last().trimEnd().endsWith('|') || cells(lines.last()).size < cells(lines[first]).size)) {
            return text.substringBeforeLast('\n')
        }
        return whole(text)
    }

    /** The answer with the table it ends in made whole while it is still being written: the heads stand as soon as they come, and
     *  the bars and dashes under them are never seen as words. Any other text as it is. */
    fun whole(text: String): String = readPart(ReplyPart.Table, text) { complete(text) } ?: text

    private fun complete(text: String): String {
        val lines = text.trimEnd().split("\n")
        if (!BAR.containsMatchIn(lines.last()) || Regex("\n[ \t]*\n[ \t]*$").containsMatchIn(text)) return text
        var top = lines.size - 1
        while (top > 0 && BAR.containsMatchIn(lines[top - 1])) top--
        val before = lines.subList(0, top)
        if (before.count(FENCE::containsMatchIn) % 2 == 1) return text
        val own = lines.subList(top, lines.size)
        if (own.size == 1) {
            if (own[0].trim() == "|") return before.joinToString("\n")
            if (SIZE.containsMatchIn(own[0])) return text
        }
        val heads = cells(own[0])
        val rule = own.getOrNull(1)?.let(::cells).orEmpty()
        if (own.size > 2) return if (own.last().trim() == "|") (before + own.dropLast(1)).joinToString("\n") else text
        if (isRule(rule, heads.size)) return text
        if (own.size == 2 && !own[1].all { it.isWhitespace() || it in "|:-" }) return text
        return (before + own[0] + heads.indices.joinToString("|", "|", "|") { rule.getOrNull(it)?.takeIf(RULE::matches) ?: "---" }).joinToString("\n")
    }

    /**
     * How wide the columns are, in pixels, their padding left out: as wide as what is in them where there is [room]; else the columns
     * of words give way, never under their longest word nor so far that a cell becomes a tower of lines; and where that isn't enough
     * the table is wider than the room, with a first column that leaves the others most of it. [natural]: each column on one line;
     * [word]: its longest word; [numbers]: what never wraps; [letter]: a letter's usual width; [view]: what the first column could take
     * of what is seen, and [pad] what the next one keeps free around it.
     */
    fun widths(natural: List<Float>, word: List<Float>, numbers: List<Boolean>, room: Float, letter: Float, view: Float = room, pad: Float = 0f): List<Float> {
        if (natural.sum() <= room) return natural
        fun least(i: Int, letters: Float) = if (numbers[i]) natural[i] else minOf(natural[i], maxOf(minOf(word[i], 24 * letter), letters * letter, minOf(natural[i] / 5, 30 * letter)))
        val low = natural.indices.map { least(it, 12f) }
        val spare = room - low.sum()
        if (spare >= 0) {
            val wish = natural.sum() - low.sum()
            return low.mapIndexed { i, w -> w + spare * (natural[i] - w) / wish }
        }
        // Close to fitting, the widest give way first, never the one that says what a row is about: a few words on two lines are read
        // sooner than what is out of sight.
        val two = natural.indices.map { if (numbers[it]) natural[it] else if (it == 0) low[0] else minOf(low[it], maxOf(minOf(word[it], 24 * letter), natural[it] / 2)) }
        if (two.sum() <= room) {
            fun cut(at: Float) = natural.indices.map { minOf(natural[it], maxOf(two[it], at)) }
            var fits = 0f; var over = natural.max()
            repeat(24) { val at = (fits + over) / 2; if (cut(at).sum() <= room) fits = at else over = at }
            return cut(fits)
        }
        // Beside the first there is always room for a whole column of words.
        val first = minOf(natural[0], maxOf(view * .42f, minOf(word[0], room * .6f)))
        val beside = maxOf(view - first - pad, 12 * letter)
        return natural.indices.map { if (it == 0) first else if (numbers[it]) natural[it] else minOf(least(it, 18f), beside) }
    }

    /** How far the columns of a table wider than its [room] stand apart, so that its edge cuts a column and one sees that there is more:
     *  as near the usual ([gaps]' first) as does it. [edge]: the table's own sides; [seen]: how much of the cut column is to be seen. */
    fun gap(widths: List<Float>, room: Float, edge: Float, gaps: List<Float>, seen: Float): Float = gaps.firstOrNull { gap ->
        var x = edge
        widths.withIndex().any { (i, w) -> val start = x; x += w + 2 * gap; i > 0 && start <= room - seen && start + w > room }
    } ?: gaps.first()

    // The page a copied answer goes with.

    private fun escaped(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private fun line(words: List<MdInline>): String = words.joinToString("") { r ->
        var s = escaped(r.text).replace("\n", "<br>")
        if (r.code) s = "<code>$s</code>"
        if (r.strike) s = "<s>$s</s>"
        if (r.italic) s = "<em>$s</em>"
        if (r.bold) s = "<strong>$s</strong>"
        if (r.link != null) s = "<a href=\"${escaped(r.link)}\">$s</a>"
        s
    }

    private fun body(blocks: List<MdBlock>): String = blocks.joinToString("") { b ->
        when (b) {
            is MdBlock.Paragraph -> "<p>${line(b.inlines)}</p>"
            is MdBlock.Heading -> "<h${b.level}>${line(b.inlines)}</h${b.level}>"
            is MdBlock.Quote -> "<blockquote>${body(b.blocks)}</blockquote>"
            is MdBlock.Code -> "<pre>${escaped(b.text)}</pre>"
            is MdBlock.ListBlock -> (if (b.start == null) "ul" else "ol").let { tag -> "<$tag${if (b.start != null && b.start != 1) " start=\"${b.start}\"" else ""}>" + b.items.joinToString("") { "<li>${body(it)}</li>" } + "</$tag>" }
            MdBlock.Rule -> "<hr>"
            is MdBlock.Table -> "<table><thead><tr>" + b.head.joinToString("") { "<th>${line(it)}</th>" } + "</tr></thead><tbody>" +
                b.rows.joinToString("") { row -> "<tr>" + row.joinToString("") { "<td>${line(it)}</td>" } + "</tr>" } + "</tbody></table>"
        }
    }

    internal fun holds(blocks: List<MdBlock>): Boolean = blocks.any { it is MdBlock.Table || it is MdBlock.Quote && holds(it.blocks) || it is MdBlock.ListBlock && it.items.any(::holds) }

    /** The answer as a page, when it has a table in it; else `null`, and its words are enough. */
    fun page(text: String): String? = readPart(ReplyPart.Table, text) { MarkdownParser.parse(text, tables = true).takeIf(::holds)?.let(::body) }
}
