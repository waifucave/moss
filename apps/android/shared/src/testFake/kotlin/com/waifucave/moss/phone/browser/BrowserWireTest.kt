package com.waifucave.moss.phone.browser

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BrowserWireTest {
    @Test fun onlyWebPagesOpen() {
        assertTrue(BrowserTab.allowed("https://example.com/"))
        assertTrue(BrowserTab.allowed("http://example.org/a"))
        for (page in listOf("https:", "file:///sample", "content://sample", "javascript:void(0)", "data:text/html,Hello")) {
            assertFalse(BrowserTab.allowed(page))
        }
    }

    @Test fun longAnswersRoundTripWithoutSplittingUnicodeOrEscapes() {
        val value = "🌿\n\"/é\\".repeat(130_000)
        val message = json("id" to 10, "ok" to true, "value" to value)
        val frames = BrowserWire.pieces(message)
        assertTrue(frames.size in 2..64)
        val wire = BrowserWire()
        val replies = frames.mapNotNull {
            assertTrue(it.toByteArray().size <= BrowserWire.FRAME)
            wire.receive(it.toByteArray().decodeToString())
        }
        assertEquals(value, replies.single().getString("value"))
    }

    @Test fun aMissingPartIsDroppedAndTheNextMessageStandsAlone() {
        val wire = BrowserWire()
        assertNull(wire.receive("""{"part":0,"of":3,"data":"{"}"""))
        assertNull(wire.receive("""{"part":2,"of":3,"data":"}"}"""))
        assertEquals(2, wire.receive("""{"id":2}""")!!.getInt("id"))
    }

    @Test fun anOversizePictureAnswersTheRequestWithAnError() {
        val answer = JSONObject(BrowserWire.pieces(json("id" to 15, "value" to "a".repeat(BrowserWire.MESSAGE))).single())
        assertEquals(15, answer.getInt("id"))
        assertEquals("app_failed", answer.getJSONObject("error").getString("code"))
    }
}
