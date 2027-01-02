package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.captureRoboImage
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.vm.SettingsModel
import androidx.compose.runtime.CompositionLocalProvider
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Android Settings against the engine's one settings list: sections, app filtering, unknown kind skipping,
 * every control kind, confirm gating, here/no read-only, secret hygiene, engine refusals, offline "as of",
 * older MOSS fallback, and live `settings_changed`.
 */
class SettingsTest {
    @Test fun typingDuringASaveKeepsTheNewDraft() = runTest {
        val engine = FakeEngineClient()
        lateinit var model: SettingsModel
        val client = object : EngineClient by engine {
            override suspend fun settingsSet(computer: String, id: String, value: SettingValue, confirmed: Boolean): SettingsEntry {
                model.setDraft("Desk 20", model.entry(id)!!)
                return engine.settingsSet(computer, id, value, confirmed)
            }
        }
        model = SettingsModel(client, "1")
        model.load()
        val entry = model.entry("account.label")!!
        model.setDraft("Desk 2", entry)
        model.setText(entry, "Desk 2")
        assertEquals(SettingValue.Text("Desk 2"), model.entry(entry.id)?.value)
        assertEquals("Desk 20", model.draft(entry))
    }

    @Test fun aLaterReadStandsWhenTheFirstOneFinishesLast() = runTest {
        val engine = FakeEngineClient()
        var first = true
        lateinit var model: SettingsModel
        val client = object : EngineClient by engine {
            override suspend fun settingsList(computer: String?): List<SettingsComputerList> {
                if (!first) return engine.settingsList(computer)
                first = false
                model.reloadSettings()
                throw SettingsNotOffered()
            }
        }
        model = SettingsModel(client, "1")
        model.load()
        assertFalse(model.olderMoss)
        assertNotNull(model.entry("account.label"))
    }

    @Test fun sectionsFollowListOrderFilterByAppAndSkipUnknownKinds() = runTest {
        val c = FakeEngineClient()
        val moss = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        val code = SettingsModel(c, "1.0 (1)", PhoneApp.code)
        moss.load(); code.load()

        assertEquals(listOf("levels", "keys", "devices", "appearance", "notifications", "account", "tools"), moss.sections.map { it.id })
        assertEquals(listOf("levels", "keys", "devices", "appearance", "tools", "account"), code.sections.map { it.id })
        // App filtering
        assertTrue(moss.sections.flatMap { it.entries }.any { it.id == "notifications.enabled" })
        assertFalse(moss.sections.flatMap { it.entries }.any { it.id == "tools.maxConcurrent" })
        assertTrue(code.sections.flatMap { it.entries }.any { it.id == "tools.maxConcurrent" })
        assertFalse(code.sections.flatMap { it.entries }.any { it.id == "notifications.enabled" })
        // Unknown kind ("gauge") is skipped
        assertFalse(moss.sections.flatMap { it.entries }.any { it.id == "future.gauge" })
        assertFalse(code.sections.flatMap { it.entries }.any { it.id == "future.gauge" })
    }

    @Test fun everyEditableKindSendsTheRightSettingsSetCall() = runTest {
        val c = FakeEngineClient()
        val moss = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        val code = SettingsModel(c, "1.0 (1)", PhoneApp.code)
        moss.load(); code.load()

        // Toggle
        val alerts = moss.entry("notifications.enabled")!!
        moss.setToggle(alerts, false)
        assertEquals(SettingValue.Bool(false), moss.entry("notifications.enabled")?.value)
        assertEquals(FakeEngineClient.SettingsSetCall("Studio", "notifications.enabled", SettingValue.Bool(false), false), c.settingsSetCalls.last())

        // Inline choice (no confirm needed)
        val relay = moss.entry("devices.relay")!!
        moss.choose(relay, SettingValue.Text("direct"))
        assertEquals(SettingValue.Text("direct"), moss.entry("devices.relay")?.value)

        // Remote choicesFrom fetched on demand
        val modelEntry = moss.entry("model.default")!!
        assertTrue(c.settingsChoicesCalls.isEmpty())
        moss.loadChoices(modelEntry)
        assertEquals(listOf("Studio" to "models"), c.settingsChoicesCalls)
        assertEquals(3, moss.choices(modelEntry).size)
        moss.choose(modelEntry, SettingValue.Text("openai/gpt-5"))
        assertEquals(SettingValue.Text("openai/gpt-5"), moss.entry("model.default")?.value)

        // Only beside a list that isn't all there is can another value be typed.
        assertNull(moss.typedChoice("my own", modelEntry))
        c.openLists += "models"
        moss.loadChoices(modelEntry)
        assertEquals("声-9", moss.typedChoice("  声-9 ", modelEntry))
        assertNull(moss.typedChoice("  ", modelEntry))
        assertNull(moss.typedChoice("openai/gpt-5", modelEntry))

        val reset = SettingChoice(SettingValue.Null, "Default")
        assertFalse(moss.isCurrent(reset, modelEntry.copy(value = SettingValue.Text("default"))))
        assertTrue(moss.isCurrent(reset, modelEntry.copy(value = SettingValue.Null)))
        assertTrue(moss.isCurrent(reset, modelEntry.copy(value = null)))

        // Number
        val maxAgents = code.entry("tools.maxConcurrent")!!
        code.setNumber(maxAgents, "not a number")
        assertEquals("Max agents takes a number", code.error(maxAgents))
        code.setNumber(maxAgents, "8")
        assertNull(code.error(maxAgents))
        assertEquals(SettingValue.Number(8.0), code.entry("tools.maxConcurrent")?.value)

        // Text
        val note = moss.entry("account.label")!!
        moss.setText(note, "Desk 2")
        assertEquals(SettingValue.Text("Desk 2"), moss.entry("account.label")?.value)
    }

