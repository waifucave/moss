package com.waifucave.moss.phone.model

/** How a stretch of a terminal's text is drawn: a colour of the terminal's palette (0 to 255) or one of its own ([Ink.OWN] and 24 bits), bold, turned round. */
data class Ink(val front: Int? = null, val back: Int? = null, val bold: Boolean = false, val turned: Boolean = false) {
    companion object { const val OWN = 1 shl 24 }
}
data class InkSpan(val text: String, val ink: Ink)

/** What stands on a terminal now: its text in stretches of one look, and where the cursor is in it (null: the program hides it). */
data class TerminalLook(val spans: List<InkSpan> = emptyList(), val cursor: Int? = null, val applicationKeys: Boolean = false) {
    val text: String get() = spans.joinToString("") { it.text }
}

/**
 * A terminal's screen, read from what its program writes: the words, their colours, and the moves of a program that draws the whole screen (an editor,
 * a pager, a menu). It only shows. What a program asks of the terminal is never answered, and titles, links and the like are left out.
 *
 * Until its size is said ([resize]) a line is as long as it comes: an agent's own terminal has another size than this phone.
 */
class TerminalScreen(private val clean: (String) -> String = { it }) {
    /** One place on the screen. A wide character's second place is [REST]; a mark that goes on a letter stands with it. */
    private class Cell(val text: String, val ink: Ink)
    private class Row : ArrayList<Cell>()
    private class Page(var rows: MutableList<Row> = mutableListOf(Row()), var row: Int = 0, var column: Int = 0, var ink: Ink = Ink(),
                       var saved: Triple<Int, Int, Ink> = Triple(0, 0, Ink()), var top: Int = 0, var bottom: Int? = null, var wraps: Boolean = false)
    private enum class State { Text, Escape, Charset, Csi, Words, WordsEscape }

    private var state = State.Text
    private val args = StringBuilder()
    private var page = Page()
    /** The ordinary screen, while a program has the other one. */
    private var under: Page? = null
    private val history = ArrayDeque<Row>()
    private var kept = 0
    private var height = 24
    private var width = FREE
    private var hidden = false
    private var half: Char? = null
    var applicationKeys = false
        private set
    /** A program draws the whole screen. */
    val whole: Boolean get() = under != null

    fun resize(cols: Int, rows: Int) {
        width = cols.coerceIn(2, 1000)
        height = rows.coerceIn(1, 1000)
        for (p in listOfNotNull(page, under)) {
            p.top = 0; p.bottom = null; p.wraps = false
            while (p.rows.size > height && p.rows.last().isEmpty() && p.rows.lastIndex > p.row) p.rows.removeAt(p.rows.lastIndex)
            while (p.rows.size > height) { val gone = p.rows.removeAt(0); p.row = maxOf(0, p.row - 1); if (p !== page || under == null) keep(gone) }
            p.row = p.row.coerceAtMost(p.rows.lastIndex)
            p.column = p.column.coerceAtMost(width - 1)
        }
    }

    fun write(data: String) {
        var i = 0
        while (i < data.length) {
            val c = data[i]
            // A character of two halves may come in two pieces.
            val code = half?.let { h -> half = null; if (c.isLowSurrogate()) Character.toCodePoint(h, c) else c.code } ?: when {
                !c.isHighSurrogate() -> c.code
                i + 1 < data.length && data[i + 1].isLowSurrogate() -> { i++; Character.toCodePoint(c, data[i]) }
                i + 1 == data.length -> { half = c; return }
                else -> 0xFFFD
            }
            take(code)
            i++
        }
    }

