package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.EngineEvent
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.filterNot
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Unsent words stay while their environment is paired, and those of what was deleted go at the next start. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class WordsAtNoneAndStartTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun wordsStayWhenNoEnvironmentCanBeOpenedButItIsStillPaired() {
        val start = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val fake = start.client()
        val said = MutableSharedFlow<EngineEvent>(extraBufferCapacity = 8)
        val client = object : EngineClient by fake { override fun events() = merge(fake.events(), said) }
        compose.setContent { MossApp(client, start.launch) }
        fun box() = compose.onAllNodesWithTag("composer-input").fetchSemanticsNodes().isNotEmpty()
        compose.waitUntil(10_000) { box() }
        compose.onNodeWithTag("composer-input").performTextInput("keep me")
        val computer = runBlocking { fake.pairedComputer() }!!
        // The engine says "none in use" also when others remain but the next can't be opened. (Each change of screen is waited for.)
        compose.runOnIdle { said.tryEmit(EngineEvent.HostChanged(null)) }
        compose.waitUntil(10_000) { !box() }
        compose.runOnIdle { said.tryEmit(EngineEvent.HostChanged(computer)) }
        compose.waitUntil(10_000) { box() }
        compose.onNodeWithTag("composer-input").assertTextContains("keep me", substring = true)
    }

    @Test fun whatWasDeletedWhileTheAppWasEndedGoesAtTheNextStart() {
        val start = FakeLaunch.of(Screen.session, Scenario.quiet).still()
        val fake = start.client()
        var deleted = false
        // The engine says nothing of the link at a start that finds it up.
        val client = object : EngineClient by fake {
            override fun events() = fake.events().filterNot { it is EngineEvent.Connection }
            override suspend fun sessions() = fake.sessions().filterNot { deleted && it.id == "c2" }
        }
        val restoration = StateRestorationTester(compose)
        restoration.setContent { MossCodeApp(client, start.launch) }
        compose.onNodeWithTag("composer-input").performTextInput("about to be deleted")
        deleted = true
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        // Looked at again: what the start dropped is not handed to the life after.
        deleted = false
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("composer-input").assert(!hasText("about to be deleted", substring = true))
    }
}
