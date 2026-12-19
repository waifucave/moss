package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class CanvasGraphTest {
    @Test fun thePersonalShardUsesTheLibraryDefault() {
        assertEquals("session-5", personalShardSeed())
    }

    @Test fun onlyKnownConnectionsAreDrawnAndSlotsDoNotShift() = runTest {
        val c = FakeEngineClient()
        val directory = c.codeDirectory()
        val graph = canvasGraph(c.sessions(), c.bots(), directory)
        assertTrue(CanvasLine("bot:alpha", "c1", false) in graph.lines)
        assertTrue(CanvasLine("c1", "c2", false) in graph.lines)
        assertTrue(CanvasLine("c1", "sub:c1:check", false) in graph.lines)
        assertTrue(CanvasLine("c2", "c3", true) in graph.lines)
        val slots = CanvasSlots()
        val initial = slots.place(graph.blocks)
        assertEquals(initial.size, initial.values.distinct().size)
        assertEquals(initial, slots.place(graph.blocks.reversed()))
        val noLinks = canvasGraph(c.sessions(), emptyList(), CodeDirectory())
        assertTrue(noLinks.lines.isEmpty())
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class CodeTabsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun open(): FakeEngineClient {
        val launch = FakeLaunch.of(scenario = FakeEngineClient.Scenario.longNames).still()
        val c = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossCodeApp(c, launch.launch, false)
            }
        }
        compose.waitForIdle()
        return c
    }

    @Test fun homeStartsEmptyAndSendsExactlyOnceOnRequest() {
        val c = open()
        assertTrue(c.started.isEmpty())
        compose.onNodeWithTag("new-prompt").performTextInput("Check the docs")
        compose.onNodeWithContentDescription("Start and send").performClick()
        compose.waitForIdle()
        assertEquals(1, c.started.size)
        assertEquals("Check the docs", c.sent.single().second)
        compose.onNodeWithTag("session-top").assertIsDisplayed()
    }

    @Test fun canvasPanAndZoomSurviveATabSwitch() {
        open()
        compose.onNodeWithTag("tab-Canvas").performClick()
        val canvas = compose.onNodeWithTag("session-canvas")
        val block = compose.onNodeWithTag("block-c7", useUnmergedTree = true)
        val before = block.fetchSemanticsNode().boundsInRoot.right
        canvas.performTouchInput { swipeLeft(startX = right * .8f, endX = right * .65f, durationMillis = 300) }
        assertTrue(block.fetchSemanticsNode().boundsInRoot.right < before)
        fun zoom() = canvas.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription]
        val initial = zoom()
        canvas.performTouchInput {
            val step = androidx.compose.ui.geometry.Offset(width * .025f, 0f)
            down(0, center - step * 6f)
            down(1, center + step * 6f)
            repeat(6) { i ->
                updatePointerTo(0, center - step * (7f + i))
                updatePointerTo(1, center + step * (7f + i))
                move()
            }
            up(0)
            up(1)
        }
        val changed = zoom()
        assertNotEquals(initial, changed)
        compose.onNodeWithTag("tab-Home").performClick()
        compose.onNodeWithTag("tab-Canvas").performClick()
        assertEquals(changed, zoom())
    }

    @Test fun canvasAndProjectsKeepTheirOwnState() {
        val c = open()
        compose.onNodeWithTag("tab-Canvas").performClick()
        compose.onNodeWithTag("session-canvas").assertIsDisplayed()
        compose.onNodeWithTag("tab-Environments").performClick()
        compose.onNodeWithTag("environment-Mac mini").performClick()
        compose.onNodeWithTag("project-list").assertIsDisplayed()
        compose.onNodeWithTag("tab-Home").performClick()
        compose.onNodeWithTag("new-prompt").assertIsDisplayed()
        compose.onNodeWithTag("tab-Environments").performClick()
        compose.onNodeWithTag("environment-Mac mini").assertIsSelected()
        compose.onNodeWithTag("project-session-c1").assertDoesNotExist()
        compose.onNodeWithTag("project-session-ln3").assertIsDisplayed().performClick()
        compose.onNodeWithTag("session-top").assertIsDisplayed()
        assertTrue(c.started.isEmpty())
    }
}
