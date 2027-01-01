package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.EntryNotOpened
import com.waifucave.moss.phone.model.EntryTrouble
import com.waifucave.moss.phone.model.PairedComputer
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.AlertDestination
import com.waifucave.moss.phone.ui.AlertNote
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** A notification that was pressed: what it is about opens, or the person is told why it doesn't. */
@RunWith(RobolectricTestRunner::class)
class AlertDestinationTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    @After fun clear() { AlertDestination.route = null; AlertDestination.note = null }
    private fun pressed(host: String, bot: String) = AlertDestination.Route(host, bot, null).also { AlertDestination.route = it }

    @Test fun theOneOnAnotherEnvironmentOpensThere() = runTest {
        val client = FakeEngineClient(Scenario.multiHost)
        assertEquals(SampleData.secondHostId, AlertDestination.host(pressed(SampleData.secondHostId, "cedar"), client, PhoneApp.moss)?.id)
        assertNotNull(AlertDestination.route)
        assertNull(AlertDestination.note)
    }

    @Test fun anEnvironmentThatIsNotPairedAnyMoreIsSaid() = runTest {
        assertNull(AlertDestination.host(pressed("elsewhere", "juniper"), FakeEngineClient(Scenario.multiHost), PhoneApp.moss))
        assertNull(AlertDestination.route)
        assertEquals("That environment isn't paired with this phone any more.", AlertDestination.note)
    }

    @Test fun anEnvironmentThatIsPairedIsNotSaidToBeGone() = runTest {
        val fake = FakeEngineClient(Scenario.multiHost)
        val locked = object : EngineClient by fake { override suspend fun selectHost(id: String): PairedComputer = throw EntryNotOpened(EntryTrouble.Locked) }
        assertNull(AlertDestination.host(pressed(SampleData.secondHostId, "cedar"), locked, PhoneApp.moss))
        val why = "MOSS can’t read its keys yet\nUnlock this phone, then try again."
        assertEquals(why, AlertDestination.note)
        val settings = SettingsModel(locked, "1.0 (1)", PhoneApp.moss)
        settings.load()
        assertNull(settings.switchHost(SampleData.secondHostId))
        assertEquals(why, settings.hostError)
    }

    @Test fun aBotThatIsGoneIsSaidOnceTheEnvironmentSaysSo() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val one = pressed("default", "nobody")
        AlertDestination.missing(one, "That bot isn't there any more.") { error("no answer") }
        assertEquals("the press is kept while nothing answers", one, AlertDestination.route)
        assertNull(AlertDestination.note)
        AlertDestination.missing(one, "That bot isn't there any more.") { client.bots().any { it.id == "nobody" } }
        assertNull(AlertDestination.route)
        assertEquals("That bot isn't there any more.", AlertDestination.note)
    }

    @Test fun theReasonIsReadAndPutAway() {
        AlertDestination.note = "That bot isn't there any more."
        rule.setContent { MossTheme { AlertNote() } }
        rule.onNodeWithText("That bot isn't there any more.").assertExists()
        rule.onNodeWithText("OK").performClick()
        rule.onNodeWithTag("alert-note").assertDoesNotExist()
        assertNull(AlertDestination.note)
    }
}
