package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import com.waifucave.moss.phone.client.EngineClient
import kotlinx.coroutines.CompletableDeferred
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.ConnectionState
import com.waifucave.moss.phone.model.LinkReach
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class DaybreakUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun welcomeKeepsTheCameraClosedThroughManualEntry() {
        val launch = FakeLaunch.of(scenario = Scenario.unpaired).still()
        val client = launch.client()
        compose.setContent { MossApp(client, launch.launch) }
        compose.onNodeWithText("Get started").performClick()
        compose.onNodeWithText("Scan a code").assertExists()
        compose.onNodeWithText("Use a sample code").assertDoesNotExist()
        compose.onNodeWithText("Enter a code").performClick()
        compose.onNodeWithText("Join").assertExists()
        compose.onNodeWithText("Use a sample code").assertDoesNotExist()
    }

    @Test fun codeWaitsForTheSiblingInvitationThenOpensHome() {
        val launch = FakeLaunch.of(scenario = Scenario.unpaired).still()
        val invitation = CompletableDeferred<PairedComputer>()
        val client = object : EngineClient by launch.client() {
            private var host: PairedComputer? = null
            override suspend fun joinSharedEnvironments() { host = invitation.await() }
            override suspend fun pairedComputer() = host
        }
        compose.setContent { MossCodeApp(client, launch.launch) }
        compose.onNodeWithContentDescription("Connecting to your environments").assertExists()
        compose.onNodeWithText("Get started").assertDoesNotExist()
        compose.onNodeWithText("Scan a code").assertDoesNotExist()
        invitation.complete(PairedComputer("Studio", "Phone"))
        compose.waitForIdle()
        compose.onNodeWithTag("new-prompt").assertExists()
        compose.onNodeWithText("Get started").assertDoesNotExist()
        compose.onNodeWithText("Scan a code").assertDoesNotExist()
    }

    @Test fun unavailableOffersAnotherPairedEnvironment() {
        val launch = FakeLaunch.of(scenario = Scenario.multiHost).still()
        val destination = Destination(PhoneApp.code, launch.client(), PairedComputer("Studio", "Phone"), launch.launch.sample) {}
        compose.setContent {
            MossTheme {
                CompositionLocalProvider(LocalStill provides true, LocalDestination provides destination) {
                    Connecting(preview = Daybreak.Unavailable)
                }
            }
        }
        compose.onNodeWithText("Try again").assertExists()
        compose.onNodeWithText("Switch environment").performSemanticsAction(SemanticsActions.OnClick)
        compose.onNodeWithText("Pair another environment").assertExists()
        compose.onNodeWithText("Get started").assertDoesNotExist()
    }

    private fun away(client: EngineClient) = Destination(PhoneApp.moss, client, PairedComputer("Studio", "Phone"), null) {}

    @Test fun aClosedCardStaysAwayUntilThePairingIsGone() {
        val launch = FakeLaunch.of(scenario = Scenario.multiHost).still()
        val gone = mutableStateOf(false)
        val destination = Destination(PhoneApp.moss, launch.client(), PairedComputer("Studio", "Phone"), launch.launch.sample) {}
        compose.setContent {
            MossTheme {
                CompositionLocalProvider(LocalStill provides true, LocalDestination provides destination) {
                    Connecting(preview = Daybreak.Unavailable, previewGone = gone.value)
                }
            }
        }
        compose.onNodeWithText("Can’t reach Studio").assertExists()
        compose.onNodeWithText("Pair again").assertDoesNotExist()
        compose.onNodeWithContentDescription("Close").performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onNodeWithTag("start-card").assertDoesNotExist()
        gone.value = true
        compose.waitForIdle()
        compose.onNodeWithText("Studio isn’t paired with this phone").assertExists()
        compose.onNodeWithText("Pair again").assertExists()
        compose.onNodeWithText("Try again").assertExists()
        compose.onNodeWithText("Can’t reach Studio").assertDoesNotExist()
    }

    @Test fun anEnvironmentThatSaysItIsNotPairedIsNotCalledUnreachable() {
        val client = object : EngineClient by FakeLaunch.of(scenario = Scenario.multiHost).still().client() {
            override suspend fun connectionState() = ConnectionState.Unreachable(null)
            override suspend fun linkReach() = LinkReach.NotPaired
        }
        compose.mainClock.autoAdvance = false
        compose.setContent { MossTheme { CompositionLocalProvider(LocalDestination provides away(client)) { Connecting() } } }
        compose.mainClock.advanceTimeBy(12_000)
        compose.onNodeWithText("Studio isn’t paired with this phone").assertExists()
        compose.onNodeWithText("Pair again").assertExists()
        compose.onNodeWithText("Can’t reach Studio").assertDoesNotExist()
    }

    @Test fun anEntryThatCantBeOpenedIsNotCalledAnEnvironmentThatDoesntAnswer() {
        val client = object : EngineClient by FakeLaunch.of(scenario = Scenario.multiHost).still().client() {
            override suspend fun connectionState() = ConnectionState.Unreachable(null)
            override suspend fun linkReach() = LinkReach.CantOpenGone
        }
        compose.mainClock.autoAdvance = false
        compose.setContent { MossTheme { CompositionLocalProvider(LocalDestination provides away(client)) { Connecting() } } }
        compose.mainClock.advanceTimeBy(12_000)
        compose.onNodeWithText("MOSS can’t use its pairing with Studio").assertExists()
        compose.onNodeWithText("Open MOSS Code on this phone for a moment, then try again. Or pair it again with its code.").assertExists()
        compose.onNodeWithText("Pair again").assertExists()
        compose.onNodeWithText("Can’t reach Studio").assertDoesNotExist()
    }

    @Test fun theAppGoesToTheEnvironmentThatAnswersAndSaysSo() {
        val host = mutableStateOf(PairedComputer("Studio", "Phone", id = "a"))
        val client = object : EngineClient by FakeLaunch.of(scenario = Scenario.multiHost).still().client() {
            override suspend fun connectionState() = if (host.value.id == "a") ConnectionState.Unreachable(null) else ConnectionState.Connected
            override suspend fun linkReach() = if (host.value.id == "a") LinkReach.CantReach else LinkReach.Up
            override suspend fun goToOneThatAnswers() = PairedComputer("Laptop", "Phone", id = "b").takeIf { host.value.id == "a" }
        }
        compose.setContent { DaybreakHost(false, Destination(PhoneApp.moss, client, host.value, null) { host.value = it }) { androidx.compose.material3.Text("here") } }
        compose.waitUntil(10_000) { host.value.id == "b" }
        compose.waitForIdle()
        compose.onNodeWithTag("moved-environment").assertExists()
        compose.onNodeWithText("Studio didn’t answer. You’re on Laptop now.").assertExists()
        compose.onNodeWithText("here").assertExists()
    }

    @Test fun aLinkStillTryingIsNotCalledUnreachable() {
        val client = object : EngineClient by FakeLaunch.of(scenario = Scenario.multiHost).still().client() {
            override suspend fun connectionState() = ConnectionState.Unreachable(null)
            override suspend fun linkReach() = LinkReach.Trying
        }
        compose.mainClock.autoAdvance = false
        compose.setContent { MossTheme { CompositionLocalProvider(LocalDestination provides away(client)) { Connecting() } } }
        compose.mainClock.advanceTimeBy(20_000)
        compose.onNodeWithText("Reaching Studio").assertExists()
        compose.onNodeWithText("Can’t reach Studio").assertDoesNotExist()
    }

    @Test fun theCardIsDownBeforeThePageLeaves() {
        val connected = mutableStateOf(false)
        var stage: StartStage? = null
        compose.mainClock.autoAdvance = false
        compose.setContent {
            MossTheme {
                StartCover(PhoneApp.moss) {
                    stage = LocalStartStage.current
                    StartLink("studio", connected.value)
                    if (!connected.value) Connecting(preview = Daybreak.Waiting)
                }
            }
        }
        compose.mainClock.advanceTimeBy(2_000)
        compose.onNodeWithTag("start-card").assertExists()
        assertTrue(stage!!.cardUp)
        connected.value = true
        var waited = 0
        while (stage!!.step == StartStage.Step.Waiting && waited < 3_000) { compose.mainClock.advanceTimeBy(16); waited += 16 }
        assertEquals(StartStage.Step.Leaving, stage!!.step)
        assertFalse("the card is still up as the page leaves", stage!!.cardUp)
        compose.onNodeWithTag("start-card").assertDoesNotExist()
    }
}
