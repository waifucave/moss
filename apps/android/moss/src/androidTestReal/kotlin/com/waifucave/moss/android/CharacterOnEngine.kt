package com.waifucave.moss.android

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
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

    /** How many clearly different colours stand in the middle of `circle`, each in more than a few of its pixels. */
    private fun colours(screen: Bitmap, circle: Rect): Int {
        val seen = HashMap<Int, Int>(); val inset = circle.width / 5
        val soft = screen.copy(Bitmap.Config.ARGB_8888, false)
        for (y in (circle.top + inset).toInt() until (circle.bottom - inset).toInt()) for (x in (circle.left + inset).toInt() until (circle.right - inset).toInt()) {
            val p = soft.getPixel(x, y)
            seen.merge((Color.red(p) shr 5 shl 6) or (Color.green(p) shr 5 shl 3) or (Color.blue(p) shr 5), 1, Int::plus)
        }
        // (One pixel in seventy: 20 of the circle at the top on a screen of one pixel to a point, 8 of the one in the panel.)
        val few = seen.values.sum() / 70; val many = seen.count { it.value > few }
        Log.i("MossE2E", "$many colours in the circle")
        return many
    }

    private fun node(of: AccessibilityNodeInfo?, fits: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? =
        if (of == null || fits(of)) of else (0 until of.childCount).firstNotNullOfOrNull { node(of.getChild(it), fits) }
    /** The app's time goes on under the rule only as it is told to. */
    private fun waits(ms: Long) { val until = SystemClock.uptimeMillis() + ms; while (SystemClock.uptimeMillis() < until) { compose.mainClock.advanceTimeBy(48); SystemClock.sleep(48) } }
    /** Her row in the side panel shows the same drawing, and it moves. (Read as a person's screen reader does: while she moves the screen is never idle, which is
     *  what the rule waits for.) */
    private fun inThePanel(dir: File, figure: String, says: String, name: String) {
        fun find(fits: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
            val until = SystemClock.uptimeMillis() + 30_000
            while (SystemClock.uptimeMillis() < until) { node(ui.rootInActiveWindow, fits)?.let { return it }; waits(300) }
            throw AssertionError("not on the screen ($says)")
        }
        compose.mainClock.autoAdvance = false
        find { it.contentDescription?.toString() == "Open the side panel" }.let { door -> generateSequence(door) { it.parent }.first { it.isClickable }.performAction(AccessibilityNodeInfo.ACTION_CLICK) }
        waits(4_000)
        val place = android.graphics.Rect().also { find { n -> n.contentDescription?.startsWith("$name, ") == true }.getBoundsInScreen(it) }
        // (Her circle has 40 points of the row's 56.)
        val inset = place.width() / 7f; val at = Rect(place.left + inset, place.top + inset, place.right - inset, place.bottom - inset); val first = ui.takeScreenshot()
        File(dir, "moss-engine-character-$figure-panel.png").outputStream().use { check(first.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        val colours = colours(first, at)
        assertTrue("her circle in the panel is empty ($says): $colours colours", colours >= 4)
        fun circle(b: Bitmap) = Bitmap.createBitmap(b.copy(Bitmap.Config.ARGB_8888, false), at.left.toInt(), at.top.toInt(), at.width.toInt(), at.height.toInt())
        val until = SystemClock.uptimeMillis() + 15_000; var moved = false
        while (!moved && SystemClock.uptimeMillis() < until) { waits(500); moved = !circle(ui.takeScreenshot()).sameAs(circle(first)) }
        assertTrue("she doesn't move in the panel ($says)", moved)
        Log.i("MossE2E", "a bot's character moves in the side panel: $says")
    }

    fun standsAtTheTop(context: Context, name: String, bot: String) {
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        val scale = String(shell("settings get global animator_duration_scale")).trim()
        try {
            // (Where the emulator has no animations she stands still, as for a person who turned them off.)
            shell("settings put global animator_duration_scale 1")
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
                    if (!dark) try { inThePanel(dir, if (figure == "alpha") "2d" else "3d", says, name) } finally { compose.mainClock.autoAdvance = true }
                }
            }
        } finally {
            shell("cmd uimode night no")
            shell(if (scale == "null") "settings delete global animator_duration_scale" else "settings put global animator_duration_scale $scale")
            Runner.json("/character?bot=$bot")
        }
    }
}
