package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.settingsJson
import com.waifucave.moss.phone.model.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CodeConfigurationTest {
    @Test fun fencedSourceKeepsItsTextInEveryTheme() {
        val text = "val a = 2"
        fun draw(theme: String, dark: Boolean) = com.waifucave.moss.phone.ui.CodeColours.coloured(text, "kotlin", dark, androidx.compose.ui.graphics.Color.Gray, theme)
        for (dark in listOf(false, true)) {
            assertTrue(draw("plain", dark).spanStyles.isEmpty())
            val colours = listOf("theme", "warm", "cool", "strong").map {
                val block = draw(it, dark)
                assertEquals(text, block.text)
                block.spanStyles.first().item.color
            }
            assertEquals(4, colours.distinct().size)
        }
    }

    @Test fun onlyKnownNonsecretCodeValues() {
        fun setting(id: String, kind: String, value: SettingValue) = SettingsEntry(id, "models", id, apps = listOf("moss-code"), kind = kind, value = value)
        val plain = setting("plain", "text", SettingValue.Text("hello"))
        val result = JSONObject(settingsJson(listOf(plain, plain.copy(id = "bot", apps = listOf("moss")),
            plain.copy(id = "future", kind = "unknown"), plain.copy(id = "private", kind = "secret"),
            plain.copy(id = "status", kind = "state"), setting("yes", "toggle", SettingValue.Bool(true)),
            setting("nothing", "choice", SettingValue.Null), setting("amount", "number", SettingValue.Number(42.0)))))
        assertEquals(4, result.length())
        assertEquals("hello", result.getString("plain"))
        assertTrue(result.getBoolean("yes"))
        assertTrue(result.has("nothing") && result.isNull("nothing"))
        assertEquals(42, result.getInt("amount"))
    }
}
