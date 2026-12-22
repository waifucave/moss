package com.waifucave.moss.phone

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** A reply's interface takes every colour from the theme: no colour literal in the OpenUI folder. */
class VisualSourceScanTest {
    private fun folder(): File {
        var dir: File? = File(System.getProperty("user.dir")!!).absoluteFile
        while (dir != null) {
            val f = File(dir, "src/main/kotlin/com/waifucave/moss/phone/ui/openui")
            if (f.isDirectory) return f
            val g = File(dir, "shared/src/main/kotlin/com/waifucave/moss/phone/ui/openui")
            if (g.isDirectory) return g
            dir = dir.parentFile
        }
        error("the openui folder was not found above ${System.getProperty("user.dir")}")
    }

    @Test fun noColourLiteralsInTheOpenUiFolder() {
        val files = folder().listFiles { f -> f.extension == "kt" }!!.toList()
        assertEquals(true, files.size >= 7)
        val literal = Regex("""Color\s*\(\s*0x|Color\.(Red|Green|Blue|Black|White|Gray|Yellow|Cyan|Magenta)\b|#[0-9a-fA-F]{6,8}\b""")
        val found = files.flatMap { f -> f.readLines().withIndex().filter { literal.containsMatchIn(it.value) }.map { "${f.name}:${it.index + 1}" } }
        assertEquals(emptyList<String>(), found)
    }
}
