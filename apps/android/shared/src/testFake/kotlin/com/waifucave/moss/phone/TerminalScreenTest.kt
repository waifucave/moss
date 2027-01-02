package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.Ink
import com.waifucave.moss.phone.model.TerminalScreen
import com.waifucave.moss.phone.vm.TerminalKey
import com.waifucave.moss.phone.vm.TerminalKeys
import android.view.KeyEvent
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val E = "\u001b"

class TerminalScreenTest {
    private fun screen(cols: Int = 20, rows: Int = 5, vararg said: String) = TerminalScreen().also { s -> s.resize(cols, rows); said.forEach(s::write) }
    private fun text(cols: Int = 20, rows: Int = 5, vararg said: String) = screen(cols, rows, *said).look().text

    @Test fun plainLinesStandAsTheyCame() {
        assertEquals("one\ntwo", text(said = arrayOf("one\r\ntwo")))
        assertEquals("12\n34", text(said = arrayOf("1", "2\r", "\n34")))
        // A line longer than the screen goes on under it; one that ends at its edge doesn't make an empty one.
        assertEquals("abcde\nfgh", text(cols = 5, said = arrayOf("abcdefgh")))
        assertEquals("abcde\nf", text(cols = 5, said = arrayOf("abcde\r\nf")))
    }

    @Test fun aLineIsWrittenOverAndWiped() {
        assertEquals("100%", text(said = arrayOf(" 10%\r 50%\r100%")))
        assertEquals("ab", text(said = arrayOf("abcdef\b\b\b\b$E[K")))
        // One letter taken out, a place put in and written on, and the next taken out.
        assertEquals("heXo", text(said = arrayOf("hello$E[3D$E[P$E[@X$E[P")))
    }

    @Test fun whatScrolledAwayIsStillThereAndAWholeScreenProgramLeavesItAlone() {
        val s = screen(rows = 3, said = arrayOf((1..5).joinToString("\r\n") { "line $it" }))
        assertEquals((1..5).joinToString("\n") { "line $it" }, s.look().text)
        s.write("$E[?1049h$E[2J$E[Hmenu$E[3;1Hfoot")
        assertTrue(s.whole)
        assertEquals("menu\n\nfoot", s.look().text)
        s.write("$E[?1049l")
        assertEquals((1..5).joinToString("\n") { "line $it" }, s.look().text)
    }

    @Test fun aPartOfTheScreenScrollsByItself() {
        // The first and the last line stay: an editor's bars.
        val s = screen(rows = 4, said = arrayOf("$E[?1049h$E[1;1Htop$E[2;1Ha$E[3;1Hb$E[4;1Hfoot$E[2;3r$E[3;1H\nc"))
        assertEquals("top\nb\nc\nfoot", s.look().text)
        s.write("$E[2;1H${E}M" + "z")
        assertEquals("top\nz\nb\nfoot", s.look().text)
        s.write("$E[2;1H$E[M")
        assertEquals("top\nb\n\nfoot", s.look().text)
        s.write("$E[2;1H$E[L")
        assertEquals("top\n\nb\nfoot", s.look().text)
    }

    @Test fun theCursorStandsWhereTheProgramPutIt() {
        val s = screen(said = arrayOf("$ ls"))
        assertEquals(4, s.look().cursor)
        s.write("$E[2D")
        assertEquals(2, s.look().cursor)
        s.write("$E[2;4H")
        assertEquals("$ ls\n   ", s.look().text)
        assertEquals(8, s.look().cursor)
        s.write("$E[?25l")
        assertNull(s.look().cursor)
    }

    @Test fun coloursGoWithTheirWordsAndASequenceMayComeInPieces() {
        val s = screen(said = arrayOf("a$E[1;3", "1mb$E[0m", "$E[38;5;200mc$E[48;2;1;2;3md$E[m"))
        val spans = s.look().spans.filter { it.text.isNotEmpty() }
        assertEquals(listOf("a", "b", "c", "d"), spans.map { it.text })
        assertEquals(listOf(Ink(), Ink(front = 1, bold = true), Ink(front = 200), Ink(front = 200, back = Ink.OWN or 0x010203)), spans.map { it.ink })
    }

    @Test fun titlesLinksAndQuestionsAreNotShown() {
        assertEquals("ok", text(said = arrayOf("$E]0;a title\u0007o$E]8;;https://example.com$E\\k$E[c$E[>c$E[6n$E(B")))
    }