    @Test fun confirmOptionSendsNothingUntilConfirmed() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        val level = m.entry("computer.level")!!

        // Non-confirm choice applies immediately without dialog
        assertEquals(listOf("Ask if risky", "Fully automatic"), level.choices?.map { it.title })
        val old = level.copy(value = SettingValue.Text("ask")).forBotSettings()
        assertFalse(old.helpInline)
        assertEquals(SettingValue.Text("ask"), old.value)
        val code = SettingsModel(c, "1.0 (1)", PhoneApp.code)
        code.load()
        assertEquals(5, code.entry("coding.startLevel")!!.choices!!.size)
        assertTrue(m.sections.flatMap { it.entries }.none { it.id == "coding.startLevel" })
        m.choose(level, SettingValue.Text("ask-risky"))
        assertNull(m.pendingConfirmation)
        assertEquals(1, c.settingsSetCalls.size)
        assertFalse(c.settingsSetCalls.last().confirmed)

        // Confirm choice holds pending confirmation and sends nothing yet
        val after = m.entry("computer.level")!!
        m.choose(after, SettingValue.Text("automatic"))
        assertNotNull(m.pendingConfirmation)
        assertEquals(1, c.settingsSetCalls.size)

        // Cancelling clears confirmation and sends nothing
        m.cancelConfirmation()
        assertNull(m.pendingConfirmation)
        assertEquals(1, c.settingsSetCalls.size)

