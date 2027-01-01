package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.AppIcons
import com.waifucave.moss.phone.vm.CardsModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A card that asks whether an app, or the person's mouse and keyboard, may be used: the small one on the phone (`AccessCard`). The iPhone's `AccessCardTests`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class AccessCardTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val app get() = SampleData.accessCards[0]

    @Test fun itSaysTheQuestionItsLinesAndWhatStandsForTheApp() {
        val shell = SampleData.accessCards[1].about()!!
        assertEquals("Allow Alpha to use Shell?", shell.question)
        assertEquals(listOf("This app can run commands.", "Always allow counts for all bots and agents."), shell.lines)
        assertEquals("S", shell.letter)
        assertEquals(listOf(AppMarkKind.App, AppMarkKind.App, AppMarkKind.Pointer), SampleData.accessCards.map { it.about()!!.mark })
        assertEquals(AppMarkKind.Browser, appMarkOf(OWN_BROWSER_ROW))
        assertEquals(listOf("G", "", "G"), SampleData.browserCards.map { it.about()!!.letter })
        assertEquals("9", appLetterOf("  9 to 5")); assertEquals("?", appLetterOf("…"))
    }

    /** A question of macOS (`approvals/question-card.ts`): the bot's words, macOS's in a box of their own, every answer in view, and the tapped one is the answer. */
    @Test fun aQuestionOfMacOSStandsApartFromTheBotsWordsAndEachOfItsButtonsAnswers() {
        val card = SampleData.questionCard
        val about = card.about()!!
        assertEquals("Answer macOS on Studio?", about.question)
        assertEquals(listOf("Alpha: “I need it to run the tests you asked for.”"), about.open)
        assertEquals("“claude” is an app downloaded from the Internet. Are you sure you want to open it?", about.asks)
        assertEquals(AppMarkKind.Question, about.mark)
        assertEquals(emptyList<String>(), about.lines)
        assertEquals(listOf("ok"), SampleData.questionStaysCard.also { assertNull(it.about()!!.reach) }.options.map { it.id })
        val pressed = mutableStateOf<CardOption?>(null)
        compose.setContent { MossTheme(false) { CompositionLocalProvider(LocalNow provides SampleData.now) { CardView(card, busy = false, note = null, onAnswer = { pressed.value = it }, onSettle = {}) } } }
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        for (said in listOf(about.does!!, about.open[0], "macOS asks", about.asks!!, about.reach!!)) compose.onNodeWithText(said).assertIsDisplayed()
        for (option in card.options) {
            compose.onNodeWithText(option.label).performClick(); compose.waitForIdle()
            assertEquals(option, pressed.value)
        }
    }

    @Test fun anyOtherCardAndABrokenOneKeepTheOrdinaryDrawing() {
        assertNull(SampleData.startAgentCard.about())
        assertNull(app.copy(options = emptyList()).about())
        assertNull("a kind of question this phone doesn't know is drawn from its fields", app.copy(access = "something-new").about())
    }

    @Test fun theOtherAnswersWaitBehindMoreOptionsAndEachAnswers() {
        val pressed = mutableStateOf<CardOption?>(null)
        compose.setContent { MossTheme(false) { CompositionLocalProvider(LocalNow provides SampleData.now) { CardView(app, busy = false, note = null, onAnswer = { pressed.value = it }, onSettle = {}) } } }
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        compose.onNodeWithText("Always allow").assertIsDisplayed()
        for (behind in listOf("Allow until MOSS restarts", "Allow once", "Refuse")) compose.onNodeWithText(behind).assertDoesNotExist()
        compose.onNodeWithText("More options").performClick(); compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        for (option in app.options) {
            compose.onNodeWithText(option.label).performClick(); compose.waitForIdle()
            assertEquals(option, pressed.value)
        }
    }

    /** A card that is no bot's and no session's names the environment that asks, and nothing where there is only one. */
    @Test fun aCardOfNobodyStandsUnderItsEnvironmentWhereThereIsMoreThanOne() {
        val card = SampleData.proposalCards[0]
        fun place(s: Scenario) = CardsModel(FakeEngineClient(s), PhoneApp.code, now = { SampleData.now }).let { m -> kotlinx.coroutines.runBlocking { m.load() }; m.place(card) }
        assertNull(place(Scenario.proposal))
        assertEquals("Studio", place(Scenario.multiHost))
    }

    @Test fun openedAtTheEndOfAConversationTheAnswersComeIntoView() {
        val fake = FakeEngineClient(Scenario.appAccess)
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), fake)
        val cards = CardsModel(fake, PhoneApp.moss, now = { SampleData.now })
        kotlinx.coroutines.runBlocking { cards.load() }
        compose.setContent { MossTheme(false) { CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true) { ConversationScreen(model, cards, onBack = {}) } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("More options").fetchSemanticsNodes().isNotEmpty() }
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        compose.onNodeWithText("Always allow").assertIsDisplayed()
        compose.onNodeWithText("More options").performClick(); compose.waitForIdle()
        compose.onNodeWithText("Allow once").assertIsNotEnabled()
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        for (answer in listOf("Always allow", "Allow until MOSS restarts", "Allow once", "Refuse")) compose.onNodeWithText(answer).assertIsDisplayed().assertIsEnabled()
    }

    @Test fun theIconIsAskedForOnceAndTheLetterStandsInWhereThereIsNone() = runTest {
        val fake = FakeEngineClient(Scenario.appAccess)
        val icons = AppIcons(fake)
        repeat(2) { icons.want("Studio", "opensky:com.example.notebook") }
        assertNotNull(icons.icon("Studio", "opensky:com.example.notebook"))
        assertNull("another environment's is its own", icons.icon("Laptop", "opensky:com.example.notebook"))
        assertEquals(1, fake.hostCalls.count { it.first == "settings.icon" })
        icons.want("Studio", "opensky:com.example.shell")
        assertNull(icons.icon("Studio", "opensky:com.example.shell"))
    }

    @Test fun onlyASmallPictureIsTaken() {
        val ask = HostCalls.appIcon("Studio", "opensky:x")
        assertNull(ask.answer("""{"png":null}""") { it })
        assertNull(ask.answer("""{"png":"bm90IGEgcGljdHVyZQ=="}""") { it })
        assertNotNull(ask.answer("""{"png":"${SampleData.APP_ICON_PNG}"}""") { it })
    }

    @Test fun settingsListsTheAppsWithTheirAnswers() = runTest {
        val model = SettingsModel(FakeEngineClient(Scenario.quiet), "1.0 (1)", PhoneApp.moss)
        model.load(); model.host.refresh()
        val tab = model.tabs.first { it.id == "opensky" }
        assertEquals("OpenSky", tab.title)
        assertEquals(listOf("Small window while an agent uses your screen", "Show a pointer in attached apps", "Proxy for MOSS's browser", "Your proxy's address", "Connect Chrome", "OpenSky for Chrome",
            "May unlock this Mac", "May answer macOS", "Password to unlock this Mac", "Your mouse and keyboard", "Your own browser", "Notebook", "Shell"), tab.entries.map { it.title })
        // OpenSky's own rows have its logo, which the environment answers as it does an app's icon.
        for (row in listOf("opensky:connect", "opensky:connect.state")) { model.icons.want("Studio", row); assertNotNull(row, model.icons.icon("Studio", row)) }
        val pointer = tab.entries.single { it.id == "computer.attachedPointer" }
        assertEquals("toggle", pointer.kind)
        assertEquals(listOf("moss", "moss-code"), pointer.apps)
        assertEquals(SettingValue.Bool(true), pointer.value)
        // Before the first answer the place is there and says so.
        val none = SettingsModel(FakeEngineClient(Scenario.idle), "1.0 (1)", PhoneApp.moss)
        none.load(); none.host.refresh()
        assertTrue(none.tabs.first { it.id == "opensky" }.entries.isEmpty())
        assertEquals("No apps yet", none.hostLine("opensky"))
    }
}
