package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.FakeScreenSamples
import com.waifucave.moss.phone.model.BotScreenNow
import com.waifucave.moss.phone.model.Pt
import com.waifucave.moss.phone.model.ScreenWorker
import com.waifucave.moss.phone.model.TabPiece
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.vm.ScreenDisplaysModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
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
        // The page stands in the whole app, with its heading and the tabs; the screen that was taken over fills the window.
        val tab = kind.startsWith("tab"); val taken = kind.startsWith("taken")
        val launch = FakeLaunch.of(Screen.conversation, scenario = if (kind == "nothing") Scenario.quiet else if (tab) Scenario.browserTab else Scenario.screenShare).still()
        val client = launch.client()
        val bot = runBlocking { client.bots()[0] }; val whose = if (kind == "takencode") "MOSS Code" else bot.name
        val still = (FakeScreenSamples.pieces()[1] as TabPiece.Frame).data
        val doing = if (kind == "long") "Choosing two seats beside each other on the train to the coast" else "Writing in Notes"
        if (kind != "nothing" && !tab) client.setBotScreen(bot.id, BotScreenNow(whole = true, app = "Notes", doing = doing, number = 1, picture = still, pointer = Pt(0.42, 0.55)))
        // At work where there is no screen to take over: the button isn't there.
        if (kind == "noscreen") client.screens.displays = emptyList()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, if (largest) 2f else 1f) {
                    if (taken) MossTheme(dark) { ScreenFlow(remember { ScreenDisplaysModel(client, null, ScreenWorker.OfBot(bot.id)) }, whose, title = phoneText("{0}’s screen", whose), leave = phoneText("Give back")) {} }
                    else MossApp(client, launch.launch, dark)
                }
            }
        }
        fun thereIs(tag: String) = compose.waitUntil(15_000) { compose.waitForIdle(); compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        if (taken) compose.waitUntil(15_000) { compose.waitForIdle(); compose.onAllNodesWithContentDescription("Keyboard").fetchSemanticsNodes().isNotEmpty() }
        else {
            for (tag in listOf("tab-More", "place-Screen")) { thereIs(tag); compose.onNodeWithTag(tag).performClick() }
            if (kind == "nothing") compose.waitUntil(15_000) { compose.waitForIdle(); compose.onAllNodesWithText("uses a tool that shows its work", substring = true).fetchSemanticsNodes().isNotEmpty() }
            else if (tab) {
                // The tab it works in: its picture and the same button; the stream starts with the press.
                thereIs("tab-take-over")
                assertTrue(client.watches.isEmpty())
                assertTrue("the button doesn't cover the picture", compose.onNodeWithTag("tab-picture").getUnclippedBoundsInRoot().bottom <= compose.onNodeWithTag("tab-take-over").getUnclippedBoundsInRoot().top)
                if (kind == "tabtaken") { compose.onNodeWithTag("tab-take-over").performClick(); thereIs("tab-give-back"); assertTrue(client.watches.single().held) }
            } else if (kind == "noscreen") {
                thereIs("bot-screen-line")
                assertTrue(compose.onAllNodesWithTag("screen-take-over").fetchSemanticsNodes().isEmpty())
            } else {
                thereIs("screen-take-over")
                val foot = compose.onNodeWithTag("screen-take-over").getUnclippedBoundsInRoot().top
                if (!largest) assertTrue("the button covers neither the picture nor the line", compose.onNodeWithTag("bot-screen-line").getUnclippedBoundsInRoot().bottom <= foot)
            }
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
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(listOf("page", "long", "noscreen", "nothing", "taken", "takencode", "tab", "tabtaken")) }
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
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = all(listOf("page", "long", "taken")) }
}
