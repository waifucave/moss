package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.KeyedText
import com.waifucave.moss.phone.model.KeyedText.Change
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a soft keyboard typed, as keys for a computer. */
class KeyedTextTest {
    private val s = KeyedText.START

    @Test fun eachLetterIsTypedOnceHoweverOftenTheKeyboardSaysIt() {
        val k = KeyedText()
        assertEquals(Change(0, "a"), k.changed(s + "a"))
        assertEquals("the keyboard says the same again", Change(0, ""), k.changed(s + "a"))
        assertEquals("the letter again", Change(0, "a"), k.changed(s + "aa"))
        assertEquals("two before a frame", Change(0, "bc"), k.changed(s + "aabc"))
    }

    @Test fun aWordTheKeyboardMendsIsMendedThere() {
        val k = KeyedText()
        k.changed(s + "teh")
        assertEquals(Change(2, "he"), k.changed(s + "the"))
        assertEquals("a character of two halves is one", Change(0, "\uD83D\uDE00"), k.changed(s + "the\uD83D\uDE00"))
        assertEquals("another of them, with the same first half", Change(1, "\uD83D\uDE01"), k.changed(s + "the\uD83D\uDE01"))
        assertEquals(Change(1, ""), k.changed(s + "the"))
    }

    @Test fun aBackspaceWithNothingTypedIsOneToo() {
        val k = KeyedText()
        assertEquals(Change(1, ""), k.changed(s.dropLast(1)))
        assertFalse(k.spent)
        assertEquals("a held Backspace may take many at once", Change(1, ""), k.changed(""))
        assertTrue(k.spent)
        assertEquals(s, k.begin())
        assertEquals(Change(0, "x"), k.changed(s + "x"))
    }
}
