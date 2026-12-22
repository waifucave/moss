package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.openui.VisualLibrary
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/**
 * The phone's library and the desktop's catalogue hold the same 24 components under the same names, with the same props in
 * the same order, the same descriptions, groups and root (plugins/moss/plugins/conversation/openui-spec.json is the desktop's
 * own export). Where the phone's parser takes a wider or differently ordered type for a slot, the type text differs and the
 * row below names it; prop names, their order and which are optional never differ.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class VisualSpecTest {
    private fun specFile(): File {
        var dir: File? = File(System.getProperty("user.dir")!!).absoluteFile
        while (dir != null) {
            val f = File(dir, "plugins/moss/plugins/conversation/openui-spec.json")
            if (f.isFile) return f
            dir = dir.parentFile
        }
        error("openui-spec.json was not found above ${System.getProperty("user.dir")}")
    }

    private val desktop = JSONObject(specFile().readText())
    private val phone = JSONObject(VisualLibrary.library.specJson)

    /** Slots whose type text the phone writes differently (a wider child list, a number-or-text value). */
    private val typeDiffers = setOf("Card", "Stack", "Stat", "Table", "Series", "Input", "FormControl")

    private fun names(o: JSONObject): List<String> = o.keys().asSequence().toList()

    /** `Name(a: t, b?: t)` as (name, optional) pairs; commas inside brackets, braces and quotes don't split. */
    private fun props(signature: String): List<Pair<String, Boolean>> {
        val inner = signature.substringAfter('(').substringBeforeLast(')')
        val parts = ArrayList<String>()
        var depth = 0; var quote = false; var from = 0
        for ((i, ch) in inner.withIndex()) {
            when {
                ch == '"' -> quote = !quote
                quote -> {}
                ch == '(' || ch == '[' || ch == '{' || ch == '<' -> depth++
                ch == ')' || ch == ']' || ch == '}' || ch == '>' -> depth--
                ch == ',' && depth == 0 -> { parts.add(inner.substring(from, i)); from = i + 1 }
            }
        }
        if (inner.isNotBlank()) parts.add(inner.substring(from))
        return parts.map { p -> val head = p.substringBefore(':').trim(); head.removeSuffix("?") to head.endsWith("?") }
    }

    @Test fun theRootIsTheDesktops() {
        assertEquals(desktop.getString("root"), phone.getString("root"))
    }

    @Test fun the24ComponentsHaveTheDesktopsNamesInItsOrder() {
        val want = names(desktop.getJSONObject("components"))
        assertEquals(24, want.size)
        // The library lists a model (Series, Option) right after the first component that uses it, so those two sit one place
        // earlier than in the desktop's list; every other component keeps the desktop's order.
        val models = setOf("Series", "Option")
        val got = names(phone.getJSONObject("components"))
        assertEquals(want.toSet(), got.toSet())
        assertEquals(want.filter { it !in models }, got.filter { it !in models })
        assertEquals(want.toSet(), VisualLibrary.library.componentNames.toSet())
    }

    @Test fun propsKeepTheDesktopsNamesOrderAndOptionality() {
        val d = desktop.getJSONObject("components"); val p = phone.getJSONObject("components")
        for (name in names(d)) {
            assertEquals("props of $name", props(d.getJSONObject(name).getString("signature")), props(p.getJSONObject(name).getString("signature")))
            assertEquals("props of $name by the library", props(d.getJSONObject(name).getString("signature")).map { it.first }, VisualLibrary.library.component(name)!!.props)
        }
    }

    @Test fun signaturesAreTheDesktopsExceptWhereAWiderSlotIsNamed() {
        val d = desktop.getJSONObject("components"); val p = phone.getJSONObject("components")
        for (name in names(d)) {
            val want = d.getJSONObject(name).getString("signature"); val got = p.getJSONObject(name).getString("signature")
            if (want != got) println("SPEC signature of $name\n  desktop: $want\n  phone:   $got")
            if (name !in typeDiffers) assertEquals("signature of $name", want, got)
        }
    }

    @Test fun descriptionsAreTheDesktops() {
        val d = desktop.getJSONObject("components"); val p = phone.getJSONObject("components")
        for (name in names(d)) assertEquals("description of $name", d.getJSONObject(name).getString("description"), p.getJSONObject(name).getString("description"))
    }

    @Test fun theThreeGroupsAreTheDesktops() {
        val d = desktop.getJSONArray("componentGroups"); val p = phone.getJSONArray("componentGroups")
        assertEquals(3, d.length())
        assertEquals(d.length(), p.length())
        for (i in 0 until d.length()) {
            assertEquals(d.getJSONObject(i).getString("name"), p.getJSONObject(i).getString("name"))
            assertEquals(d.getJSONObject(i).getJSONArray("components").toString(), p.getJSONObject(i).getJSONArray("components").toString())
        }
        assertTrue(phone.getString("root") == "Card")
    }
}
