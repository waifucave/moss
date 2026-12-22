package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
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
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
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
}