    fun look(): TerminalLook {
        val spans = ArrayList<InkSpan>()
        val words = StringBuilder()
        var ink = Ink()
        var length = 0
        var cursor: Int? = null
        fun flush() {
            if (words.isEmpty()) return
            val text = clean(words.toString())
            spans += InkSpan(text, ink)
            length += text.length
            words.setLength(0)
        }
        fun add(row: Row, at: Int?) {
            for ((x, cell) in row.withIndex()) {
                if (x == at) { flush(); cursor = length }
                if (cell.text === REST) continue
                if (cell.ink != ink) { flush(); ink = cell.ink }
                words.append(cell.text)
            }
            if (at != null && at >= row.size) {
                // The cursor stands past the words: the empty places up to it are shown, so that it stands where it is.
                if (ink != Ink()) { flush(); ink = Ink() }
                repeat(at - row.size) { words.append(' ') }
                flush(); cursor = length
            }
        }
        if (!whole) for (row in history) { add(row, null); words.append('\n') }
        val last = maxOf(page.row, page.rows.indexOfLast { it.isNotEmpty() })
        for (y in 0..last) {
            add(page.rows[y], if (y == page.row && !hidden) page.column else null)
            if (y < last) words.append('\n')
        }
        flush()
        return TerminalLook(spans, cursor, applicationKeys)
    }

    private fun take(c: Int) {
        when (state) {
            State.Text -> when {
                c == 0x1b -> state = State.Escape
                c == 0x9b -> { state = State.Csi; args.setLength(0) }
                c == 0x90 || c == 0x98 || c in 0x9d..0x9f -> state = State.Words
                c == 10 || c == 11 || c == 12 -> down()
                c == 13 -> { page.column = 0; page.wraps = false }
                c == 8 -> { page.column = maxOf(0, page.column - 1); page.wraps = false }
                c == 9 -> page.column = minOf(width - 1, (page.column / 8 + 1) * 8)
                c in 32..126 || c >= 160 -> put(c)
            }
            State.Escape -> {
                state = State.Text
                when (c.toChar()) {
                    '[' -> { state = State.Csi; args.setLength(0) }
                    ']', 'P', 'X', '^', '_' -> state = State.Words
                    '(', ')', '*', '+' -> state = State.Charset
                    '7' -> page.saved = Triple(page.row, page.column, page.ink)
                    '8' -> { place(page.saved.first, page.saved.second); page.ink = page.saved.third }
                    'D' -> down()
                    'E' -> { down(); page.column = 0 }
                    'M' -> up()
                    'c' -> { page = Page(); under = null; applicationKeys = false; hidden = false }
                }
            }
            State.Charset -> state = State.Text
            State.Csi -> if (c in 64..126) { state = State.Text; does(c.toChar()) } else if (c == 0x1b) state = State.Escape else if (args.length < 96) args.appendCodePoint(c)
            State.Words -> if (c == 7 || c == 0x9c) state = State.Text else if (c == 0x1b) state = State.WordsEscape
            State.WordsEscape -> state = if (c == '\\'.code) State.Text else State.Words
        }
    }

    private fun keep(row: Row) {
        history.addLast(row)
        kept += row.size + 1
        while (history.size > HISTORY_ROWS || kept > HISTORY_CELLS) kept -= history.removeFirst().size + 1
    }

    private fun lastRow() = minOf(page.bottom ?: (height - 1), height - 1)
    private fun reach(row: Int) { while (page.rows.size <= row) page.rows.add(Row()) }

    /** A line down; at the foot of what scrolls, the first line of it goes. */
    private fun down() {
        page.wraps = false
        if (page.row == lastRow()) scrollUp(1) else if (page.row < height - 1) page.row++
        reach(page.row)
    }
    private fun up() {
        page.wraps = false
        if (page.row == page.top) scrollDown(1) else page.row = maxOf(0, page.row - 1)
    }
    private fun scrollUp(n: Int) {
        reach(lastRow())
        repeat(n.coerceAtMost(height)) {
            val gone = page.rows.removeAt(page.top)
            if (!whole && page.top == 0) keep(gone)
            page.rows.add(lastRow().coerceAtMost(page.rows.size), Row())
        }
    }
    private fun scrollDown(n: Int) {
        reach(lastRow())
        repeat(n.coerceAtMost(height)) { page.rows.removeAt(lastRow()); page.rows.add(page.top, Row()) }
    }

    private fun place(row: Int, column: Int) {
        page.wraps = false
        page.row = row.coerceIn(0, height - 1)
        page.column = column.coerceIn(0, width - 1)
        reach(page.row)
    }

