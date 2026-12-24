package com.waifucave.moss.phone

import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import com.waifucave.moss.phone.ui.MossIcon
import com.waifucave.moss.phone.ui.SolidSign
import com.waifucave.moss.phone.ui.botTabs
import com.waifucave.moss.phone.ui.codeTabs
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The chosen tab's sign is solid on both apps' rows, with the small details left open, as on the iPhone. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class TabSignTest {
    /** Whether the sign has ink at a place of its 24 by 24 grid. */
    private fun ink(icon: MossIcon): (Double, Double) -> Boolean {
        val side = 240
        val image = ImageBitmap(side, side)
        CanvasDrawScope().draw(Density(1f), LayoutDirection.Ltr, Canvas(image), Size(side.toFloat(), side.toFloat())) { SolidSign(icon).draw(this, Color.Black) }
        val pixels = IntArray(side * side)
        image.readPixels(pixels)
        return { x, y -> (pixels[(y * 10).toInt() * side + (x * 10).toInt()] ushr 24) > 128 }
    }

    @Test fun theShapesAreFilled() {
        val canvas = ink(MossIcon.Canvas); val monitor = ink(MossIcon.Monitor)
        assertTrue("a block of the canvas", canvas(6.5, 6.5)); assertFalse("between its blocks", canvas(12.0, 3.0))
        assertTrue("the screen", monitor(12.0, 10.0)); assertTrue("its foot", monitor(12.0, 20.1)); assertFalse("beside its foot", monitor(4.0, 20.1))
    }

    @Test fun theSmallDetailsStayOpen() {
        val chat = ink(MossIcon.Chat); val folder = ink(MossIcon.Folder); val calendar = ink(MossIcon.Calendar)
        assertTrue(chat(12.0, 6.0)); assertFalse("its first line", chat(12.0, 9.0))
        assertTrue(folder(12.0, 15.0)); assertFalse("its line", folder(10.0, 10.9))
        assertTrue(calendar(12.0, 18.0)); assertFalse("its line", calendar(12.0, 10.6))
    }

    @Test fun everyTabHasASign() { for (tab in botTabs + codeTabs) SolidSign(tab.icon) }
}
