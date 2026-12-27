package com.waifucave.moss.phone

import java.io.File
import org.junit.Assert.assertEquals

/** Compare the actual desktop key and complete sentences in both languages, including the slot positions. */
internal class DesktopWords(root: File) {
    private val source = File(root, "apps/moss/src/window/locales")
    private val en = File(source, "en.json").readText()
    private val ja = File(source, "ja.json").readText()
    private val phone = File(root, "apps/android/shared/src/main/assets/locales/ja.json").readText()

    // Plain JVM tests do not have Android's JSONObject. These sentences have no escapes.
    private fun read(json: String, key: String): String {
        val match = Regex(""""${Regex.escape(key)}"\s*:\s*"([^"\\]*)"""").find(json)
        return match?.groupValues?.get(1) ?: error("Missing or escaped sentence for $key")
    }

    private fun slots(value: String) = value.replace(Regex("""\{(?:who|code)?\}"""), "{0}")

    fun check(key: String, english: String) {
        assertEquals(key, slots(read(en, key)), slots(english))
        assertEquals(key, slots(read(ja, key)), read(phone, slots(english)))
    }
}
