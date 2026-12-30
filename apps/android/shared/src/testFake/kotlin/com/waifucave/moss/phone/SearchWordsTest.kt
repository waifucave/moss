package com.waifucave.moss.phone

import com.waifucave.moss.phone.model.fits
import com.waifucave.moss.phone.model.placeOf
import com.waifucave.moss.phone.model.searchWords
import com.waifucave.moss.phone.ui.around
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The words of a search, by the desktop's rules (the iPhone's `SearchWordsTests`). */
class SearchWordsTest {
    private fun finds(query: String, text: String) = fits(text, searchWords(query))
    private fun mark(query: String, text: String) = placeOf(searchWords(query), text)?.let { text.substring(it) }

    @Test fun wordsInAnyOrderAccentsWideLettersAndKana() {
        assertTrue(finds("lisbon CAFE", "The café in Lisbon"))
        assertFalse(finds("lisbon tea", "The café in Lisbon"))
        assertTrue(finds("2026", "予定 ２０２６"))
        assertTrue(finds("ガス", "ｶﾞｽの請求"))
        assertFalse("か is not が", finds("か", "がっこう"))
        assertTrue(finds("が", "か\u3099っこう"))
        assertTrue(finds("", "anything"))
    }

    @Test fun whatStandsBetweenQuotesIsOneWord() {
        assertEquals(listOf("drawn", "harbour map", "27\""), searchWords("drawn \"harbour map\" 27\""))
        assertEquals(listOf("harbour map", "drawn"), searchWords("“harbour map” drawn"))
        assertEquals(listOf("harbour ma"), searchWords("\"harbour ma"))
        assertEquals(listOf("昨日", "港 地図", "描いた", "青い 船"), searchWords("昨日「港 地図」描いた『青い 船』"))
        assertEquals(listOf("港 地図"), searchWords("｢港 地図｣"))
        assertEquals(listOf("港 地"), searchWords("「港 地"))
        assertEquals(listOf("船"), searchWords("「」 船"))
    }

    @Test fun theMarkStandsOnTheFoundWordsAsWritten() {
        assertEquals("Café  in", mark("cafe in", "The Café  in Lisbon"))
        assertEquals("apart: the first of them", "Café", mark("lisbon cafe", "The Café in Lisbon"))
        assertEquals("港", mark("港", "ｶﾞｷﾞ 港の地図"))
        assertEquals("ｶﾞ", mark("ガ", "港のｶﾞｽ"))
        assertEquals(null, mark("tea", "The café"))
        // Behind many letters without a space the row begins with the found word.
        assertEquals("灯台へ", around("ｶﾞ".repeat(80) + "灯台へ", "灯台"))
    }
}