    private fun fill(row: Row, to: Int) { while (row.size < to) row.add(BLANK) }

    private fun put(c: Int) {
        val wide = columns(c)
        val row = page.rows[page.row]
        if (wide == 0) {
            val before = (page.column - 1 downTo 0).firstOrNull { it < row.size && row[it].text !== REST } ?: return
            if (row[before].text.length < 16) row[before] = Cell(row[before].text + String(Character.toChars(c)), row[before].ink)
            return
        }
        if (page.wraps || page.column + wide > width) { down(); page.column = 0; return put(c) }
        fill(row, page.column)
        // One half of a wide character that is written over leaves the other empty.
        if (page.column < row.size && row[page.column].text === REST) row[page.column - 1] = BLANK
        val text = if (c in 32..126) ASCII[c - 32] else String(Character.toChars(c))
        for (n in 0 until wide) {
            val cell = Cell(if (n == 0) text else REST, page.ink)
            if (page.column + n < row.size) row[page.column + n] = cell else row.add(cell)
        }
        if (page.column + wide < row.size && row[page.column + wide].text === REST) row[page.column + wide] = BLANK
        page.column += wide
        if (page.column >= width) { page.column = width - 1; page.wraps = width != FREE }
    }

    private fun wipe(row: Row, from: Int, to: Int) {
        // With a ground of its own what is wiped has it; else the places are simply not there any more.
        if (page.ink.back == null && to >= row.size) { while (row.size > from) row.removeAt(row.lastIndex); return }
        val end = minOf(to, if (width == FREE) row.size else width)
        fill(row, end)
        for (x in from until end) row[x] = if (page.ink.back == null) BLANK else Cell(" ", Ink(back = page.ink.back))
    }

    private fun does(final: Char) {
        val told = args.toString()
        if (told.startsWith("?")) {
            if (final == 'h' || final == 'l') told.drop(1).split(';').forEach { mode(it.toIntOrNull() ?: 0, final == 'h') }
            return
        }
        // (`>`, `=` and the like ask or tell what this screen has no part in.)
        if (told.isNotEmpty() && told[0] in "<=>" || told.any { it in " !\"'$" }) return
        val values = told.split(';', ':').map { (it.toIntOrNull() ?: 0).coerceIn(0, 16_384) }
        val n = values[0]
        val count = maxOf(1, n)
        val row = page.rows[page.row]
        when (final) {
            'm' -> colour(values)
            'A' -> place(maxOf(page.row - count, if (page.row >= page.top) page.top else 0), page.column)
            'B', 'e' -> place(minOf(page.row + count, if (page.row <= lastRow()) lastRow() else height - 1), page.column)
            'C', 'a' -> place(page.row, page.column + count)
            'D' -> place(page.row, page.column - count)
            'E' -> place(page.row + count, 0)
            'F' -> place(page.row - count, 0)
            'G', '`' -> place(page.row, count - 1)
            'd' -> place(count - 1, page.column)
            'H', 'f' -> place(count - 1, maxOf(1, values.getOrElse(1) { 1 }) - 1)
            's' -> page.saved = Triple(page.row, page.column, page.ink)
            'u' -> place(page.saved.first, page.saved.second)
            'K' -> when (n) { 0 -> wipe(row, page.column, FREE); 1 -> wipe(row, 0, page.column + 1); 2 -> wipe(row, 0, FREE) }
            'J' -> when (n) {
                0 -> { wipe(row, page.column, FREE); for (y in page.row + 1..page.rows.lastIndex) page.rows[y].clear() }
                1 -> { wipe(row, 0, page.column + 1); for (y in 0 until page.row) page.rows[y].clear() }
                2 -> page.rows.forEach { it.clear() }
                3 -> { history.clear(); kept = 0 }
            }
            'L' -> if (page.row in page.top..lastRow()) { reach(lastRow()); repeat(count.coerceAtMost(height)) { page.rows.removeAt(lastRow()); page.rows.add(page.row, Row()) }; page.column = 0 }
            'M' -> if (page.row in page.top..lastRow()) { reach(lastRow()); repeat(count.coerceAtMost(height)) { page.rows.removeAt(page.row); page.rows.add(lastRow(), Row()) }; page.column = 0 }
            '@' -> if (page.column < row.size) { repeat(count.coerceAtMost(width)) { row.add(page.column, BLANK) }; while (row.size > width) row.removeAt(row.lastIndex) }
            'P' -> repeat(count) { if (page.column < row.size) row.removeAt(page.column) }
            'X' -> wipe(row, page.column, minOf(page.column + count, maxOf(row.size, page.column)))
            'S' -> scrollUp(count)
            'T' -> scrollDown(count)
            'r' -> {
                val from = count - 1
                val to = (values.getOrElse(1) { 0 }.takeIf { it > 0 } ?: height).coerceAtMost(height) - 1
                if (from < to) { page.top = from; page.bottom = to.takeIf { it < height - 1 }; place(0, 0) }
            }
        }
    }

