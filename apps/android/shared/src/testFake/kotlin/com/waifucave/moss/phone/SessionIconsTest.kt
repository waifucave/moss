package com.waifucave.moss.phone

import androidx.compose.ui.graphics.toArgb
import com.waifucave.moss.phone.ui.ShardGeometry
import androidx.compose.ui.graphics.vector.PathParser
import com.waifucave.moss.phone.model.SessionIcons
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** The 24 icons and a session's default pick: the same on the desktop, the iPhone and here. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class SessionIconsTest {
    @Test fun everyShardVertexAndSeamMatchesTheDesktopFixtures() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "packages/plugin-sdk/test/fixtures/shard-bots-golden.json") }.first { it.isFile }
        val fixtures = JSONObject(file.readText()).getJSONObject("svgs")
        for (seed in fixtures.keys()) {
            for ((size, cut) in mapOf("16" to "tiny", "24" to "small", "40" to "mid", "64" to "full")) {
                val svg = fixtures.getJSONObject(seed).getString(size)
                val shard = ShardGeometry(seed, cut)
                val label = "$seed at $size"
                val seam = svg.substringAfter("fill=\"#").take(6).toInt(16)
                assertEquals(label, seam, shard.color.toArgb() and 0xffffff)
                val expected = Regex("""[ML]([0-9.]+) ([0-9.]+)""").findAll(svg).toList()
                val vertices = shard.back + shard.parts.flatMap { it.first }
                assertEquals(label, expected.size, vertices.size)
                vertices.forEachIndexed { index, p ->
                    val (_, x, y) = expected[index].groupValues
                    assertEquals("$label x $index", x.toDouble(), p.x + 500, .050001)
                    assertEquals("$label y $index", y.toDouble(), p.y + 500, .050001)
                }
            }
        }
    }

    @Test fun fnv1aOfTheEmptyTextAndOfAAreTheKnownValues() {
        assertEquals(0x811c9dc5L, SessionIcons.fnv1a32(""))
        assertEquals(0xe40c292cL, SessionIcons.fnv1a32("a"))
    }

    @Test fun theDefaultIconIsTheIdsAtTheHashModuloTwentyFourInTheFilesOrder() {
        assertEquals(24, SessionIcons.ids.size)
        for ((id, icon) in listOf("c1" to "cloud", "c2" to "star", "c3" to "camera", "s_alpha" to "code", "session-0001" to "cloud", "m17" to "rocket")) {
            assertEquals(id, icon, SessionIcons.defaultId(id))
        }
        // It is the bytes of the text in UTF-8, not its characters.
        assertEquals(SessionIcons.ids[(SessionIcons.fnv1a32("é") % 24).toInt()], SessionIcons.defaultId("é"))
    }

    @Test fun aKnownIconIsKeptAndAnUnknownOneFallsBackToTheDefaultPick() {
        assertEquals("rocket", SessionIcons.shown("rocket", "c1"))
        assertEquals("cloud", SessionIcons.shown("not-an-icon", "c1"))
        assertEquals("cloud", SessionIcons.shown(null, "c1"))
    }

    /** The canonical file, found from the test's working directory up (the module's own folder in Gradle). */
    private fun canonical(): File {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            val f = File(dir, "packages/plugin-sdk/src/ui/session-icons/session-icons.json")
            if (f.isFile) return f
            dir = dir.parentFile
        }
        throw AssertionError("the canonical session-icons.json was not found above ${File("").absolutePath}")
    }

    @Test fun theAndroidCopyEqualsTheCanonicalFile() {
        val json = JSONObject(canonical().readText())
        val icons = json.getJSONArray("icons")
        assertEquals("the file's version", 1, json.getInt("version"))
        assertEquals("the number of icons, run apps/android/scripts/gen_session_icons.py", icons.length(), SessionIcons.all.size)
        for (i in 0 until icons.length()) {
            val o = icons.getJSONObject(i)
            val mine = SessionIcons.all[i]
            assertEquals("icon $i's id (the order matters: the default pick depends on it)", o.getString("id"), mine.id)
            val paths = o.getJSONArray("paths")
            assertEquals("${mine.id}'s paths", (0 until paths.length()).map { paths.getString(it) }, mine.paths)
            val circles = o.optJSONArray("circles")
            val want = (0 until (circles?.length() ?: 0)).map { c -> circles!!.getJSONObject(c).let { Triple(it.getDouble("cx"), it.getDouble("cy"), it.getDouble("r")) } }
            assertEquals("${mine.id}'s circles", want, mine.circles.map { Triple(it.cx, it.cy, it.r) })
        }
    }

    @Test fun everyIconParsesAndStaysInsideTheGrid() {
        for (d in SessionIcons.all) {
            assertTrue("${d.id} has lines", d.paths.isNotEmpty() || d.circles.isNotEmpty())
            for (p in d.paths) {
                val b = PathParser().parsePathString(p).toPath().getBounds()
                assertTrue("${d.id} $p: $b", b.left >= -1f && b.top >= -1f && b.right <= 25f && b.bottom <= 25f && (b.width > 0f || b.height > 0f))
            }
            for (c in d.circles) assertTrue("${d.id} circle", c.cx - c.r >= 0 && c.cx + c.r <= 24 && c.cy - c.r >= 0 && c.cy + c.r <= 24)
        }
    }
}
