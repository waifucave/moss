package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeScreenSamples
import com.waifucave.moss.phone.model.BotScreenNow
import com.waifucave.moss.phone.model.Pt
import com.waifucave.moss.phone.model.TabPiece
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.BotScreenModel
import com.waifucave.moss.phone.vm.ScreenDisplaysModel
import kotlinx.coroutines.runBlocking
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Locale
import java.util.TimeZone

/** A bot's screen, light and dark, at normal and at the largest letters: `bot-screen-<kind>-<way>-<letters>-<look>.png`. */
abstract class BotScreenPictures(private val kind: String, private val dark: Boolean, private val largest: Boolean, private val way: String) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun fixedClockFace() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        Locale.setDefault(Locale.US)
    }

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun picture() {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val client = FakeEngineClient(Scenario.screenShare)
        val still = (FakeScreenSamples.pieces()[1] as TabPiece.Frame).data
        val bot = runBlocking { client.bots()[0] }
        client.setBotScreen(bot.id, BotScreenNow(whole = true, app = "Notes", doing = if (kind == "long") "Choosing two seats beside each other on the train to the coast" else "Writing in Notes", number = 1, picture = still, pointer = Pt(0.42, 0.55)))
        compose.setContent {
            Themed(dark, if (largest) 2f else 1f) {
                if (kind != "taken") {
                    val screen = remember { BotScreenModel(bot, client) }
                    LaunchedEffect(screen) { screen.look(); screen.learn() }
                    Column(Modifier.fillMaxSize().background(MossTheme.colors.background).padding(horizontal = 19.dp, vertical = 40.dp)) { BotAtWork(screen); Spacer(Modifier.weight(1f)); if (screen.canTakeOver) TakeOver {} }
                } else ScreenFlow(remember { ScreenDisplaysModel(client, null, bot.id) }, bot.name, leave = "Give back") {}
            }
        }
        compose.waitUntil(15_000) {
            compose.waitForIdle()
            (if (kind != "taken") compose.onAllNodesWithTag("screen-take-over") else compose.onAllNodesWithContentDescription("Keyboard")).fetchSemanticsNodes().isNotEmpty()
        }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/bot-screen-$kind-$way-${if (largest) "largest" else "normal"}-${if (dark) "dark" else "light"}.png")
    }
}

private fun all(kinds: List<String>): List<Array<Any>> = kinds.flatMap { k -> listOf(false, true).flatMap { dark -> listOf(arrayOf<Any>(k, dark, false), arrayOf<Any>(k, dark, true)) } }

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotScreenPicturesUprightTest(kind: String, dark: Boolean, largest: Boolean) : BotScreenPictures(kind, dark, largest, "upright") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(listOf("page", "long", "taken")) }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w915dp-h412dp-land-xxhdpi")
class BotScreenPicturesSideTest(kind: String, dark: Boolean, largest: Boolean) : BotScreenPictures(kind, dark, largest, "side") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(listOf("taken")) }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w320dp-h568dp-xhdpi")
class BotScreenPicturesSmallTest(kind: String, dark: Boolean, largest: Boolean) : BotScreenPictures(kind, dark, largest, "small") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(listOf("page")) }
}
