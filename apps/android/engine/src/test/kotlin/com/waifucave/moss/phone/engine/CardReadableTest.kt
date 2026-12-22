package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.ui.drawnNames
import com.waifucave.moss.phone.ui.fieldLabel
import java.io.File
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Every card the engine raises, and cards of things no build has heard of, read from their JSON into exactly the fields, headings and
 * order the engine's own list says (`packages/core/test/approvals/engine-cards.json`). That each is then drawn and answered:
 * `CardDrawingTest`, in the shared module.
 */
class CardReadableTest {
    @Test fun everyCardIsReadWhole() {
        val file = Decode.parse(File("../../../packages/core/test/approvals/engine-cards.json").readText())!!.jsonObject
        val entries = (file.getValue("engine") as JsonArray) + (file.getValue("invented") as JsonArray)
        assertTrue(entries.size > 46)
        for (e in entries.map { it as JsonObject }) {
            val card = Decode.card(e.getValue("card").toString(), "h")!!
            val drawn = (e.getValue("drawn") as JsonArray).map { it.jsonObject }
            assertNull(card.id, card.broken)
            assertEquals(card.id, drawn.map { it.getValue("name").jsonPrimitive.content }, card.drawnNames())
            for (d in drawn) {
                val name = d.getValue("name").jsonPrimitive.content
                assertEquals("${card.id} $name", CardReadable.value(d.getValue("value")) { it }, card.fields[name])
                assertEquals("${card.id} $name", d.getValue("label").jsonPrimitive.content, card.fieldLabel(name))
            }
        }
    }
}
