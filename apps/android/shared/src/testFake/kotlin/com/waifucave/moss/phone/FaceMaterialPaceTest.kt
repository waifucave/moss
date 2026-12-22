package com.waifucave.moss.phone

import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import com.waifucave.moss.phone.face.LivingBots
import com.waifucave.moss.phone.ui.FaceGlow
import kotlin.system.measureNanoTime
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Measure the moving body on the native software canvas, separate from the display cadence. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class FaceMaterialPaceTest {
    @Test fun movingBodyCost() {
        val kit = LivingBots
        val bot = kit.makeBot("tile", "tile", "coral", "round", "steady")
        val outline = Path().apply {
            bot.outline.forEachIndexed { index, p ->
                if (index == 0) moveTo(p[0].toFloat(), p[1].toFloat()) else lineTo(p[0].toFloat(), p[1].toFloat())
            }
            close()
        }
        val scope = CanvasDrawScope()
        for (size in listOf(24, 120)) {
            val canvas = Canvas(ImageBitmap(size, size))
            val bounds = Size(size.toFloat(), size.toFloat())
            val density = Density(1f)
            for (material in listOf("glow", "clay", "glass", "fold")) {
                val paint = requireNotNull(FaceGlow.forMaterial(material, outline.getBounds()))
                val life = kit.wake(bot, "thinking")
                fun frame() {
                    kit.step(bot, life, 1.0 / 30)
                    val pose = kit.poseOf(bot, life, size.toDouble())
                    scope.draw(density, LayoutDirection.Ltr, canvas, bounds) {
                        withTransform({
                            scale(size / 1000f, size / 1000f, androidx.compose.ui.geometry.Offset.Zero)
                            translate(pose.x.toFloat(), pose.y.toFloat())
                            rotate(Math.toDegrees(pose.roll).toFloat(), androidx.compose.ui.geometry.Offset.Zero)
                            scale(pose.sx.toFloat(), pose.sy.toFloat(), androidx.compose.ui.geometry.Offset.Zero)
                            translate(-500f, -pose.foot.toFloat())
                        }) { paint.draw(this, outline, pose.fill) }
                    }
                }
                repeat(30) { frame() }
                val samples = List(120) { measureNanoTime { frame() } }.sorted()
                assertTrue(samples[60] > 0)
                println("FACE_COST $material size=$size pose and body raster microseconds median=${samples[60] / 1000} p95=${samples[113] / 1000}")
            }
        }
    }
}
