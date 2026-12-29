package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The question "Unpair from A?" is about A: its button never takes another. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UnpairAskedTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val fake = FakeEngineClient(Scenario.multiHost)

    @Test fun aPressTakesTheEnvironmentTheQuestionNamed() {
        val model = SettingsModel(fake, "1", PhoneApp.moss)
        runBlocking { model.load() }
        val named = model.computer!!.id
        model.confirmingUnpair = true
        compose.setContent { MossTheme { SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = {}) } }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        // It goes from the other side and the other is in use; the press lands before the question is drawn anew.
        runBlocking { fake.removeHost(named); model.load() }
        val left = runBlocking { fake.hosts() }.map { it.id }
        compose.onNode(hasText("Unpair") and hasAnyAncestor(isDialog())).performClick()
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertEquals(left, runBlocking { fake.hosts() }.map { it.id })
    }
}
