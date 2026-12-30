package com.waifucave.moss.phone

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.AnswerReport
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Before the first message: where it goes, with a yes, once on a phone. And "Report this answer". */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class WhereMessagesGoTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val prefs get() = compose.activity.getSharedPreferences("moss.phone", Context.MODE_PRIVATE)
    @Before fun fresh() { prefs.edit().clear().commit(); compose.runOnUiThread { compose.activity.actionBar?.hide() } }
    @After fun ownWords() = PhoneWords.choose("system")
    private fun picture(name: String) = captureScreenRoboImage("build/outputs/roborazzi/$name.png")

    /** What the test's own activity doesn't bring, and nothing that moves for ever. */
    @Composable private fun Alone(content: @Composable () -> Unit) =
        CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true, content = content)

    /** As a person has it: no sample, so the page is asked. */
    private fun real(code: Boolean) {
        val client = FakeEngineClient(Scenario.quiet)
        compose.setContent { Alone { if (code) MossCodeApp(client, AppLaunch(still = true)) else MossApp(client, AppLaunch(still = true)) } }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("messages-go-agree").fetchSemanticsNodes().isNotEmpty() || compose.onAllNodesWithTag("composer-input", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun asksOnce(code: Boolean) {
        real(code)
        compose.onNodeWithText("Where your messages go").assertIsDisplayed()
        assertEquals("nothing can be written yet", 0, compose.onAllNodesWithTag("composer-input", useUnmergedTree = true).fetchSemanticsNodes().size)
        // The opening lies over the page for a moment and takes what is pressed.
        compose.waitUntil(20_000) { compose.onNodeWithTag("messages-go-agree").performClick(); WhereMessagesGo.agreed(compose.activity) }
        compose.waitForIdle()
        compose.onNodeWithTag("messages-go-agree").assertDoesNotExist()
        assertTrue(WhereMessagesGo.agreed(compose.activity))
    }
    @Test fun mossAsksOnce() = asksOnce(false)
    @Test fun codeAsksOnce() = asksOnce(true)

    @Test fun aPhoneThatAgreedIsNotAskedAgain() {
        WhereMessagesGo.agree(compose.activity)
        real(code = false)
        compose.onNodeWithTag("messages-go-agree").assertDoesNotExist()
    }

    private fun page(code: Boolean, dark: Boolean, largest: Boolean = false, japanese: Boolean = false) {
        compose.setContent { Themed(dark, if (largest) 2f else 1f) { Alone { MossTheme(dark) { WhereMessagesGoPage(if (code) PhoneApp.code else PhoneApp.moss) {} } } } }
        if (japanese) compose.runOnIdle { PhoneWords.choose("ja") }
        compose.waitForIdle()
        picture("notice-${if (code) "code" else "moss"}-android-${if (largest) "largest-" else ""}${if (japanese) "ja-" else ""}${if (dark) "dark" else "light"}")
        compose.onNodeWithTag("messages-go-agree").performScrollTo().assertIsDisplayed()
    }
    @Test fun light() = page(false, false)
    @Test fun dark() = page(false, true)
    @Test fun codeLight() = page(true, false)
    @Test fun codeDark() = page(true, true)
    @Test fun largestLight() = page(false, false, largest = true)
    @Test fun largestDark() = page(true, true, largest = true)
    @Test fun japanese() = page(false, false, japanese = true)
    @Test fun japaneseLargest() = page(false, false, largest = true, japanese = true)

    // The report.

    @Test fun anAnswerIsReportedFromItsMenu() {
        val launch = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = Scenario.quiet, scrollTop = true).still()
        val client = launch.client()
        compose.setContent { Themed(false, 1f) { Alone { MossApp(client, launch.launch, false) } } }
        compose.waitForIdle()
        compose.onAllNodes(SemanticsMatcher("an answer's own actions") { n ->
            n.config.getOrNull(androidx.compose.ui.semantics.SemanticsActions.CustomActions)?.any { it.label == AnswerReport.TITLE } == true })[0].assertExists()
        compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { longClick() }
        compose.waitForIdle()
        assertEquals("not on the person's own words", 0, compose.onAllNodesWithText(AnswerReport.TITLE).fetchSemanticsNodes().size)
    }

    private fun sheet(to: String = "https://reports.example/", dark: Boolean = false, largest: Boolean = false, japanese: Boolean = false, takes: Boolean = true): MutableList<AnswerReport> {
        val sent = mutableListOf<AnswerReport>()
        // A sheet is a window of its own and takes the size of letters from the activity.
        if (largest) compose.runOnUiThread { compose.activity.resources.run { @Suppress("DEPRECATION") updateConfiguration(android.content.res.Configuration(configuration).apply { fontScale = 2f }, displayMetrics) } }
        compose.setContent { Themed(dark, if (largest) 2f else 1f) { MossTheme(dark) { ReportAnswerSheet(PhoneApp.moss, to, "The train leaves at 9:12, and the ticket is 24 euros.", { sent += it; takes }) {} } } }
        if (japanese) compose.runOnIdle { PhoneWords.choose("ja") }
        compose.waitForIdle()
        return sent
    }

    @Test fun aReportSaysWhereItGoesAndCarriesTheAnswerAndTheWords() {
        val sent = sheet()
        compose.onNodeWithText("This answer and your words go to reports.example.").assertExists()
        compose.onNodeWithTag("report-words").performTextInput("The time is wrong")
        picture("report-moss-android-light")
        compose.onNodeWithTag("report-send").performScrollTo().performClick()
        compose.onNodeWithTag("report-sent").assertExists()
        val report = JSONObject(sent.single().json())
        assertEquals(setOf("app", "version", "answer", "words"), report.keys().asSequence().toSet())
        assertEquals("The time is wrong", report.getString("words"))
    }
    @Test fun aReportThatWasNotTakenSaysSoAndCanBeSentAgain() {
        val sent = sheet(takes = false)
        compose.onNodeWithTag("report-send").performScrollTo().performClick()
        compose.onNodeWithTag("report-failed").assertExists()
        compose.onNodeWithTag("report-send").performScrollTo().performClick()
        assertEquals(2, sent.size)
    }
    @Test fun reportDark() { sheet(dark = true); picture("report-moss-android-dark") }
    @Test fun reportLargest() { sheet(largest = true); picture("report-moss-android-largest-light") }
    @Test fun reportJapanese() { sheet(japanese = true); picture("report-moss-android-ja-light") }

    @Test fun withoutAnAddressNothingCanBeReported() {
        var offered: Any? = "unset"
        compose.setContent { MossTheme(false) { ReportsAnswers(PhoneApp.moss, address = "") { offered = LocalReportAnswer.current } } }
        compose.waitForIdle()
        assertNull(offered)
        for (address in listOf("", "http://reports.example/", "reports.example")) assertNull(AnswerReport.address(address))
        assertEquals("reports.example", AnswerReport.said("https://reports.example/answers"))
        assertEquals("answers@reports.example", AnswerReport.said("mailto:answers@reports.example?subject=x"))
    }
}
