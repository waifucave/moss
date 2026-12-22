package com.waifucave.moss.phone

import androidx.compose.ui.graphics.toArgb
import com.waifucave.moss.phone.face.LivingBots
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.CardPalette
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/**
 * The card palette: the ten names and their light and dark values (the desktop's stylesheet, read here), which colour a name
 * draws, what a chart's series wear (the desktop's own cases of `seriesColours`), and which colour a bot's cards wear (the faces
 * kit's `colorName`, on the table the kit's own golden file holds).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CardPaletteTest {
    private fun up(path: String): File {
        var dir: File? = File(System.getProperty("user.dir")!!).absoluteFile
        while (dir != null) {
            val f = File(dir, path)
            if (f.isFile) return f
            dir = dir.parentFile
        }
        error("$path was not found above ${System.getProperty("user.dir")}")
    }

    @Test fun theTenNamesAreTheBotsFaceColoursInTheKitsOrder() {
        assertEquals(LivingBots.PALETTE.map { it.first }, CardPalette.NAMES)
        assertEquals(10, CardPalette.NAMES.size)
    }

    @Test fun aColourNameIsOnlyOneOfTheTenAndAnythingElseIsNone() {
        assertEquals("coral", CardPalette.name("Coral"))
        assertEquals("mint", CardPalette.name(" mint "))
        for (bad in listOf("teal", "#ff0000", "", "custom", null)) assertNull("$bad", CardPalette.name(bad))
    }

    @Test fun everyNamesLightAndDarkValueIsTheDesktopsStylesheetOwn() {
        val css = up("plugins/moss/plugins/conversation/client/styles.css").readText()
        val rule = Regex("""\.cl-conv-ui\[data-accent="(\w+)"\],\s*\.cl-conv-ui \[data-accent="\w+"\]\s*\{\s*--cl-conv-ui-accent:\s*light-dark\((#[0-9A-Fa-f]{6}),\s*(#[0-9A-Fa-f]{6})\);\s*--cl-conv-ui-ink:\s*light-dark\((#[0-9A-Fa-f]{6}),\s*(#[0-9A-Fa-f]{6})\);""")
        val found = rule.findAll(css).toList()
        assertEquals(CardPalette.NAMES + CardPalette.NEUTRAL, found.map { it.groupValues[1] })
        for (m in found) {
            val name = m.groupValues[1]
            assertEquals("$name light", m.groupValues[2].uppercase(), CardPalette.hex(name, false))
            assertEquals("$name dark", m.groupValues[3].uppercase(), CardPalette.hex(name, true))
            // The ink a filled control's text wears is black on all ten, in both themes; the neutral colour's flips with it.
            assertEquals("$name ink light", if (name == CardPalette.NEUTRAL) "#ffffff" else "#000000", m.groupValues[4].lowercase())
            assertEquals("$name words light", m.groupValues[4].lowercase(), "#%06x".format(CardPalette.inkOn(name, false).toArgb() and 0xFFFFFF))
            assertEquals("$name words dark", m.groupValues[5].lowercase(), "#%06x".format(CardPalette.inkOn(name, true).toArgb() and 0xFFFFFF))
            assertEquals("$name ink dark", "#000000", m.groupValues[5].lowercase())
        }
        assertEquals(0xFF000000.toInt(), CardPalette.INK.toArgb())
    }

    @Test fun seriesColoursAreTheDesktopsCases() {
        val u: String? = null
        assertEquals(listOf("coral", "gold", "sky"), CardPalette.seriesColours("coral", listOf(u, u, u)))
        assertEquals(listOf("gold", "coral", "sky"), CardPalette.seriesColours("gold", listOf(u, u, u)))
        assertEquals(listOf("coral", "gold", "sky"), CardPalette.seriesColours("coral", listOf(u, "gold", u)))
        assertEquals(listOf("mint", "gold", "sky"), CardPalette.seriesColours("coral", listOf("mint", u, u)))
        assertEquals(listOf(u, "mint", u), CardPalette.seriesColours(null, listOf(u, "mint", u)))
        val eleven = CardPalette.seriesColours("iris", List(11) { u })
        assertEquals("iris", eleven[0])
        assertFalse(eleven.drop(1).contains("iris"))
    }

    /** Every case of the faces kit's golden file (written by the kit itself): the bot's accent is the kit's `colorName` when that is one of the ten. */
    @Test fun aBotsCardsWearTheColourItsFaceShowsOnTheKitsOwnTable() {
        val cases = JSONArray(up("apps/android/shared/src/testFake/resources/living-bots-golden.json").readText())
        assertEquals(12, cases.length())
        var neutral = 0
        for (i in 0 until cases.length()) {
            val g = cases.getJSONObject(i)
            val o = g.getJSONObject("options")
            val face = BotFaceSpec(o.optString("shape").ifEmpty { null }, o.optString("color").ifEmpty { null }, o.optString("eyes").ifEmpty { null }, o.optString("temper").ifEmpty { null })
            val want = g.getString("colorName").takeIf { it in CardPalette.NAMES }
            assertEquals(g.getString("name"), want, CardPalette.botAccent(g.getString("name"), face))
            if (want == null) neutral++
        }
        assertEquals("the one table row whose face colour is pinned as a hex", 1, neutral)
    }

    @Test fun aPinNextToWhiteOrBlackIsDrawnAsTheNeutralColour() {
        for (pin in listOf("ink", "#FFFFFF", "#FAFAF8", "#e0e0e0", "#000000", "#333333"))
            assertEquals(pin, CardPalette.NEUTRAL, CardPalette.replyAccent("Fern", BotFaceSpec(color = pin)))
        for (pin in listOf("#DFDFDF", "#FFEEAA", "#343434", "#000080"))
            assertEquals(pin, pin, CardPalette.replyAccent("Fern", BotFaceSpec(color = pin)))
    }

    @Test fun aHexPinnedFaceColourLeavesTheCardsNeutral() {
        assertNull(CardPalette.botAccent("Alpha", BotFaceSpec(color = "#12ab34")))
        assertEquals("coral", CardPalette.botAccent("Alpha", BotFaceSpec(color = "coral")))
        assertTrue(CardPalette.botAccent("Luna", null) in CardPalette.NAMES)
    }
}
