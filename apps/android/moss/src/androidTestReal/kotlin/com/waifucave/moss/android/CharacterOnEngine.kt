package com.waifucave.moss.android

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.assertTrue

/** A bot that has the repository's figure, on the runner's engine and in the app's own screen: she stands at the top of its chat, a 2D one and a 3D one,
 *  drawn by the page the environment brings. */
class CharacterOnEngine(private val compose: ComposeTestRule) {
    private val ui = InstrumentationRegistry.getInstrumentation().uiAutomation
    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }

    /** How many clearly different colours stand in the middle of `circle`, each in more than a few pixels. */
    private fun colours(screen: Bitmap, circle: Rect): Int {
        val seen = HashMap<Int, Int>(); val inset = circle.width / 5
        val soft = screen.copy(Bitmap.Config.ARGB_8888, false)
        for (y in (circle.top + inset).toInt() until (circle.bottom - inset).toInt()) for (x in (circle.left + inset).toInt() until (circle.right - inset).toInt()) {
            val p = soft.getPixel(x, y)
            seen.merge((Color.red(p) shr 5 shl 6) or (Color.green(p) shr 5 shl 3) or (Color.blue(p) shr 5), 1, Int::plus)
        }
        Log.i("MossE2E", "${seen.count { it.value > 20 }} colours in the circle")
        return seen.count { it.value > 20 }
    }

    fun standsAtTheTop(context: Context, name: String, bot: String) {
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        try {
            for ((figure, says, dark) in listOf(Triple("alpha", "MOSS", false), Triple("alpha", "MOSS", true), Triple("alpha-vrm", "MOSS (3D)", false), Triple("alpha-vrm", "MOSS (3D)", true))) {
                Runner.json("/character?bot=$bot&figure=$figure")
                shell("cmd uimode night ${if (dark) "yes" else "no"}")
                ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).use {
                    val top = hasTestTag("bot-top-title") and hasContentDescription(name)
                    compose.waitUntil(90_000) { compose.onAllNodes(top).fetchSemanticsNodes().isNotEmpty() }
                    compose.waitUntil(120_000) { compose.onAllNodes(top and hasStateDescription(says)).fetchSemanticsNodes().isNotEmpty() }
                    compose.waitForIdle()
                    SystemClock.sleep(1_000)
                    val picture = ui.takeScreenshot()
                    File(dir, "moss-engine-character-${if (figure == "alpha") "2d" else "3d"}-${if (dark) "dark" else "light"}.png").outputStream().use { check(picture.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                    // What a person sees, not what the page says of itself: her picture in the circle, never the empty ground of it.
                    val colours = colours(picture, compose.onNode(hasTestTag("bot-character"), useUnmergedTree = true).fetchSemanticsNode().boundsInWindow)
                    assertTrue("the circle is empty ($says, dark $dark): $colours colours", colours >= 4)
                    Log.i("MossE2E", "a bot's character stands at the top of its chat: $says")
                }
            }
        } finally {
            shell("cmd uimode night no")
            Runner.json("/character?bot=$bot")
        }
    }
}
