package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeComposer
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.model.PermissionLevel
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The approval level of a coding session and the effort slider: what the phone sends, says and shows. */
class ComposerControlsLogicTest {
    private fun model(c: FakeEngineClient, mutate: (com.waifucave.moss.phone.model.SessionRow) -> com.waifucave.moss.phone.model.SessionRow = { it }) =
        ConversationModel(ConversationModel.Source.OfSession(mutate(SampleData.sessions.first { it.id == "c2" })), c)

    @Test fun selectingAModeRefreshesTheCheckedRowForThisSession() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.loadComposer()
        val before = requireNotNull(m.offers)
        m.setMode(before.modes.single { it.id == "Plan" })
        val after = requireNotNull(m.offers)
        assertEquals("Plan", after.modes.single { it.selected }.id)
        assertEquals(before.model, after.model)
        assertEquals(before.effort, after.effort)
        assertEquals("ask-risky", m.level)
    }

    /** While it plans the level names the one it goes on with; the plan's box changes that, and fully automatic only once confirmed. */
    @Test fun aSessionThatPlansKeepsTheLevelItGoesOnWith() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.loadComposer()
        m.setPermission(PermissionLevel.Ask)
        m.setPermission(PermissionLevel.Plan)
        assertEquals(PermissionLevel.Plan to PermissionLevel.Ask, PermissionLevel.of(m.level) to PermissionLevel.then(m.level))
        m.setPlanThen(PermissionLevel.Automatic)
        assertEquals(PermissionLevel.Ask, PermissionLevel.then(m.level))
        m.setPlanThen(PermissionLevel.Automatic, confirmed = true)
        assertEquals(PermissionLevel.Automatic, PermissionLevel.then(m.level))
        assertEquals(listOf("ask" to false, "plan" to false, "plan:automatic" to true), c.levelCalls.map { it.second to it.third })
        assertNull(PermissionLevel.then("ask"))
    }

    @Test fun retryPreservesSessionChoicesAndMessageIdentity() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.loadComposer()
        m.setModel(requireNotNull(m.offers).models.first())
        m.setEffort("medium")
        m.setPermission(PermissionLevel.Ask)
        val before = requireNotNull(m.offers)
        m.draft = "Continue"
        c.failNext = IllegalStateException("Offline")
        assertFalse(m.send())
        val failed = requireNotNull(m.failedSend)
        m.retry()
        assertEquals(failed.second, c.sent.single().third)
        assertEquals(before.model, m.offers?.model)
        assertEquals("medium", m.offers?.effort)
        assertEquals(PermissionLevel.Ask.id, m.level)
        assertEquals(1, c.levelCalls.size)
    }

    @Test fun theFiveLevelsAreInTheDesktopsOrderAndOnlyFullyAutomaticAsksFirst() {
        assertEquals(listOf("plan", "read-only", "ask", "ask-risky", "accept-edits", "automatic"), PermissionLevel.values().map { it.id })
        assertEquals(listOf(PermissionLevel.Automatic), PermissionLevel.values().filter { it.needsConfirmation })
        for (l in PermissionLevel.values()) assertEquals(l, PermissionLevel.of(l.id))
    }

    @Test fun anAbsentOrUnknownLevelIsNoneAndTheSessionFollowsItsComputer() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        assertNull(PermissionLevel.of(null))
        assertNull(PermissionLevel.of("from-a-newer-engine"))
        assertNull(PermissionLevel.of("bypass"))
        val absent = model(c) { it.copy(level = null) }
        assertNull(absent.level)
        val unknown = model(c) { it.copy(level = "from-a-newer-engine") }
        assertNull(unknown.level)
        assertEquals("Same as Studio", PermissionLevel.followsLine(absent.computerName))
        assertEquals("Same as your environment", PermissionLevel.followsLine(null))
        assertEquals("ask-risky", model(c).level)
    }

    @Test fun loweringDuringATurnSaysNothingAboutTheTurnsEnd() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        c.send("c2", "go", "x")                         // a turn starts
        m.setPermission(PermissionLevel.Ask)
        assertNull(m.permissionNote)
        assertEquals("ask", m.level)
    }

    @Test fun raisingDuringATurnSaysItAppliesWhenTheTurnEnds() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        c.send("c2", "go", "x")
        m.setPermission(PermissionLevel.AcceptEdits)
        assertEquals("Applies when this turn ends.", m.permissionNote)
    }

    @Test fun raisingWithNoTurnRunningAppliesAtOnceAndSaysNothing() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.setPermission(PermissionLevel.AcceptEdits)
        assertNull(m.permissionNote)
    }

    @Test fun fullyAutomaticIsSentConfirmedOnlyAfterTheConfirmationAndNoOtherLevelCarriesIt() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.setPermission(PermissionLevel.Automatic)                       // not confirmed yet: nothing is sent
        assertTrue(c.levelCalls.isEmpty())
        m.setPermission(PermissionLevel.Automatic, confirmed = true)     // after the confirmation
        assertEquals(listOf(Triple("c2", "automatic", true)), c.levelCalls)
        m.setPermission(PermissionLevel.Ask, confirmed = true)           // a level that needs none never carries it
        assertEquals(Triple("c2", "ask", false), c.levelCalls.last())
    }

    @Test fun aRefusedLevelKeepsThePreviousChoiceAndExplainsWhy() = runTest {
        val engine = FakeEngineClient(Scenario.composerControls)
        val client = object : com.waifucave.moss.phone.client.EngineClient by engine {
            override suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): com.waifucave.moss.phone.client.LevelChange {
                throw com.waifucave.moss.phone.model.EnvironmentRefused("This session is archived.")
            }
        }
        val model = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c2" }), client)
        val before = model.level
        model.setPermission(PermissionLevel.Automatic, confirmed = true)
        assertEquals(before, model.level)
        assertEquals("This session is archived.", model.permissionNote)
    }

    @Test fun anOlderEngineGivesTheUpdateLineAndNothingChanges() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        c.olderEngine = true
        val m = model(c)
        val before = m.level
        m.setPermission(PermissionLevel.ReadOnly)
        assertEquals("Update MOSS on the environment to change this here.", m.permissionNote)
        assertEquals(before, m.level)
    }

    @Test fun theComputersOwnRowMovesTheLevelShown() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.apply(EngineEvent.SessionChanged(SampleData.sessions.first { it.id == "c2" }.copy(level = "automatic")))
        assertEquals("automatic", m.level)
        m.apply(EngineEvent.SessionChanged(SampleData.sessions.first { it.id == "c2" }.copy(level = "from-a-newer-engine")))
        assertNull(m.level)
    }

    @Test fun aModelChangeDuringATurnSaysWhenItTakesEffect() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.loadComposer()
        c.send("c2", "go", "x")
        // The model reads a running turn from the status line event.
        m.apply(EngineEvent.StatusLine("c2", "Working"))
        m.setEffort("low")
        assertEquals("Takes effect from the next message.", m.changeNote)
        m.apply(EngineEvent.StatusLine("c2", null))
        m.setEffort("medium")
        assertNull(m.changeNote)
    }

    @Test fun theSliderOffersTheModelsOwnEfforts() = runTest {
        val c = FakeEngineClient(Scenario.composerControls)
        val m = model(c)
        m.loadComposer()
        assertEquals(listOf("none", "low", "medium", "high", "xhigh", "persistent"), m.offers?.efforts)
        assertEquals("high", m.offers?.effort)
    }
}

