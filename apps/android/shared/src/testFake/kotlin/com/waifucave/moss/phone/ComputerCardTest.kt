package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import java.util.Locale
import java.util.TimeZone
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The computer in use: the thinking bubble closes round its screen and is the last thing in the chat while a bot or a coding session is at it. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class ComputerCardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun open(code: Boolean = false, scenario: Scenario = Scenario.computer, set: FakeEngineClient.() -> Unit = {}): FakeEngineClient {
        val l = FakeLaunch.of(if (code) Screen.session else Screen.conversation, scenario = scenario, openID = if (code) "c2" else "ember").still()
        val c = l.client().apply(set)
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { if (code) MossCodeApp(c, l.launch, false) else MossApp(c, l.launch, false) }
        }
        compose.waitForIdle()
        return c
    }
    // (The card reads as one element: its picture is found inside it.)
    private fun has(m: SemanticsMatcher) = compose.onAllNodes(m, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun card(words: String) = compose.waitUntil(15_000) { compose.waitForIdle(); has(hasTestTag("computer-card") and hasContentDescription(words, substring = true)) }

    @Test fun itIsLastInTheChatAsWideAsItAndGoneWhenTheBotIsDone() {
        val c = open()
        card("Ember is using Studio")
        compose.runOnIdle { c.step("s_ember", "Choosing the seats") }
        compose.waitUntil(15_000) { compose.waitForIdle(); has(hasTestTag("thinking-bubble")) && has(hasTestTag("computer-card-picture")) }
        val card = compose.onNodeWithTag("computer-card").getUnclippedBoundsInRoot()
        val line = compose.onNodeWithTag("thinking-bubble", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val picture = compose.onNodeWithTag("computer-card-picture", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("its line is on top, in it", line.top == card.top && line.left == card.left && line.bottom <= picture.top)
        assertTrue("the picture goes to its foot, from edge to edge", picture.bottom == card.bottom && picture.left == card.left && picture.right == card.right)
        assertEquals("no environment is named on it", 0, compose.onAllNodesWithText("Studio", substring = true, useUnmergedTree = true).fetchSemanticsNodes().size)
        assertTrue("as wide as the chat", card.right - card.left > 412.dp - 48.dp)
        // What is said meanwhile comes in over it.
        compose.runOnIdle { c.reply("s_ember", "There are two seats beside each other.") }
        compose.waitForIdle()
        assertTrue(compose.onNodeWithTag("computer-card").getUnclippedBoundsInRoot().top >= compose.onNodeWithText("There are two seats beside each other.").getUnclippedBoundsInRoot().bottom)
        compose.runOnIdle { c.finishTurn("s_ember", "Booked."); c.endWork(ScreenWorker.OfBot("ember")) }
        compose.waitUntil(15_000) { compose.waitForIdle(); !has(hasTestTag("computer-card")) }
    }

    /** Before the first picture it is the thinking bubble as it always is, without a rim; then the rim goes round the line and the screen. */
    @Test fun theRimIsThereOnlyWithAPicture() {
        val work = ScreenWork(ScreenWorker.OfBot("ember"), SampleData.computerName, doing = "Looking for a train on Coast Railway", picture = 2)
        val c = open { setWork(work.copy(picture = null)) }
        compose.runOnIdle { c.step("s_ember", "Choosing the seats") }
        card("Ember is using Studio")
        // How far the middle of its leading edge is from its ground, well inside it. (An edge that is drawn soft is a step or two off by itself.)
        fun edge(): Int = compose.onNodeWithTag("computer-card").captureToImage().asAndroidBitmap().let { kotlin.math.abs((it.getPixel(0, 48) and 0xff) - (it.getPixel(16, 48) and 0xff)) }
        val plain = compose.onNodeWithTag("computer-card").getUnclippedBoundsInRoot()
        assertFalse(has(hasTestTag("computer-card-picture")))
        assertTrue("as wide as its words", plain.right - plain.left < 300.dp)
        assertTrue("no rim: ${edge()}", edge() <= 3)
        compose.runOnIdle { c.setWork(work, (FakeScreenSamples.pieces(1440, 900)[1] as TabPiece.Frame).data) }
        compose.waitUntil(15_000) { compose.waitForIdle(); has(hasTestTag("computer-card-picture")) }
        assertTrue("a rim: ${edge()}", edge() >= 8)
        val line = compose.onNodeWithTag("thinking-bubble", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertEquals("the line is as high as the bubble alone", (plain.bottom - plain.top).value, (line.bottom - line.top).value, 1f)
    }

    /** While somebody has control the line says who, whole with the largest letters too. */
    @Test fun whoeverHasControlIsOnTheLine() {
        org.robolectric.RuntimeEnvironment.setFontScale(2f)
        val c = open()
        card("Ember is using Studio")
        compose.runOnIdle { c.setWork(ScreenWork(ScreenWorker.OfBot("ember"), SampleData.computerName, picture = 2, taken = ScreenWork.Taken(by = "iPad")), (FakeScreenSamples.pieces(1440, 900)[1] as TabPiece.Frame).data) }
        card("Your iPad has control of Studio")
        val drawn = compose.onNodeWithTag("thinking-bubble", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("it goes on in the next line", drawn.bottom - drawn.top > 90.dp)
    }

    @Test fun aPressOpensThePageWhereThePersonTakesOver() {
        open()
        card("Ember is using Studio: Looking for a train on Coast Railway")
        compose.onNodeWithTag("computer-card").assertHasClickAction().performClick()
        compose.waitUntil(15_000) { compose.waitForIdle(); has(hasTestTag("screen-take-over")) }
        compose.onNodeWithText("Ember’s screen").assertIsDisplayed()
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitUntil(15_000) { compose.waitForIdle(); !has(hasTestTag("screen-take-over")) }
        compose.onNodeWithTag("computer-card").assertIsDisplayed()
    }

    @Test fun aCodingSessionHasItUnderItsAgentsNameUntilItsTurnEnds() {
        val c = open(code = true)
        card(" is using Studio")
        compose.runOnIdle { c.finishTurn("c2", "Two seats can be picked."); c.endWork(ScreenWorker.OfSession("c2")) }
        compose.waitUntil(15_000) { compose.waitForIdle(); !has(hasTestTag("computer-card")) }
    }

    /** One that doesn't know the calls. */
    @Test fun anOlderEnvironmentShowsNoCard() {
        val c = open(code = true, scenario = Scenario.quiet) { olderScreens = true }
        compose.runOnIdle { c.startTurn("c2") }
        compose.mainClock.advanceTimeBy(6_000)
        compose.waitForIdle()
        compose.onNodeWithTag("computer-card").assertDoesNotExist()
    }
}

/** The card in each of its states, light and dark: `computer-card-<app>-<state>-<letters>-<look>.png`. */
abstract class ComputerCardPictures(private val state: String, private val code: Boolean, private val dark: Boolean, private val largest: Boolean, private val device: String) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun fixedClockFace() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        Locale.setDefault(Locale.US)
    }

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun picture() {
        // The page opens in a window of its own, which takes the letters' size from the phone, not from what the test puts round the app.
        if (largest) org.robolectric.RuntimeEnvironment.setFontScale(2f)
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(if (code) Screen.session else Screen.conversation, scenario = Scenario.computer, openID = if (code) "c2" else "ember").still()
        val client = launch.client()
        fun at(width: Int = 1440, height: Int = 900) = (FakeScreenSamples.pieces(width, height)[1] as TabPiece.Frame).data
        val work = ScreenWork(if (code) ScreenWorker.OfSession("c2") else ScreenWorker.OfBot("ember"), SampleData.computerName, doing = "Looking for a train on Coast Railway", picture = 2)
        when (state) {
            "waiting" -> client.setWork(work.copy(picture = null))
            "browser" -> client.setWork(work.copy(on = ScreenWork.On.browser), at())
            "held" -> client.setWork(work.copy(taken = ScreenWork.Taken(mine = true)), at())
            "other", "page-other" -> client.setWork(work.copy(taken = ScreenWork.Taken(by = "iPad")), at())
            "tall" -> client.setWork(work.copy(on = ScreenWork.On.app, app = "Notes", doing = "Writing in Notes"), at(600, 1000))
        }
        val previous = PhoneWords.choice
        try {
            compose.setContent {
                CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                    Themed(dark, if (largest) 2f else 1f) { if (code) MossCodeApp(client, launch.launch, dark) else MossApp(client, launch.launch, dark) }
                }
            }
            // The app reads the kept choice as it starts, so Japanese is chosen after that.
            if (state == "japanese") compose.runOnIdle { PhoneWords.choose("ja") }
            compose.waitForIdle()
            if (!code) compose.runOnIdle { client.step("s_ember", "Looking for a train on Coast Railway") }
            fun thereIs(tag: String) = compose.waitUntil(15_000) { compose.waitForIdle(); compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
            thereIs(if (state == "waiting") "computer-card" else "computer-card-picture")
            if (state.startsWith("page")) {
                compose.onNodeWithTag("computer-card").performClick()
                thereIs(if (state == "page") "screen-take-over" else "bot-screen-line")
                val letters = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
                compose.onNodeWithTag("bot-screen-line").performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(letters) }
                assertEquals("the page has the phone's letters", if (largest) 2f else 1f, letters.single().layoutInput.density.fontScale)
                if (largest || state == "page-other") assertFalse("the whole sentence stands", letters.single().hasVisualOverflow)
            }
            compose.mainClock.advanceTimeBy(1_000)
            compose.waitForIdle()
            if (state == "japanese") compose.onNodeWithTag("computer-card").assertContentDescriptionContains("を使", substring = true)
            captureScreenRoboImage("build/outputs/roborazzi/computer-card-${if (code) "code" else "moss"}-$state$device-${if (largest) "largest" else "normal"}-${if (dark) "dark" else "light"}.png")
        } finally { compose.runOnIdle { PhoneWords.choose(previous) } }
    }
}

private fun each(states: List<String>, largest: List<Boolean> = listOf(false, true)): List<Array<Any>> =
    states.flatMap { s -> listOf(false, true).flatMap { code -> listOf(false, true).flatMap { dark -> largest.map { arrayOf<Any>(s, code, dark, it) } } } }

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class ComputerCardPicturesTest(state: String, code: Boolean, dark: Boolean, largest: Boolean) : ComputerCardPictures(state, code, dark, largest, "") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = each(listOf("using", "waiting", "browser", "held", "other", "tall", "japanese", "page", "page-other")) }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w320dp-h568dp-xhdpi")
class ComputerCardPicturesSmallTest(state: String, code: Boolean, dark: Boolean, largest: Boolean) : ComputerCardPictures(state, code, dark, largest, "-small") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = each(listOf("using", "other", "page-other")) }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w1280dp-h800dp-land-xhdpi")
class ComputerCardPicturesTabletTest(state: String, code: Boolean, dark: Boolean, largest: Boolean) : ComputerCardPictures(state, code, dark, largest, "-tablet") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun pictures() = each(listOf("using"), listOf(false)) }
}
