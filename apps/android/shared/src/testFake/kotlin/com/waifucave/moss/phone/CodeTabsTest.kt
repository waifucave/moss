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

    @Test fun theShardFollowsThePairedAccountAndNeverShowsItsRawText() = runTest {
        val fake = FakeEngineClient()
        val entry = SettingsEntry("plugin:moss/shell.appearance.shard", "appearance", "Shard",
            apps = listOf("moss-code"), kind = "text", belongs = SettingBelongs.Person, value = SettingValue.Text("Garden"))
        val client = object : EngineClient by fake {
            override suspend fun settingsList(computer: String?) = listOf(
                SettingsComputerList("Other", "remote", false, true, entries = listOf(entry.copy(value = SettingValue.Text("Other")))),
                SettingsComputerList("Studio", "self", true, true, entries = listOf(entry)))
        }
        val model = com.waifucave.moss.phone.vm.SettingsModel(client, "1", PhoneApp.code)
        model.reloadSettings()
        model.selectedEnvironment = "Other"
        assertEquals("Garden", model.shardText)
        assertTrue(model.appSections.none { group -> group.entries.any { it.id == entry.id } })
    }

    @Test fun liveLinksStayBoundedAndReconcileAfterReconnect() {
        val links = CanvasLinks()
        for (kind in listOf("message", "spawn", "report")) {
            links.receive(requireNotNull(liveSessionLink("session", kind, "a", "b")))
        }
        assertEquals(listOf("a" to "b"), links.pairs)
        assertNull(liveSessionLink("user", "message", "a", "b"))
        assertNull(liveSessionLink("session", "unknown", "a", "b"))
        assertNull(liveSessionLink("session", "report", "a", "a"))
        assertNull(liveSessionLink("session", "report", "../a", "b"))
        repeat(1030) { links.receive(EngineEvent.SessionLink("a", "s$it")) }
        assertEquals(1024, links.pairs.size)
        assertEquals("a" to "s1029", links.pairs.first())
        links.snapshot(CodeDirectory())
        assertEquals(1024, links.pairs.size)
        links.snapshot(CodeDirectory(pairs = listOf("x" to "y", "x" to "y", "x" to "x"), linksAvailable = true))
        assertEquals(listOf("x" to "y"), links.pairs)
        links.remove("y")
        assertTrue(links.pairs.isEmpty())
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

    @Test fun creatorSavesAnAccountDesignAndProtectsNewerChanges() = runTest {
        val fake = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        val model = com.waifucave.moss.phone.vm.SettingsModel(fake, "1", PhoneApp.code)
        model.load()
        assertTrue(model.canSaveShard)
        val before = readShard(model.shardText)
        val next = ShardDesign("Garden", "disc", 5, "#E76F81")
        fake.refuseNextSetting = "Offline"
        assertFalse(model.saveShard(next, before))
        assertEquals(before, readShard(model.shardText))
        assertTrue(model.saveShard(next, before))
        assertEquals(next, readShard(model.shardText))
        assertFalse(model.saveShard(ShardDesign("stale"), before))
        assertEquals(1, fake.settingsSetCalls.size)
        assertNull(ShardDesign("x".repeat(8192)).wire())
        assertNull(next.copy(pieces = 7).wire())
        val history = (1..10).fold(emptyList<ShardDesign>()) { old, i ->
            shardHistory(ShardDesign("v$i"), old, ShardDesign("v" + (i + 1)))
        }
        assertEquals(listOf("v10", "v9", "v8", "v7", "v6"), history.map { it.seed })
    }

    @Test fun creatorDesignUsesValidatedShapePiecesAndSeam() {
        val design = readShard("""{"seed":"mine","shape":"egg","pieces":4,"seam":"#ff8a10"}""")
        assertEquals(ShardDesign("mine", "egg", 4, "#ff8a10"), design)
        val geometry = ShardGeometry(design.seed, "full", design)
        assertEquals(4, geometry.parts.size)
        assertEquals(androidx.compose.ui.graphics.Color(0xffff8a10L), geometry.color)
        assertEquals(ShardDesign("mine"), readShard("""{"seed":"mine","shape":"unknown","pieces":8,"seam":"other"}"""))
        assertEquals(ShardDesign("mine"), readShard("mine"))
        assertEquals(ShardDesign(), readShard("{"))
        assertEquals(ShardDesign(), readShard("z".repeat(8193)))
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

    @Test fun liveLinkAppearsOnceAndReconnectRestoresTheSnapshot() {
        val c = open()
        compose.onNodeWithTag("tab-Canvas").performClick()
        fun count() = compose.onNodeWithTag("session-canvas").fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription]
            .substringAfter(", ").substringBefore(" ").toInt()
        val initial = count()
        compose.runOnIdle { c.linkSessions("c6", "c7"); c.linkSessions("c7", "c6") }
        assertEquals(initial + 1, count())
        compose.runOnIdle { c.setConnection(ConnectionState.Connected) }
        assertEquals(initial, count())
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

    @Test fun theFirstTabIsThePersonsShardAndStaysSoOnTheOthers() {
        open()
        for (tab in listOf("Home", "Canvas", "Environments")) {
            compose.onNodeWithTag("tab-$tab").performClick().assertIsSelected()
            compose.onNodeWithTag("tab-shard", useUnmergedTree = true).assertIsDisplayed()
        }
    }

    @Test fun canvasAndProjectsKeepTheirOwnState() {
        val c = open()
        compose.onNodeWithTag("tab-Canvas").performClick()
        compose.onNodeWithTag("session-canvas").assertIsDisplayed()
        compose.onNodeWithTag("tab-Environments").performClick().assertIsSelected()
        compose.onNodeWithTag("tab-Canvas").assertIsNotSelected()
        compose.onNodeWithTag("environment-Mac mini").performClick()
        compose.onNodeWithTag("project-list").assertIsDisplayed()
        compose.onNodeWithTag("tab-Home").performClick()
        compose.onNodeWithTag("new-prompt").assertIsDisplayed()
        compose.onNodeWithTag("tab-Environments").performClick().assertIsSelected()
        compose.onNodeWithTag("tab-Canvas").assertIsNotSelected()
        compose.onNodeWithTag("environment-Mac mini").assertIsSelected()
        compose.onNodeWithTag("project-session-c1").assertDoesNotExist()
        compose.onNodeWithTag("project-session-ln3").assertIsDisplayed().performClick()
        compose.onNodeWithTag("session-top").assertIsDisplayed()
        assertTrue(c.started.isEmpty())
    }
}