/** The controls as drawn: the composer's second row, the slider's stops, the level sheet and the confirmation. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ComposerControlsUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun show(l: FakeLaunch, fontScale: Float = 1f) {
        val launch = l.still()
        compose.setContent {
            CompositionLocalProvider(
                LocalActivityResultRegistryOwner provides compose.activity,
                LocalDensity provides Density(LocalDensity.current.density, fontScale),
            ) {
                val client = remember { launch.client() }
                MossCodeApp(client, launch.launch, false)
            }
        }
    }

    private fun waitFor(tag: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    private fun session(controls: String? = null, id: String = "c2", scenario: Scenario = Scenario.composerControls, fontScale: Float = 1f) =
        show(FakeLaunch.of(Screen.session, scenario = scenario, openID = id, composer = FakeComposer(focus = controls == null, controls = controls)), fontScale)

    @Test fun theOpenCodingComposerShowsModelAndLevelBeforeOpeningTheMenu() {
        session()
        waitFor("composer-model"); waitFor("composer-level")
        val row = compose.onNodeWithTag("session-controls").getBoundsInRoot()
        for (tag in listOf("composer-plus", "composer-model", "composer-level", "composer-trailing")) {
            val b = compose.onNodeWithTag(tag, useUnmergedTree = true).getBoundsInRoot()
            assertTrue("$tag lies inside the row: $b in $row", b.left >= row.left - 1.dp && b.right <= row.right + 1.dp && b.top >= row.top - 1.dp && b.bottom <= row.bottom + 1.dp)
        }
        val desc = compose.onNodeWithTag("composer-level", useUnmergedTree = true).fetchSemanticsNode().config.getOrNull(SemanticsProperties.ContentDescription)
        assertEquals(listOf("Ask before risky actions"), desc, "the button names the level in force")
    }

    private fun assertEquals(expected: Any?, actual: Any?, message: String) = org.junit.Assert.assertEquals(message, expected, actual)

    @Test fun theSessionControlsFitAtFontScale2() {
        session(fontScale = 2f)
        waitFor("composer-model"); waitFor("composer-level")
        val row = compose.onNodeWithTag("session-controls").getBoundsInRoot()
        for (tag in listOf("composer-plus", "composer-model", "composer-level", "composer-trailing")) {
            val b = compose.onNodeWithTag(tag, useUnmergedTree = true).getBoundsInRoot()
            assertTrue("$tag lies inside the row at font 2.0: $b in $row", b.left >= row.left - 1.dp && b.right <= row.right + 1.dp && b.top >= row.top - 1.dp && b.bottom <= row.bottom + 1.dp)
        }
    }

    @Test fun theSliderHasOneStopPerEffortTheModelOffers() {
        session(controls = "slider")
        waitFor("effort-slider")
        val info = compose.onNodeWithTag("effort-slider", useUnmergedTree = true).fetchSemanticsNode().config.getOrNull(SemanticsProperties.ProgressBarRangeInfo)
        // Six efforts: six stops, so four steps between the two ends.
        assertEquals(4, info?.steps)
        assertEquals(3f, info?.current)
    }

    @Test fun theLevelSheetListsTheFiveLevelsInOrderWithATickOnTheOneInForce() {
        session(controls = "level")
        waitFor("level-sheet")
        val tags = listOf("level-read-only", "level-ask", "level-ask-risky", "level-accept-edits", "level-automatic")
        val tops = tags.map { compose.onNodeWithTag(it, useUnmergedTree = true).getBoundsInRoot().top }
        assertEquals(tops.sortedBy { it.value }, tops, "the order is the desktop's")
        for (t in tags) {
            val selected = compose.onNodeWithTag(t, useUnmergedTree = true).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Selected)
            assertEquals(t == "level-ask-risky", selected == true, "only the level in force is ticked: $t")
        }
        assertTrue(compose.onAllNodesWithTag("level-follows", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("What may this session do without asking?", useUnmergedTree = true).assertExists()
        assertTrue(compose.onAllNodesWithTag("level-more", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag("level-learn-more", useUnmergedTree = true).performSemanticsAction(SemanticsActions.OnClick)
        waitFor("level-more")
    }

    @Test fun aSessionWithNoLevelSaysItFollowsItsComputerAndTicksNone() {
        session(controls = "level", scenario = Scenario.noLevel)
        waitFor("level-follows")
        compose.onAllNodesWithText("Same as", substring = true, useUnmergedTree = true).fetchSemanticsNodes().let { assertFalse(it.isEmpty()) }
        for (t in listOf("level-read-only", "level-ask", "level-ask-risky", "level-accept-edits", "level-automatic")) {
            val selected = compose.onNodeWithTag(t, useUnmergedTree = true).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Selected)
            assertFalse("no level is ticked: $t", selected == true)
        }
    }

    @Test fun confirmChangesTheLevelWhenTheEnvironmentAnswersAfterTheSheetCloses() {
        val engine = FakeEngineClient(Scenario.composerControls)
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        val client = object : com.waifucave.moss.phone.client.EngineClient by engine {
            override suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): com.waifucave.moss.phone.client.LevelChange {
                answer.await()
                return engine.setSessionLevel(session, level, confirmed)
            }
        }
        val session = SampleData.sessions.first { it.id == "c2" }.copy(level = "ask-risky")
        val model = ConversationModel(ConversationModel.Source.OfSession(session), client)
        val open = androidx.compose.runtime.mutableStateOf<String?>("level")
        compose.setContent {
            com.waifucave.moss.phone.ui.MossTheme {
                com.waifucave.moss.phone.ui.ControlsOverlay(model, open.value, { open.value = it }, 0.dp)
            }
        }
        waitFor("level-automatic")
        compose.onNodeWithTag("level-automatic", useUnmergedTree = true).performSemanticsAction(SemanticsActions.OnClick)
        waitFor("confirm-yes")
        compose.onNodeWithTag("confirm-yes", useUnmergedTree = true).performSemanticsAction(SemanticsActions.OnClick)
        waitFor("level-sheet")
        assertTrue(engine.levelCalls.isEmpty())
        answer.complete(Unit)
        compose.waitForIdle()
        assertEquals(listOf(Triple("c2", "automatic", true)), engine.levelCalls)
        assertEquals(true, compose.onNodeWithTag("level-automatic", useUnmergedTree = true).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Selected))
    }

    @Test fun theConfirmationIsTwoPlainSentencesWithTwoButtons() {
        session(controls = "confirm")
        waitFor("confirm-sheet")
        compose.onNodeWithTag("confirm-yes", useUnmergedTree = true)
        compose.onNodeWithTag("confirm-no", useUnmergedTree = true)
        compose.onAllNodesWithText(PermissionLevel.CONFIRM_BODY, useUnmergedTree = true).fetchSemanticsNodes().let { assertEquals(1, it.size, "one sentence") }
        assertTrue(PermissionLevel.CONFIRM_BODY.count { it == '.' } == 2)
    }
}
