package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.CodePage
import com.waifucave.moss.phone.model.ViewableTab
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.vm.OpenPanels
import com.waifucave.moss.phone.vm.PanelCalls
import com.waifucave.moss.phone.vm.PanelTab
import com.waifucave.moss.phone.vm.PluginPanel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Several of a session's panels are open at once, a plugin's among them. The iPhone's `SessionWorkTests` and `testSeveralPanelsStandSideBySide`. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class OpenPanelsTest(private val look: String) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun cases() = listOf("light", "dark", "ja", "largest").map { arrayOf<Any>(it) }
    }
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun oneThatIsClosedGivesWayToTheOneBesideItAndAPluginsGoesWithItsPlugin() {
        val open = OpenPanels()
        val files = PanelTab.Own(CodePage.Files)
        val board = PanelTab.Added(PluginPanel("mcp-board#board", "Task board", "mcp-board"))
        open.know(listOf(board.panel))
        listOf(files, PanelTab.Own(CodePage.Terminal), board, files).forEach(open::shows)
        assertEquals(listOf(files, PanelTab.Own(CodePage.Terminal), board), open.tabs)
        assertEquals(PanelTab.Own(CodePage.Terminal), open.close(files))
        assertEquals(PanelTab.Own(CodePage.Terminal), open.close(board))
        open.shows(board)
        open.know(emptyList())
        assertEquals(listOf<PanelTab>(PanelTab.Own(CodePage.Terminal)), open.tabs)
        assertNull(open.close(PanelTab.Own(CodePage.Terminal)))
    }

    @Test fun aPluginsPanelIsOpenedAtThePagesSizeAndWatchedAsATab() = runBlocking {
        val request = PanelCalls.open("c3", "mcp-board#board", 380, 90)
        assertEquals(280, request.params.getInt("height"))
        val tab = FakeEngineClient(Scenario.work).host(request)
        assertEquals("Task board" to ViewableTab.Owner.Other, tab.title to tab.owner)
        assertEquals(380 to 280, tab.width to tab.height)
    }

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun aPressGoesFromOneToTheOther() {
        val scale = if (look == "largest") 2f else 1f
        compose.runOnUiThread {
            compose.activity.actionBar?.hide()
            if (scale != 1f) compose.activity.resources.let { r ->
                @Suppress("DEPRECATION")
                r.updateConfiguration(android.content.res.Configuration(r.configuration).apply { fontScale = scale }, r.displayMetrics)
            }
        }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.work, openID = "c3").still()
        val fake = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { Themed(look == "dark", scale) { MossCodeApp(fake, launch.launch, look == "dark") } }
        }
        fun waitTag(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        fun menu(row: String) {
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNode(hasText(row) and hasAnyAncestor(isPopup())).performScrollTo().performClick()
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
        menu("Files")
        waitTag("panel-Files")
        compose.onNodeWithTag("panel-tabs").assertDoesNotExist()
        compose.onNodeWithText("Done").performClick()
        menu("Session tools")
        waitTag("tool-plugin-mcp-board#board")
        compose.onNodeWithTag("tool-plugin-mcp-board#board").performScrollTo().performClick()
        waitTag("plugin-panel")
        waitTag("tab-take-over")
        compose.onNodeWithTag("panel-tab-mcp-board#board").assertIsSelected()
        compose.waitForIdle()
        if (look == "ja") { compose.runOnIdle { PhoneWords.choose("ja") }; compose.waitForIdle() }
        captureScreenRoboImage("build/outputs/roborazzi/code-panels-plugin-$look.png")
        compose.onNodeWithTag("panel-tab-Files").performClick()
        waitTag("panel-Files")
        compose.onNodeWithTag("plugin-panel").assertDoesNotExist()
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-panels-files-$look.png")
        compose.onNodeWithTag("panel-tab-close").performClick()
        waitTag("plugin-panel")
        compose.onNodeWithTag("panel-tabs").assertDoesNotExist()
        if (look == "ja") compose.runOnIdle { PhoneWords.choose("system") }
    }
}

/** A tablet on its side: a panel stands beside the chat, which stays in use. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w1280dp-h800dp-land-hdpi")
class PanelsBesideTheChatTest(private val look: String) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun cases() = listOf("light", "dark", "ja", "largest").map { arrayOf<Any>(it) }
    }
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun theyStandInAColumnWithOneRowOverThem() {
        val scale = if (look == "largest") 2f else 1f
        compose.runOnUiThread {
            compose.activity.actionBar?.hide()
            if (scale != 1f) compose.activity.resources.let { r ->
                @Suppress("DEPRECATION")
                r.updateConfiguration(android.content.res.Configuration(r.configuration).apply { fontScale = scale }, r.displayMetrics)
            }
        }
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.work, openID = "c3").still()
        val fake = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { Themed(look == "dark", scale) { MossCodeApp(fake, launch.launch, look == "dark") } }
        }
        fun waitTag(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        fun menu(row: String) {
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNode(hasText(row) and hasAnyAncestor(isPopup())).performScrollTo().performClick()
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Session actions").fetchSemanticsNodes().isNotEmpty() }
        menu("Files")
        waitTag("panel-column")
        waitTag("panel-Files")
        compose.onNodeWithTag("panel-tab-Files").assertIsSelected()
        compose.onNodeWithText("Done").assertDoesNotExist()
        compose.onNodeWithTag("composer-input", useUnmergedTree = true).assertIsDisplayed()
        menu("Session tools")
        waitTag("tool-plugin-mcp-board#board")
        compose.onNodeWithTag("tool-plugin-mcp-board#board").performScrollTo().performClick()
        waitTag("plugin-panel")
        waitTag("tab-take-over")
        compose.waitForIdle()
        if (look == "ja") { compose.runOnIdle { PhoneWords.choose("ja") }; compose.waitForIdle() }
        captureScreenRoboImage("build/outputs/roborazzi/code-tablet-panels-$look.png")
        compose.onNodeWithTag("panel-tab-Files").performClick()
        waitTag("panel-Files")
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/code-tablet-panels-files-$look.png")
        if (look == "ja") { compose.runOnIdle { PhoneWords.choose("system") }; compose.waitForIdle() }
        compose.onNodeWithContentDescription("Hide the panel").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("panel-column").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("composer-input", useUnmergedTree = true).assertIsDisplayed()
    }
}
