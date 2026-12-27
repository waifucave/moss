package com.waifucave.moss.phone

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.Sample
import java.io.File
import kotlin.math.abs
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A bot's name reads before its face, which shines through the pill it stands on: every colour a face can have, light and dark, and the white face
 * (the brightest in the dark) in every material and shape. Measured as on the iPhone (`NameContrast.swift`): the name is drawn once more to know which
 * pixel is a letter, and the letters' own colour is held against EVERY spot of ground within 4 dp of them; the worst one counts.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class NameContrastTest(private val name: String, private val face: BotFaceSpec, private val dark: Boolean, private val letters: Float) {
    companion object {
        private const val NEEDED = 4.5
        private val colours = listOf("ink", "gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris")

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun cases(): List<Array<Any>> = buildList {
            fun one(name: String, color: String, dark: Boolean, shape: String = "drop", material: String? = null, letters: Float = 1f) =
                add(arrayOf<Any>(name, BotFaceSpec(shape = shape, color = color, eyes = "round", seed = 777, material = material), dark, letters))
            for (dark in listOf(false, true)) {
                val look = if (dark) "dark" else "light"
                for (colour in colours) one("$look-$colour", colour, dark)
                one("$look-largest-ink", "ink", dark, letters = 2f)
            }
            for (material in listOf("glow", "clay", "glass", "fold")) one("dark-ink-$material", "ink", true, material = material)
            for (shape in listOf("ball", "dome", "bowl", "pill", "loaf", "tile", "peak", "gem", "cup")) one("dark-ink-$shape", "ink", true, shape = shape)
        }
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** The sample environment with Alpha in the face under test. */
    private class Wearing(own: Sample, face: BotFaceSpec) : Sample by own {
        override val bots: List<Bot> = own.bots.map { if (it.id == "alpha") it.copy(face = face) else it }
    }

    @Test fun theNameReadsBeforeTheFace() {
        val l = FakeLaunch.of(Screen.conversation).still()
        val launch = l.launch.copy(sample = Wearing(l.launch.sample!!, face))
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides compose.activity,
                LocalDensity provides Density(LocalDensity.current.density, letters),
            ) {
                val client = remember { l.client().also { it.wear("alpha", face) } }
                MossApp(client, launch, dark)
            }
        }
        compose.waitUntil(20_000) { compose.onAllNodes(hasTestTag("conversation-list")).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()

        val node = compose.onNode(hasTestTag("name") and hasAnyAncestor(hasTestTag("bot-top-title")), useUnmergedTree = true).fetchSemanticsNode()
        val text = mutableListOf<TextLayoutResult>().also { node.config[SemanticsActions.GetTextLayoutResult].action!!(it) }.first()
        val shot = compose.onRoot().captureToImage()
        keep(shot, compose.onNodeWithTag("bot-top-title").fetchSemanticsNode().boundsInRoot)
        val at = node.positionInRoot
        val read = read(text, at.x.toInt(), at.y.toInt(), shot.toPixelMap())
        println("NAME bar $name: ${read ?: "the letters weren't found"}")
        assertTrue("$name: the letters weren't found", read != null)
        assertTrue("$name: ${read!!}", read.worst >= NEEDED)
    }

    private class Reading(val worst: Double, val ink: Color, val ground: Color, val spots: Int) {
        private fun Color.rgb() = listOf(red, green, blue).map { (it * 255).toInt() }
        override fun toString() = "worst ${"%.1f".format(worst)} to 1; letters ${ink.rgb()}, ground there ${ground.rgb()}, $spots spots read"
    }

    private fun read(text: TextLayoutResult, left: Int, top: Int, shot: PixelMap): Reading? {
        val density = compose.activity.resources.displayMetrics.density
        val margin = (4 * density).toInt(); val rim = 2
        val w = text.size.width + 2 * margin; val h = text.size.height + 2 * margin
        val drawn = ImageBitmap(w, h)
        Canvas(drawn).apply { translate(margin.toFloat(), margin.toFloat()); text.multiParagraph.paint(this, Color.White) }
        val mask = drawn.toPixelMap()
        val core = mutableListOf<IntArray>(); val letter = Array(h) { BooleanArray(w) }
        for (y in 0 until h) for (x in 0 until w) {
            val a = mask[x, y].alpha
            letter[y][x] = a > .02f
            if (a > .95f) core += intArrayOf(x, y)
        }
        if (core.size <= 40) return null
        fun near(x: Int, y: Int, by: Int): Boolean {
            for (j in maxOf(0, y - by)..minOf(h - 1, y + by)) for (i in maxOf(0, x - by)..minOf(w - 1, x + by)) if (letter[j][i]) return true
            return false
        }
        fun spot(p: IntArray) = shot[left - margin + p[0], top - margin + p[1]]
        fun middle(of: (Color) -> Float) = core.map { of(spot(it)) }.sorted()[core.size / 2]
        val ink = Color(middle { it.red }, middle { it.green }, middle { it.blue })
        // The letters are of one colour; where they aren't, something else was found.
        val same = core.count { p -> spot(p).let { abs(it.red - ink.red) < .063f && abs(it.green - ink.green) < .063f && abs(it.blue - ink.blue) < .063f } }
        if (same < 0.9 * core.size) return null
        val light = ink.luminance()
        var worst = Double.MAX_VALUE; var ground = ink; var spots = 0
        for (y in 0 until h) for (x in 0 until w) if (!near(x, y, rim) && near(x, y, margin)) {
            val here = spot(intArrayOf(x, y)); val g = here.luminance()
            val r = (maxOf(light, g) + 0.05) / (minOf(light, g) + 0.05)
            spots++
            if (r < worst) { worst = r; ground = here }
        }
        return if (spots == 0) null else Reading(worst, ink, ground, spots)
    }

    /** The face and its name, among the pictures of the run. */
    private fun keep(shot: ImageBitmap, bar: Rect) {
        val cut = Bitmap.createBitmap(shot.asAndroidBitmap(), bar.left.toInt(), bar.top.toInt(), bar.width.toInt(), bar.height.toInt())
        val file = File("build/outputs/roborazzi/name-$name.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { cut.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
