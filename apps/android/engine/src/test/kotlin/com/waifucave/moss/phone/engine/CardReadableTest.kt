package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.SealedValue
import com.waifucave.moss.phone.ui.alwaysLine
import com.waifucave.moss.phone.ui.bodyNames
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
    @Test fun exactInputKeepsTypesAndSpelling() {
        fun read(code: String) = Decode.card("""{"id":"test","kind":"tool","fields":{"detail":{"type":"code","language":"json","code":${kotlinx.serialization.json.JsonPrimitive(code)}}},"options":[{"id":"deny","kind":"deny","label":"Deny"}]}""", "h")!!
        for ((one, other) in listOf(
            """{"to":["a","b"]}""" to """{"to":"a\nb"}""",
            """{"to":null}""" to """{"to":"None"}""",
            """{"to":true}""" to """{"to":"Yes"}""",
            """{"old_string":"a"}""" to """{"oldString":"a"}""",
        )) {
            assertEquals(one, read(one).exactInput)
            assertTrue(read(one).fields["detail"] != read(other).fields["detail"])
        }
    }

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

    /** The phone's own line for a card without the engine's words says what the engine's says, or there is none and the table is shown. */
    @Test fun thePhonesOwnAlwaysLineIsTheEngines() {
        val file = Decode.parse(File("../../../packages/core/test/approvals/engine-cards.json").readText())!!.jsonObject
        var composed = 0
        var tables = 0
        for (e in file.getValue("engine") as JsonArray) {
            val said = Decode.card(e.jsonObject.getValue("card").toString(), "h")!!
            val engines = said.say?.always ?: continue
            val rule = (said.fields["rule"] as? SealedValue.Rows)?.rows ?: continue
            val card = said.copy(say = null)
            val own = card.alwaysLine()
            if (own == null) { tables++; assertTrue(engines, "rule" in card.bodyNames()); continue }
            composed++
            // (The engine shortens a path and knows an agent's proper name.)
            if (rule.any { it.label == "kind" && it.value == "file" }) {
                val target = rule.first { it.label == "target" }.value
                assertEquals(engines.replace(Regex("…\\S+"), "").lowercase(), own.replace(target, "").lowercase())
            } else assertEquals(engines.lowercase(), own.lowercase())
        }
        assertTrue(composed > 3)
        assertTrue(tables > 1)
    }
}