        // Confirming sends confirmed = true
        m.choose(after, SettingValue.Text("automatic"))
        m.confirmPending()
        assertNull(m.pendingConfirmation)
        assertEquals(2, c.settingsSetCalls.size)
        assertTrue(c.settingsSetCalls.last().confirmed)
        assertEquals(SettingValue.Text("automatic"), m.entry("computer.level")?.value)
    }

    @Test fun downloadWaitsForThePersonWithTheSizeFromTheEnvironment() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0", PhoneApp.code)
        m.load()
        val choice = SettingChoice(SettingValue.Text("on"), "Download now")
        val entry = SettingsEntry("model.localFiles", "models", "Local model download", apps = listOf("moss-code"), kind = "choice",
            choices = listOf(choice), value = SettingValue.Text("waiting"), change = SettingChange.yes, downloadBytes = 12345L)
        m.choose(entry, choice.value, choice)
        assertEquals(12345L, m.pendingConfirmation?.entry?.downloadBytes)
        m.cancelConfirmation()
        assertTrue(c.settingsSetCalls.isEmpty())
    }

    @Test fun hereAndNoEntriesSendNothing() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        val computerUse = m.entry("tools.computerUse")!!
        val engine = m.entry("account.version")!!

        assertFalse(m.canEdit(computerUse))
        assertFalse(m.canEdit(engine))
        m.setToggle(computerUse, true)
        m.setText(engine, "9.9.9")
        assertTrue(c.settingsSetCalls.isEmpty())
    }

    @Test fun secretIsSentAndNeverKeptInTheModel() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        val keyEntry = m.entry("keys.openai")!!
        assertEquals(false, keyEntry.set)

        val secret = "sk-test-never-store-on-phone-12345"
        assertTrue(m.setSecret(keyEntry, secret))

        val updated = m.entry("keys.openai")!!
        assertEquals(true, updated.set)
        assertNull("secret value must never be stored on entry", updated.value)
        assertFalse("secret must never be kept in drafts", m.drafts.values.any { secret in it })
        assertEquals(1, c.typedValuesTaken)

        assertTrue(m.setSecret(updated, null))
        assertEquals(false, m.entry("keys.openai")?.set)
        assertTrue("a key goes its own way, never by the plain call", c.settingsSetCalls.isEmpty())
    }

    @Test fun anOlderMossTakesNoKeyFromThePhoneAndTheRowSaysToUpdateIt() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        c.takesKeys = false
        val entry = m.entry("keys.openai")!!
        assertFalse(m.setSecret(entry, "made-up-key"))
        assertEquals("Update MOSS on Studio first: it is too old to take a key from this phone.", m.error(entry))
        assertEquals(0, c.typedValuesTaken)
        assertTrue(c.settingsSetCalls.isEmpty())
    }

    @Test fun beforeTheEnvironmentAnswersSettingsSaysThatTheRestIsLoadingOrThatItIsOff() = runTest {
        val waiting = SettingsModel(FakeEngineClient(FakeEngineClient.Scenario.loading), "1.0 (1)", PhoneApp.moss)
        assertEquals("Loading your environment's settings", waiting.waitingText)
        val load = launch { waiting.load() }
        testScheduler.runCurrent()
        assertEquals("Loading Studio's settings", waiting.waitingText)
        load.cancel()

        val off = SettingsModel(FakeEngineClient(FakeEngineClient.Scenario.unreachable), "1.0 (1)", PhoneApp.moss)
        off.load()
        assertEquals("Studio is off or can't be reached. Its settings show here once it's back.", off.waitingText)

        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        c.failNext = FakeEngineClient.Failure("no answer")
        m.load()
        assertEquals("Studio's settings didn't load.", m.waitingText)
        m.reloadSettings(); m.host.refresh()
        assertNull(m.waitingText)
    }

    @Test fun engineRefusalIsShownVerbatimUnderTheRow() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        c.refuseNextSetting = "That relay is not allowed by your organisation."
        val relay = m.entry("devices.relay")!!
        m.choose(relay, SettingValue.Text("direct"))
        assertEquals("That relay is not allowed by your organisation.", m.error(relay))
    }

    @Test fun offlineEnvironmentShowsAsOfAndOlderMossShowsPlainLine() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        assertNull(m.offlineAsOfText(SampleData.now))
        m.selectedEnvironment = "Laptop"
        val offline = m.offlineAsOfText(SampleData.now)
        assertNotNull(offline)
        assertTrue("offline text says as of: $offline", offline!!.startsWith("Offline · as of "))
        assertFalse(m.canEdit(m.entry("computer.level")!!))

        val oldClient = FakeEngineClient(Scenario.olderSettings)
        val oldModel = SettingsModel(oldClient, "1.0 (1)", PhoneApp.moss)
        oldModel.load()
        assertTrue(oldModel.olderMoss)
        assertTrue(oldModel.sections.isEmpty())
    }

    @Test fun settingsChangedRefreshesOpenSettings() = runTest {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        m.load()
        val updated = m.entry("account.label")!!.copy(value = SettingValue.Text("Updated on Mac"), asOf = SampleData.now + 1000)
        c.changeSettingElsewhere("Studio", updated)
        m.apply(EngineEvent.SettingsChanged("Studio", listOf("account.label")))
        assertEquals(SettingValue.Text("Updated on Mac"), m.entry("account.label")?.value)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SettingsUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun customizeShowsWhatTheEnvironmentSaidAndCanLoadAgain() {
        val engine = FakeEngineClient(Scenario.quiet)
        var first = true
        val client = object : EngineClient by engine {
            override suspend fun settingsList(computer: String?): List<SettingsComputerList> {
                if (!first) return engine.settingsList(computer)
                first = false
                throw SettingsRefused("Settings are busy.")
            }
            override suspend fun settingsLook() = settingsList(null)
        }
        val bot = SampleData.bots.first { it.id == "alpha" }
        val model = SettingsModel(client, "1", editingBot = bot)
        compose.setContent { MossTheme { SettingsScreen(model, "MOSS", {}, {}, bot = bot, only = "look") } }
        compose.onNodeWithText("Settings are busy.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("settings-try-again").performScrollTo().performClick()
        compose.onNodeWithTag("settings-row-bot:alpha.name").performScrollTo().assertIsDisplayed()
    }

    @Test fun aPageOfSettingsSaysThatItIsOpenABotsAndAConnectorsToo() {
        val engine = FakeEngineClient(Scenario.quiet)
        var looks = 0
        var lists = 0
        val client = object : EngineClient by engine {
            override suspend fun settingsList(computer: String?): List<SettingsComputerList> { lists++; return engine.settingsList(computer) }
            override suspend fun settingsLook(): List<SettingsComputerList> { looks++; return engine.settingsList(null) }
        }
        val bot = SampleData.bots.first { it.id == "alpha" }
        val pages = listOf(SettingsModel(client, "1", editingBot = bot), SettingsModel(client, "1", there = "Laptop"), SettingsModel(client, "1", PhoneApp.code))
        val shown = androidx.compose.runtime.mutableStateOf<SettingsModel?>(null)
        compose.setContent { MossTheme { shown.value?.let { model -> when (model) {
            pages[0] -> SettingsScreen(model, "MOSS", {}, {}, bot = bot)
            pages[1] -> SettingsScreen(model, "MOSS", {}, {}, plugin = "moss/github")
            else -> SettingsScreen(model, "MOSS Code", {}, {}, settingsFollowed = true)
        } } } }
        for (model in pages) {
            val before = looks
            compose.runOnIdle { shown.value = model }
            compose.waitForIdle()
            assertTrue("the page of ${model.there ?: model.app}", looks > before)
            compose.runOnIdle { shown.value = null }
            compose.waitForIdle()
            assertEquals(0, lists)
        }
        kotlinx.coroutines.runBlocking { pages.last().reloadSettings() }
        assertEquals(1, lists)
    }

    @Test fun savingANameContinuesAfterLeavingCustomize() {
        val engine = FakeEngineClient(Scenario.quiet)
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        val started = kotlinx.coroutines.CompletableDeferred<Unit>()
        val client = object : EngineClient by engine {
            override suspend fun settingsSet(computer: String, id: String, value: SettingValue, confirmed: Boolean): SettingsEntry {
                started.complete(Unit)
                answer.await()
                return engine.settingsSet(computer, id, value, confirmed)
            }
        }
        val bot = SampleData.bots.first { it.id == "alpha" }
        val model = SettingsModel(client, "1", editingBot = bot)
        val shown = androidx.compose.runtime.mutableStateOf(true)
        compose.setContent { MossTheme { if (shown.value) SettingsScreen(model, "MOSS", {}, { shown.value = false }, bot = bot, only = "look") } }
        compose.runOnIdle { model.setDraft("Meadow", model.entry("bot:alpha.name")!!) }
        compose.onNodeWithText("Save").performScrollTo().performClick()
        compose.waitForIdle()
        assertTrue(started.isCompleted)
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitForIdle()
        assertFalse(shown.value)
        answer.complete(Unit)
        compose.waitForIdle()
        assertEquals(SettingValue.Text("Meadow"), model.entry("bot:alpha.name")?.value)
    }

    @Test fun instructionsCanBeReadAgainAfterARefusal() {
        val engine = FakeEngineClient(Scenario.quiet)
        var first = true
        val client = object : EngineClient by engine {
            override suspend fun <T> host(request: HostRequest<T>): T {
                if (!first) return engine.host(request)
                first = false
                throw SettingsRefused("The instructions are busy.")
            }
        }
        val model = com.waifucave.moss.phone.vm.BotInstructionsModel("alpha", client)
        compose.setContent { MossTheme { com.waifucave.moss.phone.ui.BotInstructions("Alpha", model) } }
        compose.onNodeWithText("The instructions are busy.").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        compose.onNodeWithTag("bot-instructions").assertIsDisplayed()
    }

    @Test fun aRefusedDesignKeepsTheEditorAndExplainsWhy() {
        val engine = FakeEngineClient(Scenario.quiet)
        val model = SettingsModel(engine, "1", PhoneApp.code)
        kotlinx.coroutines.runBlocking { model.load() }
        engine.refuseNextSetting = "That design is unavailable."
        compose.setContent { MossTheme { com.waifucave.moss.phone.ui.ShardCreator(model) {} } }
        compose.onNodeWithTag("shard-shuffle").performScrollTo().performClick()
        compose.onNodeWithTag("shard-save").performClick()
        compose.onNodeWithText("That design is unavailable.").assertExists()
        compose.onNodeWithTag("shard-save").assertExists()
    }

    @Test fun helpStaysBehindQuestionMarkAndOlderMossShowsPlainLine() {
        val c = FakeEngineClient()
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        compose.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now) {
                MossTheme(dark = false) {
                    SettingsScreen(m, "MOSS", onUnpaired = {}, onBack = {})
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithText("Approval level").performScrollTo().performClick()
        // Help text is hidden behind the ? icon, not drawn under the row title.
        assertTrue(compose.onAllNodesWithText("Controls when MOSS asks for your approval", substring = true).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithContentDescription("About Approval level").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Controls when MOSS asks for your approval", substring = true).assertIsDisplayed()
        compose.onNodeWithText("OK").performClick()
        compose.waitForIdle()
    }

    @Test fun thePhoneRowKeepsThePairedEnvironmentName() {
        val model = SettingsModel(FakeEngineClient(), "1", PhoneApp.moss)
        compose.setContent { MossTheme(dark = true) { SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = {}) } }
        compose.waitForIdle()
        compose.onNodeWithText("Paired with " + requireNotNull(model.computer).name).assertIsDisplayed()
    }

    @Test fun searchingHelpOpensTheMatchingSetting() {
        val model = SettingsModel(FakeEngineClient(), "1", PhoneApp.moss)
        compose.setContent {
            MossTheme(dark = true) { SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = {}) }
        }
        compose.onNodeWithTag("settings-search").performTextInput("before running commands")
        compose.onNodeWithTag("settings-tab-levels").performScrollTo().performClick()
        compose.onNodeWithContentDescription("About Approval level").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithTag("settings-search").assertIsDisplayed()
    }

    @Test fun appearanceStandsOverNotificationsWithItsValueAndItsThreeChoices() {
        val fake = FakeEngineClient(); val model = SettingsModel(fake, "1", PhoneApp.moss)
        compose.setContent { MossTheme(dark = true) { SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = {}) } }
        compose.waitForIdle()
        val appearance = compose.onNodeWithTag("settings-tab-appearance").performScrollTo()
        assertTrue(appearance.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.Text].any { it.text == "System" })
        assertTrue(appearance.fetchSemanticsNode().positionInRoot.y < compose.onNodeWithTag("settings-tab-notifications").fetchSemanticsNode().positionInRoot.y)
        val entry = model.tabs.first { it.id == "appearance" }.entries.first()
        assertEquals(listOf("Light", "Dark", "System"), entry.choices.orEmpty().map { it.title })
    }

    @Test fun olderMossScreenShowsPlainLineAndPhoneRows() {
        val c = FakeEngineClient(Scenario.olderSettings)
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss)
        compose.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now) {
                MossTheme(dark = false) {
                    SettingsScreen(m, "MOSS", onUnpaired = {}, onBack = {})
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithText(m.olderMossLine).assertIsDisplayed()
        assertTrue(compose.onAllNodesWithText("This phone").fetchSemanticsNodes().isNotEmpty())
        compose.onNodeWithContentDescription("About MOSS").performClick()
        compose.onNodeWithText("Version").assertIsDisplayed()
    }
}

