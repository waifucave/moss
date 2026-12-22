package com.waifucave.moss.phone

import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import com.waifucave.moss.phone.ui.MossIcon
import com.waifucave.moss.phone.ui.MossToolData
import com.waifucave.moss.phone.ui.ToolLayers
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Draw with the same Compose paths and transforms as a live tool call, with a fixed clock. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class ToolGlyphDrawingTest {
    @Test fun rollingOutputStaysInTheScreenAndBothLoopsReturnToTheirStartingPixels() {
        val terminal = ToolLayers(MossIcon.Terminal)
        val pointer = ToolLayers(MossIcon.ComputerUse)
        for (density in listOf(2, 3)) {
            val side = 18 * density
            val bounds = Size(side.toFloat(), side.toFloat())
            fun frame(layers: ToolLayers, ms: Int): IntArray {
                val image = ImageBitmap(side, side)
                CanvasDrawScope().draw(Density(density.toFloat()), LayoutDirection.Ltr, Canvas(image), bounds) {
                    layers.draw(this, Color.Black, ms.toFloat())
                }
                val pixels = IntArray(side * side)
                image.readPixels(pixels)
                return pixels
            }
            val start = frame(terminal, 0)
            val first = frame(terminal, 480)
            val second = frame(terminal, 720)
            assertFalse(start.contentEquals(first))
            assertFalse(first.contentEquals(second))
            assertFalse(start.contentEquals(second))
            val margin = (MossToolData.TERMINAL_INSET * side / MossIcon.GRID).toInt()
            for (at in listOf(340, 480, 600, 720, 880, 920)) {
                val moving = frame(terminal, at)
                for (i in moving.indices) {
                    if (i % side !in margin until side - margin || i / side !in margin until side - margin)
                        assertEquals("Frame moved at ${at}ms", start[i], moving[i])
                }
            }
            assertArrayEquals(start, frame(terminal, 1120))
            assertArrayEquals(start, frame(terminal, terminal.duration))
            val home = frame(pointer, 0)
            assertFalse(home.contentEquals(frame(pointer, 900)))
            assertArrayEquals(home, frame(pointer, pointer.duration))
        }
    }
}