    private fun mode(n: Int, on: Boolean) {
        when (n) {
            1 -> applicationKeys = on
            25 -> hidden = !on
            47, 1047, 1049 -> if (on && under == null) { under = page; page = Page(ink = page.ink) } else if (!on) under?.let { page = it; under = null; page.row = page.row.coerceAtMost(height - 1); reach(page.row) }
        }
    }

    private fun colour(values: List<Int>) {
        var i = 0
        while (i < values.size) {
            val n = values[i]
            val ink = page.ink
            when (n) {
                0 -> page.ink = Ink()
                1 -> page.ink = ink.copy(bold = true)
                22 -> page.ink = ink.copy(bold = false)
                7 -> page.ink = ink.copy(turned = true)
                27 -> page.ink = ink.copy(turned = false)
                in 30..37 -> page.ink = ink.copy(front = n - 30)
                in 90..97 -> page.ink = ink.copy(front = n - 82)
                in 40..47 -> page.ink = ink.copy(back = n - 40)
                in 100..107 -> page.ink = ink.copy(back = n - 92)
                39 -> page.ink = ink.copy(front = null)
                49 -> page.ink = ink.copy(back = null)
                38, 48 -> {
                    val colour = when (values.getOrNull(i + 1)) {
                        5 -> values.getOrNull(i + 2)?.coerceIn(0, 255).also { i += 2 }
                        2 -> (if (i + 4 < values.size) Ink.OWN or (values[i + 2].coerceAtMost(255) shl 16) or (values[i + 3].coerceAtMost(255) shl 8) or values[i + 4].coerceAtMost(255) else null).also { i += 4 }
                        else -> null
                    }
                    if (colour != null) page.ink = if (n == 38) ink.copy(front = colour) else ink.copy(back = colour)
                }
            }
            i++
        }
    }

    companion object {
        /** The width while none is said. */
        private const val FREE = 16_384
        private const val HISTORY_ROWS = 1500
        private const val HISTORY_CELLS = 64_000
        private val REST = String(charArrayOf())
        private val BLANK = Cell(" ", Ink())
        private val ASCII = Array(95) { (it + 32).toChar().toString() }

        /** How many places a character takes: a letter one, one of the East Asian wide ones and a picture sign two, a mark on the letter before none. */
        internal fun columns(c: Int): Int = when {
            c < 0x300 -> 1
            Character.getType(c).let { it == Character.NON_SPACING_MARK.toInt() || it == Character.ENCLOSING_MARK.toInt() || it == Character.FORMAT.toInt() } -> 0
            c in 0x1100..0x115f || c in 0x2e80..0x303e || c in 0x3041..0xa4cf || c in 0xa960..0xa97f || c in 0xac00..0xd7a3 || c in 0xf900..0xfaff ||
                c in 0xfe30..0xfe6f || c in 0xff00..0xff60 || c in 0xffe0..0xffe6 || c in 0x1f300..0x1f64f || c in 0x1f680..0x1f6ff || c in 0x1f900..0x1f9ff || c in 0x20000..0x3fffd -> 2
            else -> 1
        }
    }
}