/** The list of a setting that isn't all there is, with something typed: what was typed can be taken. */
@RunWith(RobolectricTestRunner::class)
@org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SettingsTypedChoiceUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun typed(name: String, dark: Boolean, font: Float = 1f) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val client = FakeEngineClient().apply { openLists += "models" }
        val model = SettingsModel(client, "1", PhoneApp.moss)
        compose.setContent { Themed(dark, font) { MossTheme(dark = dark) { SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = {}) } } }
        compose.waitForIdle()
        val entry = model.entry("model.default")!!
        compose.onNodeWithTag("settings-tab-${model.tabs.first { t -> t.entries.any { it.id == entry.id } }.id}").performScrollTo().performClick()
        compose.onNodeWithTag("settings-choices-${entry.id}").performScrollTo().performClick()
        // The picker comes with the next composition, which the press alone doesn't bring in a test.
        compose.waitUntil(10_000) { compose.waitForIdle(); model.choices(entry).isNotEmpty() }
        compose.onNodeWithText("Search").performTextInput("gpt")
        compose.waitForIdle()
        val own = compose.onNodeWithTag("settings-choice-typed").performScrollTo().assertIsDisplayed()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings-choice-typed-$name.png")
        own.performClick()
        compose.waitUntil(10_000) { model.entry(entry.id)?.value == SettingValue.Text("gpt") }
        assertEquals(SettingValue.Text("gpt"), client.settingsSetCalls.last().value)
    }

    @Test fun light() = typed("light", dark = false)
    @Test fun dark() = typed("dark", dark = true)
    @Test fun largest() = typed("largest", dark = false, font = 2f)
}
