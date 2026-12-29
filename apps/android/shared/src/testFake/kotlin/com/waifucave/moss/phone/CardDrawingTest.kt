package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Every card the engine raises, and cards of things no build has heard of, held against this phone. The list is the engine's own
 * (`packages/core/test/approvals/engine-cards.json`, made and kept up to date by `card-drawing.test.ts` beside it), so a new kind of
 * card, field or shape is in it before it reaches a phone: each is drawn whole, each field under its heading, and each answer is a
 * button that answers. (That the client reads the card's JSON into these very fields: `CardReadableTest`, in the engine module.)
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h4000dp-xxhdpi")
class CardDrawingTest {
    @Test fun aLongRowNamesBothEndsAndCountsTheMiddle() {
        val preview = Sealed.rowPreview("first\none\ntwo\nlast")
        assertTrue(preview.startsWith("first") && preview.endsWith("last") && preview.contains("9"))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
    private fun words(x: Any?): String = if (x is JSONObject) x.optString("en") else x as? String ?: ""
    private fun value(o: JSONObject): SealedValue = when (o.getString("type")) {
        "text" -> SealedValue.Text(o.getString("text"))
        "code" -> SealedValue.Code(o.getString("code"), if (o.has("language")) o.getString("language") else null)
        "list" -> SealedValue.ListOf(o.getJSONArray("items").strings())
        "picture" -> SealedValue.Picture(o.getString("mime"), o.getString("data"))
        else -> SealedValue.Rows(o.getJSONArray("rows").objects().map { SealedValue.Row(it.getString("label"), it.getString("value")) })
    }

    @Test fun everyCardIsDrawnWholeAndAnswered() {
        val file = JSONObject(File("../../../packages/core/test/approvals/engine-cards.json").readText())
        val entries = file.getJSONArray("engine").objects() + file.getJSONArray("invented").objects()
        assertTrue(entries.size > 46)
        val cards = entries.mapIndexed { n, e ->
            val o = e.getJSONObject("card")
            val say = o.optJSONObject("say")?.takeIf { words(it.opt("ask")).isNotBlank() }
            val labels = say?.optJSONObject("labels")
            Card(
                "card_$n", o.optString("kind"), issuedAt = 0, expiresAt = Long.MAX_VALUE, hash = "$n",
                fields = e.getJSONArray("drawn").objects().associate { it.getString("name") to value(it.getJSONObject("value")) },
                options = o.getJSONArray("options").objects().map { x ->
                    CardOption(x.getString("id"), when (x.optString("kind")) { "approve" -> CardOption.Kind.approve; "deny" -> CardOption.Kind.deny; else -> CardOption.Kind.other },
                        words(x.opt("label")).ifBlank { humanLabel(x.getString("id")) }, x.optString("remember") == "always", x.optBoolean("more"))
                },
                children = o.optJSONArray("children")?.objects().orEmpty().map { CardChild(it.getString("id"), words(it.opt("label")), it.optBoolean("checked")) },
                say = say?.let { s -> CardSay(words(s.opt("ask")), labels?.keys()?.asSequence()?.associateWith { labels.getString(it) }.orEmpty(),
                    s.optString("always").ifBlank { null }, s.optJSONArray("said")?.strings().orEmpty().toSet(),
                    title = words(s.opt("title")).ifBlank { null }, line = words(s.opt("line")).ifBlank { null }, acts = s.optJSONArray("acts")?.strings(), words = words(s.opt("words")).ifBlank { null }) },
                access = o.optString("access").ifBlank { null }, accessRow = o.optString("accessRow").ifBlank { null },
            ) to e.getJSONArray("drawn").objects().associate { it.getString("name") to it.getString("label") }
        }
        var shown by mutableStateOf(cards[0].first)
        var pressed: CardOption? = null
        var seen by mutableStateOf(emptySet<String>())
        compose.setContent { MossTheme(false) { key(shown.id) { Box(Modifier.height(1600.dp)) {
            CardView(shown, busy = false, note = null, onAnswer = { pressed = it }, onSettle = {}, boxesSeen = seen, onBoxSeen = { seen = seen + it }, accent = "coral")
        } } } }
        fun has(m: androidx.compose.ui.test.SemanticsMatcher) = compose.onAllNodes(m).fetchSemanticsNodes().isNotEmpty()
        fun settle() { compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }
        for ((card, labels) in cards) {
            seen = emptySet()
            shown = card
            settle()
            val name = "${card.id} ${card.heading()}"
            assertNull(name, card.broken)
            assertEquals("every part of $name", labels.keys.toList(), card.drawnNames())
            for ((field, label) in labels) assertEquals("$name $field", label, card.fieldLabel(field))
            assertTrue(name, has(hasText(Sealed.visible(card.heading()))))
            for (line in card.headLines()) assertTrue("$name $line", has(hasText(Sealed.visible((card.fields.getValue(line) as SealedValue.Text).text))))
            card.say?.line?.let { assertTrue("$name $it", has(hasText(Sealed.visible(it)))) }
            // A question about an app is the small card: its question and lines, and its other answers one press away.
            card.about()?.let { about ->
                for (line in if (about.does == null) about.lines else about.open) assertTrue("$name $line", has(hasText(Sealed.visible(line))))
                // Where every answer and every line stands in view there is nothing behind a press.
                if (card.options.any { it.more } || (about.does != null && about.lines.isNotEmpty())) compose.onNodeWithTag("more-options").performSemanticsAction(SemanticsActions.OnClick)
                compose.waitForIdle()
                settle()
                for (line in about.lines) assertTrue("$name $line", has(hasText(Sealed.visible(line))))
                for (option in card.options) {
                    pressed = null
                    compose.onNode(hasContentDescription(option.label) and androidx.compose.ui.test.hasClickAction() and androidx.compose.ui.test.isEnabled()).performSemanticsAction(SemanticsActions.OnClick)
                    compose.waitForIdle()
                    assertEquals(name, option, pressed)
                }
            }
            if (card.about() != null) continue
            // Each part is on the card: the heading, a line under it, a field in view or behind Details, or behind "Show everything".
            val acts = card.acts()
            for (field in acts) assertTrue("$name $field in view", has(hasTestTag("card-value:$field")))
            if (has(hasTestTag("details") and androidx.compose.ui.test.hasStateDescription("Closed"))) compose.onNodeWithTag("details").performSemanticsAction(SemanticsActions.OnClick)
            compose.waitForIdle()
            val body = card.bodyNames().toSet() + acts
            val top = card.headLines().toSet() + (if ((card.fields["title"] as? SealedValue.Text)?.text == card.heading()) setOf("title") else emptySet())
            assertEquals(name, card.drawnNames().toSet(), top + body + card.saidNames())
            for (field in body) assertTrue("$name $field", has(hasTestTag("card-value:$field")) && (field in acts && card.saysItself(field) || has(hasText(Sealed.visible(card.fieldLabel(field))))))
            // Opened and read, every answer answers as itself.
            while (true) {
                val more = compose.onAllNodes(hasText("Show all", substring = true) and androidx.compose.ui.test.hasClickAction())
                if (more.fetchSemanticsNodes().isEmpty()) break
                more[0].performSemanticsAction(SemanticsActions.OnClick)
                compose.waitForIdle()
            }
            for (n in 0 until 400) {
                val at = compose.onNodeWithTag("card-values").fetchSemanticsNode().config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) ?: break
                if (at.value() >= at.maxValue()) break
                compose.onNodeWithTag("card-values").performTouchInput { swipeUp() }
                compose.waitForIdle()
            }
            settle()
            for (option in card.options) {
                pressed = null
                val said = if (option.rememberAlways) "${option.label}, and remember" else option.label
                compose.onAllNodes(hasContentDescription(said) and androidx.compose.ui.test.hasClickAction() and androidx.compose.ui.test.isEnabled()).let { all ->
                    assertTrue("$name: $said takes an answer", all.fetchSemanticsNodes().isNotEmpty())
                    all[0].performSemanticsAction(SemanticsActions.OnClick)
                }
                compose.waitForIdle()
                assertEquals(name, option, pressed)
            }
            // The rest is one press away, each under its heading.
            if (card.behind().isNotEmpty()) {
                compose.onNodeWithTag("show-everything").performSemanticsAction(SemanticsActions.OnClick)
                compose.waitForIdle()
                for (field in card.behind()) assertTrue("$name $field", has(hasTestTag("card-value:$field")))
            }
        }
    }
}