    @Test fun wideLettersTakeTwoPlacesAndMarksNone() {
        val s = screen(cols = 6, said = arrayOf("日本語x"))
        assertEquals("日本語\nx", s.look().text)
        assertEquals("か\u3099!", text(said = arrayOf("か\u3099!")))
        // A picture sign of two halves, cut between two pieces.
        assertEquals("\uD83D\uDE00.", text(said = arrayOf("\uD83D", "\uDE00.")))
    }

    @Test fun aSmallerScreenKeepsItsLastLines() {
        val s = screen(rows = 5, said = arrayOf("1\r\n2\r\n3\r\n4"))
        s.resize(20, 2)
        assertEquals("1\n2\n3\n4", s.look().text)
        s.write("$E[2J$E[H5")
        assertEquals("1\n2\n5", s.look().text)
    }
}

class TerminalKeysTest {
    private class Terminal { val got = mutableListOf<Pair<String, Boolean>>(); var gate: CompletableDeferred<Unit>? = null; var fails = false
        suspend fun write(text: String, paste: Boolean) { gate?.await(); if (fails) error("gone"); got += text to paste } }

    @Test fun eachKeyGoesAtOnceAsItsBytes() = runBlocking {
        val t = Terminal(); val keys = TerminalKeys(CoroutineScope(Dispatchers.Unconfined), t::write)
        keys.type("l"); keys.type("s"); keys.press(TerminalKey.Enter); keys.press(TerminalKey.Escape); keys.press(TerminalKey.Tab)
        keys.press(TerminalKey.Up); keys.applicationKeys = true; keys.press(TerminalKey.Up); keys.press(TerminalKey.Left, ctrl = true); keys.press(TerminalKey.Tab, shift = true)
        assertEquals(listOf("l", "s", "\r", E, "\t", "$E[A", "${E}OA", "$E[1;5D", "$E[Z"), t.got.map { it.first })
        assertTrue(t.got.none { it.second })
    }

    @Test fun controlAndAltGoWithTheNextKeyAlone() = runBlocking {
        val t = Terminal(); val keys = TerminalKeys(CoroutineScope(Dispatchers.Unconfined), t::write)
        keys.control = true; keys.type("Cc"); assertFalse(keys.control)
        keys.alt = true; keys.type("bb"); assertFalse(keys.alt)
        assertEquals("\u0003c${E}bb", t.got.joinToString("") { it.first })
    }

    @Test fun aKeyboardsKeysGoAsKeysAndTheSystemsStayTheSystems() = runBlocking {
        val t = Terminal(); val keys = TerminalKeys(CoroutineScope(Dispatchers.Unconfined), t::write)
        fun press(code: Int, char: Char? = null, shift: Boolean = false, ctrl: Boolean = false, alt: Boolean = false, meta: Boolean = false) = keys.hardware(code, char?.code ?: 0, shift, ctrl, alt, meta)
        assertTrue(press(KeyEvent.KEYCODE_D, 'd', ctrl = true)); assertTrue(press(KeyEvent.KEYCODE_A, 'A', shift = true)); assertTrue(press(KeyEvent.KEYCODE_F, 'f', alt = true))
        assertTrue(press(KeyEvent.KEYCODE_PAGE_DOWN)); assertTrue(press(KeyEvent.KEYCODE_LEFT_BRACKET, '[', ctrl = true))
        assertFalse(press(KeyEvent.KEYCODE_BACK)); assertFalse(press(KeyEvent.KEYCODE_VOLUME_UP)); assertFalse(press(KeyEvent.KEYCODE_N, 'n', meta = true))
        assertEquals(listOf("\u0004", "A", "${E}f", "$E[6~", E), t.got.map { it.first })
    }

    @Test fun whatIsTypedMeanwhileGoesTogetherInOrderAndAPasteByItself() = runBlocking {
        val t = Terminal().also { it.gate = CompletableDeferred() }; val keys = TerminalKeys(CoroutineScope(Dispatchers.Unconfined), t::write)
        keys.type("a"); keys.type("b"); keys.type("c"); keys.paste("x\ny"); keys.type("d")
        t.gate!!.complete(Unit)
        assertEquals(listOf("a" to false, "bc" to false, "x\ny" to true, "d" to false), t.got)
    }

    @Test fun aKeyThatDidNotArriveIsSaidAndWhatWaitedIsNotSentAfterIt() = runBlocking {
        val t = Terminal().also { it.gate = CompletableDeferred(); it.fails = true }; val keys = TerminalKeys(CoroutineScope(Dispatchers.Unconfined), t::write)
        keys.type("a"); keys.type("b")
        t.gate!!.complete(Unit)
        assertTrue(keys.failed); assertTrue(t.got.isEmpty())
        t.fails = false; keys.type("c")
        assertEquals(listOf("c" to false), t.got); assertFalse(keys.failed)
    }
}
