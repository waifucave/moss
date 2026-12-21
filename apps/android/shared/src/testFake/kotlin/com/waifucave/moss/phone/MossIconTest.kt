package com.waifucave.moss.phone

import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.VectorPath
import com.waifucave.moss.phone.ui.MossIcon
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MossIconTest {
    @Test fun everyVectorUsesTheKitPathAndStroke() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "packages/plugin-sdk/src/ui/icons/icons.json") }.first { it.isFile }
        val source = JSONObject(file.readText())
        val drawings = source.getJSONObject("paths")
        assertEquals(drawings.keys().asSequence().toSet(), MossIcon.entries.map { it.id }.toSet())
        for (icon in MossIcon.entries) {
            assertEquals(icon.id, drawings.getString(icon.id), icon.pathData)
            val image = icon.vector
            assertSame(image, icon.vector)
            assertEquals(icon.id, image.defaultWidth, image.defaultHeight)
            assertEquals(icon.id, source.getDouble("grid").toFloat(), image.viewportWidth, 0f)
            assertEquals(icon.id, image.viewportWidth, image.viewportHeight, 0f)
            val path = image.root[0] as VectorPath
            assertTrue(icon.id, path.pathData.isNotEmpty())
            assertEquals(icon.id, source.getDouble("stroke").toFloat(), path.strokeLineWidth, 0f)
            assertEquals(icon.id, StrokeCap.Round, path.strokeLineCap)
            assertEquals(icon.id, StrokeJoin.Round, path.strokeLineJoin)
        }
    }
}
