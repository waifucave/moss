package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.ui.fieldWords
import com.waifucave.moss.phone.vm.BotInstructionsModel
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.HostSettingsModel
import com.waifucave.moss.phone.vm.NewBotModel
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.UUID

/** Settings' own pages of the paired environment: what a person holding only the phone can find and change there, in both apps. The iPhone's `HostSettingsTests`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class HostSettingsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private suspend fun made(app: PhoneApp = PhoneApp.moss): Pair<FakeEngineClient, SettingsModel> {
        val client = FakeEngineClient(Scenario.quiet)
        val model = SettingsModel(client, "1.0 (1)", app)
        model.load(); model.host.refresh()
        return client to model
    }
    private suspend fun FakeEngineClient.settle(kind: CardOption.Kind) { val card = cards().last(); answer(card, card.options.first { it.kind == kind }, emptyList()) }

    @Test fun archiveAndBringBackKeepTheSameBot() = runTest {
        val (client, model) = made()
        val bot = client.bots().first()
        val rows = model.botTabs("alpha").single { it.id == "conversation" }.entries.map { it.id }
        assertTrue(rows.containsAll(listOf("bot:alpha.speed", "bot:alpha.effort")))
        assertTrue(model.host.archive(bot))
        model.host.refresh()
        val archived = model.host.archivedBots.single { it.id == bot.id }
        assertEquals(bot.name, archived.name)
        model.host.restore(archived)
        assertTrue(client.bots().any { it.id == bot.id })
        assertTrue(model.host.archivedBots.isEmpty())
    }

    @Test fun whatANewBotShouldDoIsItsInstructionsAndEmptyIsTheBotOfToday() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = NewBotModel(c)
        m.load()
        m.name = "Cook"; m.task = "  Plan our meals.\nWe don't eat fish.\n"
        val cook = m.create()!!
        assertEquals("Plan our meals.\nWe don't eat fish.", c.host(HostCalls.instructions(cook.id)))
        assertEquals("the next one starts empty", listOf("", ""), listOf(m.name, m.task))
        m.name = "Hazel"; m.task = " \n "
        assertEquals("", c.host(HostCalls.instructions(m.create()!!.id)))
        m.name = "Late"; m.task = "Water the plants."
        c.failNext = FakeEngineClient.Failure("down")
        assertNull(m.create())
        assertEquals("a make that failed keeps the words", listOf("Late", "Water the plants."), listOf(m.name, m.task))
    }

    @Test fun whatABotShouldDoIsReadThenChangedAndSavedWhole() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = BotInstructionsModel("alpha", c)
        assertFalse("nothing to save before the text there was read", m.changed)
        m.load()
        val there = m.saved!!
        assertTrue(there.isNotEmpty()); assertEquals(there, m.draft)
        m.draft = "$there Ask before you buy anything."
        assertTrue(m.changed)
        assertTrue(m.save())
        assertFalse(m.changed)
        assertEquals("$there Ask before you buy anything.", c.host(HostCalls.instructions("alpha")))
        c.keepsInstructions = true
        m.draft = "Something else"
        assertFalse(m.save())
        assertEquals("Update MOSS on this environment to change this here.", m.note)
        assertEquals("the words stay", "Something else", m.draft)
    }

    @Test fun theTabsAreTheDesktopsWithPluginFieldsUnderPlugins() = runTest {
        for (app in PhoneApp.entries) {
            val (_, model) = made(app)
            val titles = model.tabs.map { it.title }
            assertEquals(listOf("Plugins", "Tools", "OpenSky", "Private files", "Telemetry", "Approval level", "Voice"), titles.takeLast(7))
            assertTrue(titles.indexOf("Keys and sign-ins") in 0 until titles.indexOf("Devices"))
            assertEquals(listOf("Units", "Home town", "Severe weather only"), model.fieldsOf("weather").map { fieldWords(it.title) })
            val ids = model.tabs.flatMap { it.entries }.map { it.id }
            assertEquals("each setting is under one tab", ids.size, ids.toSet().size)
        }
    }

    @Test fun anOlderMossAndAnotherEnvironmentKeepTheListsOwnTabs() = runTest {
        val (client, model) = made()
        model.selectedEnvironment = "Laptop"
        assertFalse(model.hostHere)
        assertEquals(listOf("levels"), model.tabs.map { it.id })
        client.offersHostPages = false
        val older = SettingsModel(client, "1", PhoneApp.moss)
        older.load(); older.host.refresh()
        assertTrue(older.tabsReady)
        assertFalse(older.hostHere)
        assertFalse(older.tabs.any { it.id == "privacy" })
    }

    @Test fun aPluginIsSwitchedMutedAndRemovedWithTheEnginesOneCard() = runTest {
        val (client, model) = made()
        val host = model.host
        val weather = host.plugins.first { it.id == "weather" }
        host.setPlugin(weather, false)
        assertEquals("Off", host.plugins.first { it.id == "weather" }.state.words)
        host.loadMuted()
        host.setMuted(weather, true)
        assertEquals(listOf("weather"), host.muted)
        host.setMuted(weather, false)
        assertEquals(emptyList<String>(), host.muted)
        assertFalse("what came with MOSS is switched off, never removed", host.plugins.first { it.id == "moss/web" }.removable)

        val before = client.cards().size
        host.remove(weather)
        assertEquals(HostSettingsModel.CARD_NOTE, host.notes["remove:weather"])
        assertEquals("one card, the engine's own", before + 1, client.cards().size)
        assertEquals(client.cards().last().id, host.raisedCard)
        assertTrue("nothing goes before the answer", host.plugins.any { it.id == "weather" })
        client.settle(CardOption.Kind.approve)
        model.cardSettled(); host.refresh()
        assertFalse(host.plugins.any { it.id == "weather" })
        assertNull(host.raisedCard); assertTrue(host.notes.isEmpty())
    }

    @Test fun aPluginsOwnFieldsChangeAndTheOneThatAsksRaisesItsCard() = runTest {
        val (client, model) = made()
        model.choose(model.entry("plugin:weather.units")!!, SettingValue.Text("imperial"))
        assertEquals(listOf("plugin:weather.units"), client.settingsSetCalls.map { it.id })
        val severe = model.entry("plugin:weather.severeOnly")!!
        assertTrue(model.canEdit(severe))
        model.setToggle(severe, true)
        assertEquals(HostSettingsModel.CARD_NOTE, model.error(severe))
        model.cardSettled()
        assertNull(model.error(severe))
        val sent = client.hostCalls.last { it.first == "plugin.settings.set" }.second
        assertTrue(sent.contains("\"noSecret\":true") && sent.contains("\"key\":\"severeOnly\""))
        val speak = model.entry("plugin:moss/voice.speakReplies")!!
        model.setToggle(speak, true)
        assertEquals("Speak replies is MOSS's too", SettingValue.Bool(true), model.entry(speak.id)?.value)
    }

    @Test fun oneToolAtATimeAndEveryToolOfAPlugin() = runTest {
        val (_, model) = made()
        val host = model.host
        host.loadTools()
        fun web() = host.tools!!.first { it.server == "web" }
        assertNull("set apart", web().permission)
        host.setTool("web", "WebFetch", ToolPermission.deny)
        assertEquals(listOf(ToolPermission.allow, ToolPermission.deny), web().tools.map { it.permission })
        host.setTool("web", null, ToolPermission.ask)
        assertEquals(ToolPermission.ask, web().permission)
        host.setTool("web", "WebSearch", ToolAvailability.Off)
        assertEquals(ToolAvailability.Off, web().tools.first().availability)
        assertEquals("Alpha", host.botName(web().tools[1].rules[0].bot))
        host.takeBack("web", "WebFetch", "alpha")
        assertTrue(web().tools[1].rules.isEmpty())
    }

    @Test fun aConnectorsToolsStandInTheEnginesTwoGroupsAndAGroupIsSetAtOnce() = runTest {
        val (client, model) = made()
        val host = model.host
        host.loadTools()
        fun notes() = host.tools!!.first { it.server == "notes" }
        assertEquals(listOf("Read only" to 11, "Can change things" to 14), notes().parts.map { it.title to it.tools.size })
        assertEquals("a connector that isn't connected yet has no tools to show", listOf("moss/slack"), host.waitingTools.map { it.plugin })
        // One that marks none of its tools: one group, all at Ask, and a line that says why.
        val billing = host.tools!!.first { it.server == "billing" }
        assertEquals(listOf("Can change things" to ToolPermission.ask), billing.parts.map { it.title to it.permission })
        assertEquals("Billing doesn't say which of its tools only read, so all of them start at Ask.", billing.unmarkedLine)
        assertNull(notes().unmarkedLine)
        host.setTools("notes", notes().parts[1], ToolPermission.deny)
        assertEquals(ToolPermission.deny, notes().parts[1].permission)
        assertNull("the other group stays as it was", notes().parts[0].permission)
        assertTrue(client.hostCalls.last { it.first == "tool.setPermission" }.second.contains("\"tools\":[\"create_page\","))
        // What a card kept for the coding sessions is on its tool's row, and is taken back there.
        val kept = notes().tools.first { it.name == "add_row" }.rules.single()
        assertEquals("Coding sessions", host.botName(kept.bot))
        host.takeBack("notes", "add_row", kept.bot)
        assertTrue(notes().tools.first { it.name == "add_row" }.rules.isEmpty())
    }

    @Test fun privateFilesAreAddedAndRemoved() = runTest {
        val host = made().second.host
        assertEquals(listOf("~/Private", "~/Documents/taxes.pdf"), host.rules.map { it.place })
        assertTrue(host.addPrivate(" ~/Journal "))
        host.removePrivate(host.rules[0])
        assertEquals(listOf("~/Documents/taxes.pdf", "~/Journal"), host.rules.map { it.place })
        assertFalse(host.addPrivate("Journal"))
        // The engine's own words for it.
        assertEquals("Type a folder or file, like ~/Private", host.notes["reads.add"])
    }

    @Test fun aPrivateFolderThatNeverReachedTheEnvironmentIsNotCalledWronglyTyped() = runTest {
        val fake = FakeEngineClient(Scenario.quiet)
        val lost = object : EngineClient by fake {
            override suspend fun <T> host(request: HostRequest<T>): T = if (request.method == "reads.deny") throw IllegalStateException("not reached") else fake.host(request)
        }
        val model = SettingsModel(lost, "1.0 (1)", PhoneApp.moss)
        model.load(); model.host.refresh()
        assertFalse(model.host.addPrivate("~/Journal"))
        assertEquals("Private files may not have been changed. Look before you try again.", model.host.notes["reads.add"])
    }

    @Test fun aSavedSecretAndAProvidersFirstKeyAreSentOnceAndKeptNowhereHere() = runTest {
        val (client, model) = made()
        val host = model.host
        val value = UUID.randomUUID().toString()
        host.loadSecrets()
        assertTrue(host.saveSecret("mail", "Send the digest", value))
        assertEquals(listOf("calendar", "home-hub", "mail"), host.secrets?.map { it.name })
        assertTrue(host.removeSecret("mail"))
        assertEquals(2, host.secrets?.size)
        host.loadProviders()
        assertEquals("the one with a key isn't offered", listOf("Groq", "Mistral", "xAI"), host.providers?.map { it.name })
        assertTrue(host.saveKey(host.providers!![0], value))
        assertEquals(listOf("Mistral", "xAI"), host.providers?.map { it.name })
        assertEquals(2, client.typedValuesTaken)
        assertFalse("a typed value never goes by the plain call", client.hostCalls.any { value in it.second })
        assertFalse(host.notes.values.any { value in it })
        client.offersHostPages = false
        assertFalse(host.saveSecret("mail", "Send", value))
        assertEquals("The secret may not have been saved. Look before you try again.", host.notes["secret"])
        val code = made(PhoneApp.code).second
        code.host.loadSecrets()
        assertNull("the bots' secrets are MOSS's", code.host.secrets)
    }

    @Test fun aDeviceIsRenamedMadeMainAndRemoved() = runTest {
        val (client, model) = made(PhoneApp.code)
        val host = model.host
        assertTrue(host.rename(host.devices[1], "Travel laptop"))
        assertEquals("Travel laptop", host.devices[1].name)
        host.makeMain(host.devices[1])
        assertEquals(HostSettingsModel.CARD_NOTE, host.notes["device:laptop0000000002"])
        assertTrue("the card is not answered yet", host.devices[0].isMain)
        client.settle(CardOption.Kind.approve)
        host.refresh()
        assertEquals(listOf(false, true, false), host.devices.map { it.isMain })
        host.remove(host.devices[2])
        client.settle(CardOption.Kind.deny)
        host.refresh()
        assertEquals("a no changes nothing", 3, host.devices.size)
    }

    @Test fun eachDevicesPageOffersWhatThatDeviceCanDo() {
        val main = HostDevice("a", "Studio", isMain = true, online = true)
        val here = HostDevice("b", "Laptop", isSelf = true, online = true)
        val other = HostDevice("c", "Server")
        val phone = HostDevice("p", "Phone", HostDevice.Kind.Phone, isCaller = true)
        val group = listOf(main, here, other, phone)
        assertEquals(listOf(listOf(HostDevice.Offer.TransferMain), emptyList(), listOf(HostDevice.Offer.Remove), listOf(HostDevice.Offer.Leave)), group.map { it.offers(group) })
        // An environment from before the group doesn't say which row is this phone's.
        val before = listOf(main, here, other, phone.copy(isCaller = false))
        assertEquals(listOf(listOf(HostDevice.Offer.Remove), listOf(HostDevice.Offer.MakeMain), listOf(HostDevice.Offer.MakeMain, HostDevice.Offer.Remove), listOf(HostDevice.Offer.Remove)), before.map { it.offers(before) })
    }

    @Test fun aDeviceTheEnvironmentNeverConfirmedIsSaidApartAndCanOnlyBeRemoved() {
        val row = """{"id":"laptop0000000002","name":"Laptop","kind":"desktop","runsCore":true,"isThis":true,"isMain":true,"online":true}"""
        val odd = """{"id":"other00000000009","name":"Unknown","kind":"desktop","runsCore":false,"isThis":false,"isMain":false,"online":false}"""
        val devices = HostCalls.devices.answer("""{"devices":[$row],"unconfirmed":[$odd]}""") { it }
        assertEquals(listOf(false, true), devices.map { it.isUnconfirmed })
        assertEquals(listOf(HostDevice.Offer.Remove), devices[1].offers(devices))
        assertEquals("Environment · Not confirmed, so it isn't let in", com.waifucave.moss.phone.ui.deviceLine(devices[1], 0))
        assertEquals(1, HostCalls.devices.answer("""{"devices":[$row]}""") { it }.size)
    }

    @Test fun thisPhoneLeavesOnItsOwnRowOnceTheCardIsAnswered() = runTest {
        val (client, model) = made(PhoneApp.code)
        val host = model.host
        val phone = host.devices.first { it.isCaller }
        host.leave(phone)
        assertEquals(HostSettingsModel.CARD_NOTE, host.notes["device:${phone.id}"])
        assertEquals("the card is not answered yet", 3, host.devices.size)
        client.settle(CardOption.Kind.approve)
        host.refresh()
        assertTrue(host.devices.none { it.isCaller })
    }

    @Test fun theEnginesTwoAnswersToAChange() {
        for (json in listOf("""{"applied":true}""", """{"ok":true}""")) assertEquals(HostOutcome.Applied, HostCalls.removePlugin("weather").answer(json) { it })
        assertEquals(HostOutcome.Card("card_0a1b2c3d"), HostCalls.removePlugin("weather").answer("""{"applied":false,"card":"card_0a1b2c3d"}""") { it })
        assertThrows(NotSaved::class.java) { HostCalls.removePlugin("weather").answer("{}") { it } }
    }

    @Test fun aReadRuleReadsAsItsPlaceAndUnreadableRowsAreLeftOut() {
        assertEquals(listOf("~/Private", "/opt/keys", "C:/Keys", "Every file", "~/a[1].txt"),
            listOf("Read(~/Private/**)", "Read(//opt/keys/**)", "Read(//C:/Keys/**)", "Read", "Read(~/a\\[1\\].txt)").map(ReadRule::placeOf))
        val rows = HostCalls.plugins.answer("""{"plugins":[{"id":"a"},{"id":"b","name":"B","state":"found","enabled":false,"source":"npm"}]}""") { it }
        assertEquals(listOf("Waits for your OK"), rows.map { it.state.words })
    }

    // The screens, pressed as a person does.

    private fun show(app: PhoneApp = PhoneApp.moss, fontScale: Float = 1f, scenario: Scenario = Scenario.quiet): FakeEngineClient {
        val client = FakeEngineClient(scenario)
        val model = SettingsModel(client, "1.0 (1)", app)
        val cards = CardsModel(client, app, now = { SampleData.now })
        compose.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now, LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                MossTheme(dark = false) {
                    androidx.compose.runtime.LaunchedEffect(cards) { cards.run() }
                    SettingsScreen(model, "MOSS", onUnpaired = {}, onBack = {}, cards = cards)
                }
            }
        }
        compose.waitForIdle()
        return client
    }
    private fun press(vararg tags: String) = tags.forEach { compose.onNodeWithTag(it).performScrollTo().performClick(); compose.waitForIdle() }

    private fun missingList(method: String) {
        val engine = FakeEngineClient(Scenario.quiet)
        var first = true
        val client = object : EngineClient by engine {
            override suspend fun <T> host(request: HostRequest<T>): T {
                if (first && request.method == method && (method != "plugin.auth.list" || request.params.optString("id") == "moss/model-mistral")) {
                    first = false
                    throw SettingsRefused("That list is busy.")
                }
                return engine.host(request)
            }
        }
        val model = SettingsModel(client, "1")
        compose.setContent { MossTheme { SettingsScreen(model, "MOSS", {}, {}) } }
        compose.waitForIdle()
    }

    @Test fun aPartialListKeepsTheRowsItHasAndCanBeReadAgain() {
        missingList("plugin.auth.list")
        press("settings-tab-keys", "settings-add-provider")
        compose.onNodeWithText("That list is busy.").assertExists()
        compose.onNodeWithTag("settings-provider-moss/model-mistral#0").assertDoesNotExist()
        press("settings-read-again")
        compose.onNodeWithTag("settings-provider-moss/model-mistral#0").assertExists()
        compose.onNodeWithText("That list is busy.").assertDoesNotExist()
    }

    /** A list asked for before a change and answered after it doesn't put the old choice back. */
    @Test fun anAnswerThatComesLateDoesntUndoAChoice() = runTest {
        val engine = FakeEngineClient(Scenario.quiet)
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        var late = false
        val client = object : EngineClient by engine {
            override suspend fun <T> host(request: HostRequest<T>): T {
                val answer = engine.host(request)
                if (late && request.method == "tool.permissions") { late = false; gate.await() }
                return answer
            }
        }
        val host = HostSettingsModel(client, PhoneApp.moss)
        late = true
        val early = launch { host.loadTools() }
        testScheduler.runCurrent()
        assertFalse("its answer is on the way", late)
        host.setTool("web", "WebFetch", ToolPermission.deny)
        gate.complete(Unit)
        early.join()
        assertEquals(ToolPermission.deny, host.tools!!.first { it.server == "web" }.tools.first { it.name == "WebFetch" }.permission)
    }

    @Test fun toolsCanBeReadAgainAfterARefusal() {
        missingList("tool.permissions")
        press("settings-tab-tools")
        compose.onNodeWithText("That list is busy.").assertExists()
        press("settings-read-again")
        compose.onNodeWithTag("settings-tools-web").assertExists()
    }

    @Test fun removingAPluginShowsTheEnginesOneCardOverSettings() {
        show()
        press("settings-tab-plugins", "settings-plugin-weather", "settings-plugin-remove")
        compose.onNodeWithText("Needs you").assertIsDisplayed()
        compose.onAllNodesWithText("Remove this plugin?").assertCountEquals(1)
        compose.onNodeWithContentDescription("Back").performClick()
        compose.waitForIdle()
        compose.onNodeWithText(HostSettingsModel.CARD_NOTE).performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("settings-plugin-switch").assertIsOn()
    }

    @Test fun oneToolIsSetAloneOnItsPage() {
        val client = show(PhoneApp.code)
        press("settings-tab-tools", "settings-tools-web", "settings-tool-WebFetch")
        compose.onNodeWithText("Ask").performClick()
        compose.onNodeWithText("Always block").performClick()
        compose.waitForIdle()
        assertEquals("tool.setPermission", client.hostCalls.last { it.first.startsWith("tool.set") }.first)
        compose.onNodeWithText("Always block").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Always allow").assertIsDisplayed()
    }

    @Test fun aConnectorsToolIsSetInItsRowAndAGroupWithOnePress() {
        val client = show(PhoneApp.code)
        press("settings-tab-plugins", "settings-plugin-mcp-notes")
        compose.onNodeWithTag("settings-tools-read-only").performScrollTo()
        compose.onAllNodesWithText("Mixed")[0].performClick()
        // (Two tools of it are blocked already: the menu's own item is the last.)
        compose.onAllNodesWithText("Always block").onLast().performClick()
        compose.waitForIdle()
        assertTrue(client.hostCalls.last { it.first == "tool.setPermission" }.second.contains("\"tools\":[\"search\","))
    }

    @Test fun aPrivatePlaceAndADevicesNameAreTyped() {
        show()
        press("settings-tab-privacy")
        compose.onNodeWithTag("settings-private-field").performScrollTo().performTextInput("~/Journal")
        press("settings-private-add")
        compose.onNodeWithText("~/Journal").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.waitForIdle()
        press("settings-tab-devices", "settings-device-laptop0000000002")
        compose.onNodeWithTag("settings-device-name").performTextReplacement("Travel laptop")
        press("settings-device-save")
        compose.onAllNodesWithText("Travel laptop").onFirst().assertIsDisplayed()
    }

    /** Beside "This device" too, and at the largest text: what a device is and whether it is on, read to its end. */
    @Test fun aDevicesLineSaysWhetherItIsOnAtTheLargestText() {
        show(fontScale = 2f)
        press("settings-tab-devices")
        val lines = compose.onAllNodes(hasText(" · Online now", substring = true), useUnmergedTree = true)
        assertTrue(lines.fetchSemanticsNodes().isNotEmpty())
        for (i in lines.fetchSemanticsNodes().indices) {
            val drawn = mutableListOf<TextLayoutResult>()
            lines[i].performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(drawn) }
            val d = drawn.first(); val last = d.lineCount - 1; val words = d.layoutInput.text.text
            assertEquals(words, words.length, d.getLineEnd(last))
            assertFalse(words, d.isLineEllipsized(last))
            assertTrue("$words is inside its place", (0..last).all { d.getLineRight(it) <= d.size.width + 1 } && d.getLineBottom(last) <= d.size.height + 1)
        }
        compose.onNodeWithText("Phone · Online now", useUnmergedTree = true).assertExists()
    }

    @Test fun aTypedKeyIsMaskedAndGoneOnceSent() {
        val client = show()
        val value = UUID.randomUUID().toString()
        press("settings-tab-keys", "settings-add-provider", "settings-provider-moss/model-mistral#0")
        type("Paste a key", value)
        press("settings-key-save")
        assertEquals(1, client.typedValuesTaken)
        compose.onNodeWithTag("settings-add-provider").performScrollTo().assertIsDisplayed()
    }

    /** Types into the entry card's field that has this hint, which draws what is typed as dots. */
    private fun type(hint: String, value: String) {
        fun find(view: android.view.View): android.widget.EditText? = when (view) {
            is android.widget.EditText -> view.takeIf { it.hint?.toString() == hint }
            is android.view.ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { find(view.getChildAt(it)) }
            else -> null
        }
        compose.waitForIdle()
        compose.runOnIdle {
            val window = compose.activity.window
            val field = requireNotNull(find(window.decorView)) { "no field says $hint" }
            assertTrue("no picture of it", window.attributes.flags and android.view.WindowManager.LayoutParams.FLAG_SECURE != 0)
            field.setText(value)
            assertTrue("dots", field.transformationMethod is android.text.method.PasswordTransformationMethod)
        }
    }

    @Test fun aConnectorSetUpByHandIsFilledInAndSwitchedOnFromThePhone() = runTest {
        val client = FakeEngineClient(Scenario.connectToken)
        val model = SettingsModel(client, "1.0 (1)", PhoneApp.moss)
        val host = model.host
        model.load(); host.refresh()
        fun github() = host.plugins.first { it.id == "moss/github" }
        val up = github().setUp!!
        assertEquals(listOf(4, 1), listOf(up.steps.size, up.steps.count { it.page != null }))
        assertEquals("github" to false, up.connector to up.signIn)
        host.setPlugin(github(), true)
        assertEquals("Fill in Token first: the steps on GitHub's page say where it comes from.", host.notes["plugin:moss/github"])
        val value = UUID.randomUUID().toString()
        assertTrue(model.setSecret(model.fieldsOf("moss/github").single(), value))
        assertEquals(true to null, model.fieldsOf("moss/github").single().let { it.set to it.value })
        host.setPlugin(github(), true)
        assertTrue(github().enabled)
        assertFalse(client.hostCalls.any { value in it.second })
        assertTrue(client.settingsSetCalls.isEmpty())
        host.loadSignIns("moss/slack")
        assertEquals(listOf(ServiceSignIn(0, "Slack", false, "Signed out")), host.signIns["moss/slack"])
        assertTrue(host.plugins.first { it.id == "moss/mac-calendar" }.macAsks)
    }

    /** Claude on Google Cloud: a key the environment has for Gemini is taken over with one press, without coming here; a model its place doesn't have is shown and
     *  can't be chosen. */
    @Test fun claudeOnGoogleTakesOverTheKeyKeptForGeminiAndShowsWhatItsPlaceHasNot() = runTest {
        val client = FakeEngineClient(Scenario.claudeOnGoogle)
        val model = SettingsModel(client, "1.0 (1)", PhoneApp.moss)
        val host = model.host
        model.load(); host.refresh(); host.loadProviders()
        val provider = host.providers!!.first { it.plugin == "moss/model-vertex-anthropic" }
        assertEquals("Claude on Google Cloud" to 1, provider.name to provider.saved)
        assertNull(host.providers!!.first { it.name == "Mistral" }.saved)
        assertEquals(4, host.plugins.first { it.id == provider.plugin }.setUp?.steps?.size)
        assertEquals(listOf("Project ID", "Where Claude runs"), model.fieldsOf(provider.plugin).map { it.title })
        assertTrue(host.useSavedKey(provider))
        assertFalse(provider in host.providers!!)
        assertEquals(0, client.typedValuesTaken)
        val entry = model.entry("model.default")!!
        model.loadChoices(entry)
        val off = model.choices(entry).first { it.off != null }
        val on = model.choices(entry).first { it.detail != null }
        model.choose(entry, off.value, off)
        assertFalse(model.entry("model.default")!!.value == off.value)
        model.choose(entry, on.value, on)
        assertEquals(on.value, model.entry("model.default")!!.value)
    }

    @Test fun aStepsPageIsAWebAddressOrNothing() {
        val rows = HostCalls.plugins.answer("""{"plugins":[{"id":"a","name":"A","state":"off","enabled":false,"source":"index","setUp":{"connector":"a",
            "steps":[{"text":"One","url":"file:///tmp/x"},{"text":"Two","url":"https://example.com/new"},{"text":3}]}}]}""") { it }
        assertEquals(listOf(PluginSetUp.Step("One"), PluginSetUp.Step("Two", "https://example.com/new")), rows.single().setUp?.steps)
    }

    /** The card leaves the screen as it is answered, and what it had begun ends with it: the connector's page is still found, once. A no opens none. */
    @Test fun aYesToSetUpFindsItsPageThoughTheCardWentAway() = runTest {
        for (yes in listOf(true, false)) {
            val c = FakeEngineClient(FakeEngineClient.Scenario.connectToken)
            val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
            m.load()
            val card = m.cards.single()
            val screen = kotlinx.coroutines.Job()
            c.beforeAnswer = { m.apply(EngineEvent.CardResolved(card.id)); screen.cancel(); kotlinx.coroutines.yield() }
            kotlinx.coroutines.CoroutineScope(coroutineContext + screen).launch { m.answerShown(card, card.options.first { (it.kind == CardOption.Kind.deny) != yes }) }.join()
            assertEquals(if (yes) SetUpPlace("moss/github") else null, m.setUpPage())
            assertNull("only once", m.setUpPage())
        }
    }

    /** A bot of another environment asked: the page is that one's, as long as it can be asked. An older MOSS here, which would show its own, opens none. */
    @Test fun aYesToACardOfAnotherEnvironmentLeadsToThePageThere() = runTest {
        suspend fun answered(prepare: (FakeEngineClient) -> Unit): SetUpPlace? {
            val c = FakeEngineClient(Scenario.connectThere)
            val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
            m.load()
            prepare(c)
            val card = m.cards.single()
            m.answerShown(card, card.options.first { it.kind == CardOption.Kind.approve })
            return m.setUpPage()
        }
        assertEquals(SetUpPlace("moss/github", "Laptop"), answered {})
        assertNull(answered { it.setOnline("Laptop", false) })
        assertNull(answered { it.knowsOthers = false })
    }

    /** The page of a connector on another environment: what is entered and switched goes there, and to no other. */
    @Test fun aConnectorOfAnotherEnvironmentIsFilledInAndSwitchedOnThere() = runTest {
        val c = FakeEngineClient(Scenario.connectThere)
        val m = SettingsModel(c, "1.0 (1)", PhoneApp.moss, there = "Laptop")
        m.load(); m.host.refresh()
        assertEquals("Laptop" to "On Laptop", m.named to m.place)
        assertTrue(m.setSecret(m.fieldsOf("moss/github").single(), "made-up"))
        m.host.setPlugin(m.host.plugins.first { it.id == "moss/github" }, true)
        assertTrue(m.host.plugins.first { it.id == "moss/github" }.enabled)
        assertEquals(listOf("Laptop"), c.settingsList(null).filter { l -> l.entries.any { it.id == "plugin:moss/github.token" && it.set == true } }.map { it.computer })
        assertTrue(c.host(HostCalls.plugins).none { it.id == "moss/github" })
        assertTrue(c.hostCalls.filter { it.first == "plugin.setEnabled" }.let { it.size == 1 && "\"computer\":\"Laptop\"" in it.single().second })
        assertTrue(c.hostCalls.none { "made-up" in it.second })
    }

    @Test fun aYesToACardOfAnotherEnvironmentOpensThePageThere() {
        val client = FakeEngineClient(Scenario.connectThere)
        val l = com.waifucave.moss.phone.client.FakeLaunch.of(com.waifucave.moss.phone.ui.AppLaunch.Screen.conversation, scenario = Scenario.connectThere, openID = "alpha").still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { com.waifucave.moss.phone.ui.MossApp(client, l.launch, false) }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Set up").fetchSemanticsNodes().isNotEmpty() }
        val shown = System.nanoTime()
        compose.mainClock.advanceTimeBy(2_000)
        compose.waitUntil(10_000) { (System.nanoTime() - shown) / 1_000_000 >= 2 * com.waifucave.moss.phone.vm.ARM_MS }
        compose.onNodeWithText("Set up").assertIsEnabled().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Before it works").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("settings-set-up-place").performScrollTo().assertTextEquals("On Laptop")
        type("Paste it here", "made-up-" + UUID.randomUUID())
        compose.onNodeWithContentDescription("Save Token").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Saved").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Before it works").fetchSemanticsNodes().isEmpty() }
    }

    /** "Set up GitHub?": the yes opens its page, the token is entered there once and never shown again, and the switch goes on. */
    @Test fun aYesToSetUpOpensThePageWhereTheTokenIsEnteredOnce() {
        val client = FakeEngineClient(Scenario.connectToken)
        val l = com.waifucave.moss.phone.client.FakeLaunch.of(com.waifucave.moss.phone.ui.AppLaunch.Screen.conversation, scenario = Scenario.connectToken, openID = "alpha").still()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { com.waifucave.moss.phone.ui.MossApp(client, l.launch, false) }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Set up").fetchSemanticsNodes().isNotEmpty() }
        // A card takes no press in its first moment: the animation's clock and the model's own both have to pass it, and the second stands still in a sleep.
        val shown = System.nanoTime()
        compose.mainClock.advanceTimeBy(2_000)
        compose.waitUntil(10_000) { (System.nanoTime() - shown) / 1_000_000 >= 2 * com.waifucave.moss.phone.vm.ARM_MS }
        compose.onNodeWithText("Set up").assertIsEnabled().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Before it works").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("settings-set-up-page").assertExists()
        compose.onNodeWithTag("settings-key-plugin:moss/github.token").performScrollTo()
        val value = "made-up-" + UUID.randomUUID()
        type("Paste it here", value)
        compose.onNodeWithContentDescription("Save Token").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Saved").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Replace Token").assertExists()
        compose.onNodeWithContentDescription("Remove Token").assertExists()
        assertEquals(1, client.typedValuesTaken)
        compose.onAllNodesWithText(value, substring = true).assertCountEquals(0)
        compose.runOnIdle { assertEquals("nothing left to hide", 0, compose.activity.window.attributes.flags and android.view.WindowManager.LayoutParams.FLAG_SECURE) }
        compose.onNodeWithTag("settings-plugin-switch").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("settings-plugin-switch").assertIsOn()
    }

    /** Meta's one field is a plain one: it takes what is typed while the connector is off, and shows it. */
    @Test fun aPlainFieldIsTypedAndStaysReadable() {
        show(scenario = Scenario.connectToken)
        press("settings-tab-plugins", "settings-plugin-moss/meta")
        compose.onNode(hasSetTextAction()).performScrollTo().performTextInput("made-up-id")
        compose.waitForIdle()
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Save").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("made-up-id").assertIsDisplayed()
    }

    @Test fun whatIsLeftForTheEnvironmentIsSaidWithItsName() {
        show(scenario = Scenario.connectToken)
        press("settings-tab-plugins", "settings-plugin-moss/slack")
        compose.onNodeWithText("Finish the sign-in on Studio: MOSS, Settings, Plugins, Slack.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        press("settings-plugin-moss/mac-calendar")
        compose.onNodeWithText("macOS asks on Studio. Connect it there: MOSS, Settings, Plugins.").assertIsDisplayed()
    }

    @Test fun aSearchOpensThePluginAndTheAddProviderPage() {
        show()
        compose.onNodeWithTag("settings-search").performTextInput("add a provider")
        compose.onNodeWithText("Keys and sign-ins").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("settings-provider-search").assertIsDisplayed()
    }
}
