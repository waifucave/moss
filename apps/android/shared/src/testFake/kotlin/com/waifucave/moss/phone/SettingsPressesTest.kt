package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.HostSettingsModel
import com.waifucave.moss.phone.vm.SettingsModel
import com.waifucave.moss.phone.vm.SteadyClock
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What is pressed in Settings: each once where the environment says no, and its words stand there, then where it works, and the change stands. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SettingsPressesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** The stand-in environment; a call named in [no] is refused with the words beside it. */
    private class Refusing(val engine: FakeEngineClient) : EngineClient by engine {
        val no = mutableMapOf<String, String>()
        override suspend fun <T> host(request: HostRequest<T>): T { no[request.method]?.let { throw SettingsRefused(it) }; return engine.host(request) }
    }

    /** The cards' own clock: one that comes takes no press in its first moment. */
    private var clock = 0L

    private fun show(scenario: Scenario, app: PhoneApp = PhoneApp.moss, bot: Bot? = null, no: Map<String, String> = emptyMap(), prepare: (FakeEngineClient) -> Unit = {}, left: () -> Unit = {}): Refusing {
        val client = Refusing(FakeEngineClient(scenario).also(prepare)).also { it.no += no }
        val model = SettingsModel(client, "1.0 (1)", app, editingBot = bot)
        val cards = CardsModel(client, app, now = { SampleData.now }, tick = SteadyClock { clock })
        compose.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now) {
                MossTheme(dark = false) {
                    androidx.compose.runtime.LaunchedEffect(cards) { cards.run() }
                    SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = left, bot = bot, cards = cards)
                }
            }
        }
        compose.waitForIdle()
        return client
    }
    private fun press(vararg tags: String) = tags.forEach { compose.onNodeWithTag(it).performScrollTo().performClick(); compose.waitForIdle() }
    private fun says(words: String) { compose.onNodeWithText(words, substring = true).performScrollTo().assertIsDisplayed() }
    private fun saysNot(words: String) { compose.onNodeWithText(words, substring = true).assertDoesNotExist() }
    private fun back() { compose.onNodeWithContentDescription("Back").performClick(); compose.waitForIdle() }
    /** The environment's card for the press stands over Settings; its yes. */
    private fun allow(title: String) {
        compose.onNodeWithText(title).assertIsDisplayed()
        clock += 60_000
        compose.mainClock.advanceTimeBy(2_000)
        compose.waitForIdle()
        compose.onNodeWithText("Allow").performClick()
        compose.waitForIdle()
        compose.onNodeWithText(title).assertDoesNotExist()
    }

    @Test fun anotherEnvironmentIsMadeTheMainOne() {
        val client = show(Scenario.quiet, prepare = { it.turnOn("laptop0000000002") })
        client.no["main.set"] = "Laptop runs an older MOSS."
        press("settings-tab-devices", "settings-device-studio0000000001", "settings-device-transfer", "settings-device-to-laptop0000000002")
        says("Laptop runs an older MOSS.")
        says("· Main")
        client.no.clear()
        press("settings-device-transfer", "settings-device-to-laptop0000000002")
        allow("Make this the main environment?")
        saysNot("· Main"); saysNot("Laptop runs an older MOSS."); saysNot(HostSettingsModel.CARD_NOTE)
        back()
        press("settings-device-laptop0000000002")
        says("· Main")
    }

    @Test fun aDeviceIsRemoved() {
        val client = show(Scenario.quiet, PhoneApp.code)
        client.no["device.revoke"] = "Its bots are still moving."
        press("settings-tab-devices", "settings-device-laptop0000000002", "settings-device-remove")
        says("Its bots are still moving.")
        client.no.clear()
        press("settings-device-remove")
        allow("Remove this device?")
        says("This device was removed.")
        back()
        compose.onNodeWithTag("settings-device-laptop0000000002").assertDoesNotExist()
    }

    @Test fun thisPhoneLeavesFromItsOwnRow() {
        val client = show(Scenario.quiet)
        client.no["device.leave"] = "Nobody could be asked."
        press("settings-tab-devices", "settings-device-phone00000000003", "settings-device-leave")
        says("Nobody could be asked.")
        client.no.clear()
        press("settings-device-leave")
        allow("Leave your devices?")
        assertTrue(client.engine.answered.any { it.second == "approve" })
        says("This device was removed.")
    }

    /** The same way out on this phone's own page: what the environment says to it stands there, where it was pressed. */
    @Test fun thisPhoneLeavesFromItsOwnPage() {
        val client = show(Scenario.joinedHosts)
        client.no["device.leave"] = "Nobody could be asked."
        press("settings-tab-", "settings-leave")
        says("Nobody could be asked.")
        client.no.clear()
        press("settings-leave")
        allow("Leave your devices?")
        saysNot("Nobody could be asked.")
        assertEquals("device.leave", client.engine.hostCalls.last { it.first.startsWith("device.") && it.first != "device.list" }.first)
    }

    @Test fun aBotIsArchived() {
        var left = false
        val alpha = SampleData.bots.first { it.id == "alpha" }
        val client = show(Scenario.quiet, bot = alpha) { left = true }
        client.no["bot.remove"] = "Alpha is in the middle of a turn."
        press("archive-bot")
        compose.onNodeWithText("Bring it back", substring = true).assertIsDisplayed()
        compose.onAllNodesWithText("Archive").onLast().performClick()
        compose.waitForIdle()
        says("Alpha is in the middle of a turn.")
        assertFalse(left)
        client.no.clear()
        press("archive-bot")
        compose.onAllNodesWithText("Archive").onLast().performClick()
        compose.waitForIdle()
        assertTrue(left)
        assertTrue(kotlinx.coroutines.runBlocking { client.engine.bots() }.none { it.id == "alpha" })
    }

    @Test fun theAccountSignsOutAndInAgain() {
        val client = show(Scenario.work, PhoneApp.code)
        client.no["account.signOut"] = "A backup is running."
        press("settings-tab-account", "settings-account-out")
        says("A backup is running."); says("Sam")
        client.no.clear()
        press("settings-account-out")
        saysNot("A backup is running."); says("Not signed in")
        client.no["account.signIn"] = "No browser opens on Studio."
        press("settings-account-google")
        says("No browser opens on Studio."); saysNot("Finish signing in in the browser")
        client.no.clear()
        press("settings-account-google")
        saysNot("No browser opens on Studio.")
        // Its page opens there, and the next look says who signed in.
        compose.waitUntil(10_000) { compose.mainClock.advanceTimeBy(500); compose.onAllNodesWithTag("settings-account-out").fetchSemanticsNodes().isNotEmpty() }
        says("Sam")
    }

    @Test fun aSavedSecretIsRemovedForGood() {
        val client = show(Scenario.quiet)
        client.no["secret.remove"] = "The keychain is locked."
        press("settings-tab-keys", "settings-secret-home-hub", "settings-secret-remove")
        compose.onNodeWithText("Remove home-hub?").assertIsDisplayed()
        compose.onNodeWithText("Remove for good").performClick()
        compose.waitForIdle()
        says("The keychain is locked.")
        client.no.clear()
        press("settings-secret-remove")
        compose.onNodeWithText("Remove for good").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("settings-add-secret").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("settings-secret-home-hub").assertDoesNotExist()
        compose.onNodeWithTag("settings-secret-calendar").assertExists()
    }

    /** "Try again" under each list of Settings that wasn't read: the list is asked for once more, and its words go. */
    @Test fun eachListThatWasNotReadIsReadByTryAgain() {
        val client = show(Scenario.work, PhoneApp.code)
        client.no["notify.mutes"] = "The list of notifications is busy."
        client.no["account.status"] = "The account is busy."
        press("settings-tab-account")
        says("The account is busy.")
        client.no.remove("account.status")
        press("settings-read-again")
        saysNot("The account is busy."); says("Sam")
        back()
        press("settings-tab-plugins", "settings-plugin-weather")
        says("The list of notifications is busy.")
        compose.onNodeWithTag("settings-plugin-notifications").assertDoesNotExist()
        client.no.clear()
        press("settings-read-again")
        saysNot("The list of notifications is busy.")
        compose.onNodeWithTag("settings-plugin-notifications").performScrollTo().assertIsOn()
    }

    @Test fun theSavedSecretsAreReadAgain() {
        val client = show(Scenario.quiet, no = mapOf("secret.saved" to "The keychain is locked."))
        press("settings-tab-keys")
        says("The keychain is locked.")
        compose.onNodeWithTag("settings-secret-home-hub").assertDoesNotExist()
        client.no.clear()
        press("settings-read-again")
        saysNot("The keychain is locked.")
        compose.onNodeWithTag("settings-secret-home-hub").performScrollTo().assertIsDisplayed()
    }

    /** The environment's pages, read again with a new link: the providers without a key come once they are. */
    @Test fun thePagesOfTheEnvironmentAreReadAgain() {
        val client = show(Scenario.quiet)
        client.no["plugin.list"] = "The plugins are busy."
        compose.runOnIdle { client.engine.setConnection(ConnectionState.Unreachable(null)); client.engine.setConnection(ConnectionState.Connected) }
        compose.waitForIdle()
        press("settings-tab-keys", "settings-add-provider")
        says("The plugins are busy.")
        client.no.clear()
        press("settings-read-again")
        saysNot("The plugins are busy.")
        compose.onNodeWithTag("settings-provider-moss/model-mistral#0").performScrollTo().assertIsDisplayed()
    }

    /** The very first read of the environment's pages failed: the first page says that something is missing, and reads it again. */
    @Test fun pagesThatWereNeverReadAreAskedForByTryAgain() {
        val client = show(Scenario.quiet, no = mapOf("reads.list" to "The files are busy."))
        says("Some settings didn’t load.")
        compose.onNodeWithTag("settings-tab-privacy").assertDoesNotExist()
        press("settings-read-again")
        says("Some settings didn’t load.")
        client.no.clear()
        press("settings-read-again")
        saysNot("Some settings didn’t load.")
        compose.onNodeWithTag("settings-tab-privacy").performScrollTo().assertIsDisplayed()
    }

    @Test fun anEnvironmentTooOldForThePagesIsNotSaidToHaveFailed() {
        show(Scenario.quiet, prepare = { it.offersHostPages = false })
        saysNot("Some settings didn’t load.")
        compose.onNodeWithTag("settings-read-again").assertDoesNotExist()
    }

    /** A connector's sign-in is made on the environment: what the phone has of it is how it stands, and that it can be looked at again. */
    @Test fun theSignInsOfAConnectorAreReadAgain() {
        val client = show(Scenario.connectToken)
        client.no["plugin.auth.list"] = "The sign-ins are busy."
        press("settings-tab-plugins", "settings-plugin-moss/slack")
        says("The sign-ins are busy.")
        client.no.clear()
        press("settings-read-again")
        saysNot("The sign-ins are busy.")
        compose.onNodeWithTag("settings-sign-in-there").performScrollTo().assertIsDisplayed()
    }
}
