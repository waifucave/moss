package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.EnvironmentScreenHost
import com.waifucave.moss.phone.ui.EnvironmentScreenRow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.EnvironmentScreenModel
import com.waifucave.moss.phone.vm.EnvironmentScreenModel.Step
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** An environment's screen, opened where the environments are listed (MOSS Code's Environments, MOSS's Files). */
class EnvironmentScreenTest {
    @Test fun theEnvironmentInUseOpensWithNoSwitchAndAnotherPairedOneIsSwitchedTo() = runTest {
        val switched = mutableListOf<String>()
        val c = FakeEngineClient(Scenario.multiHost)
        EnvironmentScreenModel("Studio", c) { switched += it.name }.also { it.start(); assertEquals(Step.Displays, it.step) }
        assertEquals(emptyList<String>(), switched)
        val other = EnvironmentScreenModel("Workstation", c) { switched += it.name }
        other.start()
        assertEquals(Step.Displays, other.step)
        assertEquals(listOf("Workstation"), switched)
        assertEquals("Workstation", c.hosts().first { it.isActive }.name)
        // The app is drawn anew after the switch and asks again: nothing starts over.
        other.start()
        assertEquals(listOf("Workstation"), switched)
    }

    @Test fun oneThisPhoneIsNotPairedWithLeadsToPairingAndThenOpens() = runTest {
        val switched = mutableListOf<String>()
        val c = FakeEngineClient(Scenario.idle)
        val m = EnvironmentScreenModel("Notebook", c) { switched += it.name }
        m.start()
        assertEquals(Step.Unpaired, m.step)
        assertEquals(emptyList<String>(), switched)
        m.paired(PairedComputer("Notebook", "Phone"))
        assertEquals(Step.Displays, m.step)
        assertEquals(listOf("Notebook"), switched)
    }

    @Test fun fromFilesSeveralEnvironmentsAreAskedAboutThePairedOnesFirst() = runTest {
        val m = EnvironmentScreenModel(null, FakeEngineClient(Scenario.multiHost)) {}
        m.start()
        val names = (m.step as Step.Choosing).names
        assertEquals(listOf("Studio", "Workstation"), names.take(2))
        assertEquals(names.distinct(), names)
        m.pick("Workstation")
        assertEquals(Step.Displays, m.step)
    }
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class EnvironmentScreenRowTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun theRowOfAnUnpairedEnvironmentSaysSoWithOneButtonThatPairs() {
        val c = FakeEngineClient(Scenario.idle)
        val shown = androidx.compose.runtime.mutableStateOf<EnvironmentScreenModel?>(null)
        // Held still, as the pictures are: the waiting animation never ends by itself.
        rule.setContent { MossTheme(false) { CompositionLocalProvider(LocalStill provides true) {
            EnvironmentScreenHost(shown, c, PhoneApp.code, "MOSS Code", null, {}) { EnvironmentScreenRow("Notebook") }
        } } }
        rule.onNodeWithTag("environment-screen").performClick()
        rule.waitForIdle()
        assertNotNull("the row's press opened nothing", shown.value)
        assertEquals("Notebook", shown.value?.name)
        rule.mainClock.advanceTimeBy(1_000)
        assertEquals(Step.Unpaired, shown.value?.step)
        rule.onNodeWithText("This phone isn't paired with Notebook yet.").assertIsDisplayed()
        rule.onNodeWithTag("environment-screen-pair").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("environment-screen-pair").assertDoesNotExist()
    }
}
