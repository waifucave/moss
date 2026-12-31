package com.waifucave.moss.phone

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.demo.DemoContent
import com.waifucave.moss.phone.demo.DemoEngineClient
import com.waifucave.moss.phone.demo.NotInDemo
import com.waifucave.moss.phone.demo.OffersDemo
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The demo: each message the shops' reviewers are told to type gets its answer, in both languages, and nothing of it reaches a pairing or stays on the phone. */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class DemoTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @After fun ownWords() = PhoneWords.choose("system")
    private val context: Context get() = compose.activity

    /** Each answer is a job of the scope the demo was given. */
    private suspend fun CoroutineScope.answered() = coroutineContext.job.children.toList().joinAll()
    private suspend fun DemoEngineClient.last(session: String) = history(session, null, 60).messages.last()

    @Test fun everyMessageOfTheReviewersNotesGetsItsAnswer(): Unit = runBlocking {
        val rows = listOf(
            Triple("en", false, listOf("What is on my list today?" to "Three things today", "Plan a quiet weekend by the sea" to "Here is a quiet one")),
            Triple("en", true, listOf("Run the tests" to "24 tests", "Make the title larger" to "The title is larger", "Add a dark mode" to "a dark look")),
            Triple("ja", false, listOf("今日の予定は？" to "今日は3つ", "海辺で静かな週末を計画して" to "静かなプラン")),
            Triple("ja", true, listOf("テストを実行して" to "24件のテスト", "タイトルを大きくして" to "24から32")))
        for ((language, code, asked) in rows) {
            val client = DemoEngineClient(DemoContent.read(context, language), this, pace = 0)
            val session = if (code) client.startSession(StartRequest("moss-code", "Demo computer", "/demo/garden-site")) else client.bots().first().mainSession
            for ((words, answer) in asked) {
                client.send(session, words, "m-$words", emptyList(), emptyList())
                answered()
                assertTrue("$words: ${client.last(session).text}", answer in client.last(session).text)
            }
        }
    }

    @Test fun fileMatchesThePatchAndSessionEditsLastOneVisit(): Unit = runBlocking {
        val content = DemoContent.read(context, "en")
        val client = DemoEngineClient(content, this)
        val id = "demo-search"
        val file = client.sessionFiles(id, "", 0).entries!!.single().name
        val patch = client.code.compare(id, null, null).files.single()
        assertEquals(file, patch.path)
        assertEquals(patch.lines.last().text, client.sessionFiles(id, file, 0).data!!.decodeToString())
        assertEquals("ask-risky", client.sessions().first { it.id == id }.level)
        client.setSessionLevel(id, "ask", false)
        assertEquals("ask", client.sessions().first { it.id == id }.level)
        client.organizeSession(id, SessionEdit.Title("Notes"))
        assertEquals("Notes", client.sessions().first { it.id == id }.title)
        client.setSessionOption(id, SessionOption.Awake(true))
        assertTrue(client.sessionOptions(id).awake)
        assertFalse(DemoEngineClient(content, this).sessionOptions(id).awake)
    }

    @Test fun aNewBotKeepsInstructionsForThisVisit(): Unit = runBlocking {
        val content = DemoContent.read(context, "en")
        val client = DemoEngineClient(content, this)
        val bot = client.createBot("Cook", null, "Plan meals")
        assertEquals("Plan meals", client.task(bot.id))
        client.saveTask(bot.id, "Write a list")
        assertEquals("Write a list", client.task(bot.id))
        assertEquals("", DemoEngineClient(content, this).task(bot.id))
    }

    @Test fun repliesAndReactionsStayInTheirThread(): Unit = runBlocking {
        val client = DemoEngineClient(DemoContent.read(context, "en"), this, pace = 0)
        val id = client.bots().first().mainSession
        val root = client.last(id).message!!
        client.react(id, root, "0", "👍", "")
        client.send(id, "What is on my list today?", "reply", emptyList(), emptyList(), root, null)
        answered()
        val thread = client.thread(id, "reply").messages
        assertEquals(3, thread.size)
        assertEquals("👍", thread.first().reactions["0"])
        assertEquals(root, thread.last().thread)
    }

    @Test fun aCardIsAllowedOrDenied(): Unit = runBlocking {
        val client = DemoEngineClient(DemoContent.read(context, "en"), this, pace = 0)
        val bot = client.bots().first().mainSession
        for ((session, words, yes, no) in listOf(listOf(bot, "Write to the hotel and ask for a late checkout", "Sent. I will tell you when they answer.", "All right, I sent nothing."),
            listOf("demo-search", "Delete the old build folder", "The old build folder is gone. It held 240 MB.", "All right, I left the folder where it is."))) {
            for ((kind, said) in listOf(CardOption.Kind.approve to yes, CardOption.Kind.deny to no)) {
                client.send(session, words, "$words $kind", emptyList(), emptyList())
                answered()
                val card = client.cards().single()
                assertEquals(session, card.session)
                assertTrue(client.sessions().none { it.id == session && it.status == com.waifucave.moss.phone.model.SessionStatus.prompting })
                client.answer(card, card.options.first { it.kind == kind }, emptyList())
                assertEquals(said, client.last(session).text)
                assertTrue(client.cards().isEmpty())
            }
        }
    }

    @Test fun anythingElseSaysWhatCanBeTriedAndAnAttachmentStaysHere(): Unit = runBlocking {
        val client = DemoEngineClient(DemoContent.read(context, "en"), this, pace = 0)
        val bot = client.bots().first().mainSession
        client.send(bot, "Tell me a joke", "a", emptyList(), emptyList()); answered()
        assertTrue("What is on my list today?" in client.last(bot).text)
        client.send(bot, "What is this?", "b", listOf(client.stageImage(bot, ByteArray(3))), emptyList()); answered()
        assertTrue("stayed on this phone" in client.last(bot).text)
    }

    @Test fun aPairingIsRefusedAndUnpairingOnlyLeaves(): Unit = runBlocking {
        var left = 0
        val client = DemoEngineClient(DemoContent.read(context, "en"), this, pace = 0) { left++ }
        assertTrue(runCatching { client.beginPairing("anything") }.exceptionOrNull() is PairingException)
        assertTrue(runCatching { client.runCommand("demo-search", "ls") }.exceptionOrNull() is NotInDemo)
        client.unpair("another")
        assertEquals("an environment that isn't the demo's", 0, left)
        client.unpair()
        client.unpair(client.pairedComputer().id)
        assertEquals(2, left)
    }

    @Test fun aKeyIsAskedForSavedByItsNameOrRefused(): Unit = runBlocking {
        for ((language, words, name, yes, no) in listOf(
            listOf("en", "Set up the weather forecast", "Weather service key", "the forecast is set up", "All right, no key."),
            listOf("ja", "天気予報を設定して", "天気サービスのキー", "天気予報を設定しました", "キーがないので"))) {
            val client = DemoEngineClient(DemoContent.read(context, language), this, pace = 0)
            val bot = client.bots().first()
            for (saves in listOf(true, false)) {
                client.send(bot.mainSession, words, "$words $saves", emptyList(), emptyList()); answered()
                val prompt = client.pendingSecrets().single()
                assertEquals(bot.id to name, prompt.bot to prompt.name)
                assertTrue(prompt.purpose, bot.name in prompt.purpose)
                assertTrue(client.cards().isEmpty())
                assertFalse("an empty one is not taken", client.submitSecret(prompt, ""))
                assertTrue(if (saves) client.submitSecret(prompt, "made-up-word") else client.refuseSecret(prompt))
                assertTrue(client.pendingSecrets().isEmpty())
                assertTrue(client.last(bot.mainSession).text, (if (saves) yes else no) in client.last(bot.mainSession).text)
            }
            val all = client.history(bot.mainSession, null, 60).messages
            assertEquals(listOf(name), all.mapNotNull { it.savedSecret })
            assertTrue("what was typed is nowhere", all.none { "made-up-word" in it.toString() })
        }
    }

    @Test fun aBotHasTwoLevelsAndFullyAutomaticAsksNobody(): Unit = runBlocking {
        val client = DemoEngineClient(DemoContent.read(context, "en"), this, pace = 0)
        val bot = client.bots().first().mainSession
        val entry = client.settingsList().single().entries.single()
        assertEquals("computer.level", entry.id)
        assertEquals(listOf("Ask if risky", "Fully automatic"), entry.choices!!.map { it.title })
        assertEquals(SettingValue.Text("ask-risky"), entry.value)
        val automatic = SettingValue.Text("automatic")
        assertTrue(runCatching { client.settingsSet("Demo computer", entry.id, automatic) }.exceptionOrNull() is SettingsRefused)
        assertTrue(runCatching { client.settingsSet("Demo computer", entry.id, SettingValue.Text("read-only"), true) }.isFailure)
        assertEquals(automatic, client.settingsSet("Demo computer", entry.id, automatic, confirmed = true).value)
        client.send(bot, "Write to the hotel and ask for a late checkout", "free", emptyList(), emptyList()); answered()
        assertTrue(client.cards().isEmpty())
        assertEquals("Sent. I will tell you when they answer.", client.last(bot).text)
        // A session has its own level.
        client.send("demo-search", "Delete the old build folder", "asked", emptyList(), emptyList()); answered()
        assertEquals("demo-search", client.cards().single().session)
    }

    @Test fun aChatIsExported(): Unit = runBlocking {
        val client = DemoEngineClient(DemoContent.read(context, "en"), this)
        val chat = client.sessions().single { it.chat }
        assertEquals("Chat", chat.place)
        val file = exportConversation(client, chat.id).decodeToString()
        assertTrue(file, "Suggest three short names" in file && "Little Gale" in file)
        assertTrue(client.sessionFiles(chat.id, "", 0).entries!!.isEmpty())
        assertFalse("a chat's folder is no place to start in", chat.root in client.recentStart().roots)
    }

    private fun first(code: Boolean, dark: Boolean = false, largest: Boolean = false, japanese: Boolean = false) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(scenario = Scenario.unpaired).still()
        val client = launch.client()
        compose.setContent {
            Themed(dark, if (largest) 2f else 1f) {
                CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true) {
                    OffersDemo(if (code) PhoneApp.code else PhoneApp.moss, dark = dark) { if (code) MossCodeApp(client, launch.launch, dark) else MossApp(client, launch.launch, dark) }
                }
            }
        }
        if (japanese) compose.runOnIdle { PhoneWords.choose("ja") }
        compose.onNodeWithTag("try-demo").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("demo-line").assertIsDisplayed()
    }
    private fun says(words: String) = compose.waitUntil(20_000) { compose.onAllNodes(hasText(words, substring = true) or hasContentDescription(words, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    private fun write(words: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("composer-input", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-input", useUnmergedTree = true).performClick().performTextInput(words)
        compose.onNodeWithContentDescription(phoneText("Send")).performClick()
        compose.waitForIdle()
    }
    private fun panel() {
        // (The bots are read first: the button comes with them.)
        compose.waitUntil(20_000) { compose.onAllNodes(hasContentDescription(phoneText("Open the side panel")) and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasContentDescription(phoneText("Open the side panel")) and hasClickAction()).performClick(); compose.waitForIdle()
    }
    private fun picture(name: String) {
        repeat(20) { Thread.sleep(50); compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }
        captureScreenRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Test fun theBotsAnswerAndACardIsAllowed() {
        val prefs = context.getSharedPreferences("moss.phone", Context.MODE_PRIVATE)
        val before = prefs.all.toMap()
        first(code = false)
        says("They fell this morning")
        picture("demo-moss-android-chat-light")
        write("What is on my list today?")
        says("Three things today")
        picture("demo-moss-android-answer-light")
        write("Write to the hotel and ask for a late checkout")
        says("Poppy wants to send an email")
        picture("demo-moss-android-card-light")
        compose.onNodeWithText("Allow once", useUnmergedTree = true).performClick()
        says("Sent. I will tell you when they answer.")
        assertEquals("nothing of it is kept", before, prefs.all.toMap())
        assertEquals("nothing runs for it once the app is away", 0, KeepCount.value)
        compose.onNodeWithTag("leave-demo").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("demo-line").assertDoesNotExist()
        compose.onNodeWithText("Get started").assertExists()
    }

    private fun input(view: android.view.View): android.widget.EditText? {
        if (view is android.widget.EditText && view.contentDescription?.toString()?.endsWith("Paste or type it here") == true) return view
        if (view is android.view.ViewGroup) for (i in 0 until view.childCount) input(view.getChildAt(i))?.let { return it }
        return null
    }
    @Test fun aBotAsksForAKey() {
        first(code = false)
        write("Set up the weather forecast")
        says("Save Weather service key?")
        picture("demo-moss-android-key-light")
        compose.onNodeWithContentDescription("Where it is kept").performClick()
        says("Nothing you type here is kept.")
        compose.onNodeWithText("Kept in your keychain, not in the chat.").assertDoesNotExist()
        compose.onNodeWithContentDescription("Where it is kept").performClick()
        compose.runOnIdle { requireNotNull(input(compose.activity.window.decorView)).setText("made-up-word") }
        compose.onNodeWithText("Save").performClick()
        says("the forecast is set up")
        compose.onNodeWithTag("private-entry-card").assertDoesNotExist()
        compose.onNodeWithTag("private-entry-saved").assertExists()
        compose.onNodeWithText("made-up-word", substring = true).assertDoesNotExist()
        picture("demo-moss-android-key-saved-light")
    }

    @Test fun theBotsLevelIsChosenInSettings() {
        first(code = false)
        panel()
        compose.onNode(hasContentDescription("Settings") and hasClickAction()).performClick()
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("settings-tab-levels").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("settings-tab-levels").performScrollTo().performClick()
        compose.onNodeWithContentDescription("Approval level: Ask if risky").performClick()
        compose.waitForIdle()
        for (choice in listOf("Ask if risky", "Fully automatic")) compose.onNode(hasText(choice) and hasAnyAncestor(isPopup())).assertIsDisplayed()
        compose.onNode(hasText("Fully automatic") and hasAnyAncestor(isPopup())).performClick()
        compose.onNodeWithText("Confirm").performClick()
        compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Approval level: Fully automatic").fetchSemanticsNodes().isNotEmpty() }
        picture("demo-moss-android-levels-light")
    }

    @Test fun aChatsExportIsInItsMenu() {
        first(code = true)
        panel()
        says("A name for the small boat")
        compose.onAllNodes(hasContentDescription("A name for the small boat", substring = true) and hasClickAction()).onLast().performClick()
        says("Little Gale")
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Export session").performScrollTo().performClick()
        compose.onNodeWithText("Prepare export").performClick()
        compose.waitUntil(20_000) { compose.onAllNodesWithText("Prepare export").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Couldn’t read the complete session.").assertDoesNotExist()
        picture("demo-code-android-export-light")
    }

    /** The one question of a pairing is the environment's: a link that arrives closes the demo and goes on by itself. */
    @Test fun aPairingLinkClosesTheDemoAndIsNotAskedAbout() {
        val launch = FakeLaunch.of(scenario = Scenario.unpaired).still()
        val client = launch.client()
        val links = PairingLinkInbox()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true) {
                OffersDemo(PhoneApp.moss, links, dark = false) { MossApp(client, launch.launch, false, links) }
            }
        }
        compose.onNodeWithTag("try-demo").performScrollTo().performClick()
        compose.onNodeWithTag("demo-line").assertIsDisplayed()
        assertEquals(0, client.pairingDials)
        compose.runOnIdle { links.offer("https://moss.waifucave.com/pair/moss#moss-pair:abc") }
        compose.waitForIdle()
        compose.onNodeWithTag("demo-line").assertDoesNotExist()
        assertNull("the link was taken", links.pending)
        assertEquals("and its environment dialled", 1, client.pairingDials)
    }

    @Test fun aSessionAnswers() {
        first(code = true)
        says("What shall we work on?")
        picture("demo-code-android-home-light")
        panel()
        says("Make the start page faster")
        picture("demo-code-android-list-light")
        compose.onAllNodes(hasContentDescription("Make the start page faster", substring = true) and hasClickAction()).onLast().performClick()
        says("It loaded every photo at once")
        picture("demo-code-android-session-light")
        write("Run the tests")
        says("The slowest is")
        picture("demo-code-android-answer-light")
        write("Delete the old build folder")
        says("The agent wants to run a command")
        picture("demo-code-android-card-light")
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
        compose.onNodeWithText("Deny", useUnmergedTree = true).performClick()
        says("All right, I left the folder where it is.")
    }

    /** Whoever tries it presses everything: each tab opens a page that says what it is, and none of them looks for an environment that isn't there. */
    private fun everyTab(code: Boolean, tabs: List<String>) {
        first(code)
        compose.waitForIdle()
        for (tab in tabs) {
            // (The bots are read first: their tabs come with them.)
            compose.waitUntil(20_000) { compose.onAllNodes(hasContentDescription(tab) and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
            compose.onAllNodes(hasContentDescription(tab) and hasClickAction()).onLast().performClick()
            picture("demo-${if (code) "code" else "moss"}-android-tab-${tab.lowercase()}-light")
            for (words in listOf("Try again", "Can’t reach", "Can't reach", "Connecting")) assertEquals("$tab: $words", 0, compose.onAllNodesWithText(words, substring = true).fetchSemanticsNodes().size)
            compose.onNodeWithTag("demo-line").assertIsDisplayed()
        }
    }
    @Test fun everyTabOfMoss() = everyTab(false, listOf("Routines", "Library", "More", "Chat"))
    @Test fun everyTabOfCode() = everyTab(true, listOf("Canvas", "Environments", "Home"))

    /** What needs a computer says so quietly, and the way out of the demo stays. */
    private fun needsAComputer(place: String) {
        first(code = false)
        // (The bots are read first: their tabs come with them.)
        compose.waitUntil(20_000) { compose.onAllNodes(hasContentDescription("More") and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodes(hasContentDescription("More") and hasClickAction()).onLast().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("place-$place", useUnmergedTree = true).performClick()
        if (place == "Plugins") says("Train fares")
        if (place == "Screen") says("With a paired environment")
        picture("demo-moss-android-place-${place.lowercase()}-light")
        compose.onNodeWithTag("demo-line").assertExists()
    }
    @Test fun itsPlugins() = needsAComputer("Plugins")
    @Test fun itsEnvironment() = needsAComputer("Computer")
    @Test fun itsAgents() = needsAComputer("Agents")
    @Test fun itsScreen() = needsAComputer("Screen")

    @Test fun makeADemoBotAndAskIt() {
        first(code = false)
        panel()
        compose.onNodeWithContentDescription("New bot").performClick()
        compose.onNodeWithTag("new-bot-name").performTextInput("Cook")
        compose.onNodeWithTag("new-bot-task").performTextInput("Plan our meals")
        compose.onNodeWithText("Create").performClick()
        says("Cook")
        write("What is on my list today?")
        says("Three things today")
        picture("demo-moss-android-new-bot-light")
    }

    @Test fun theSessionPanelsOpenOffline() {
        first(code = true)
        panel()
        says("Make the start page faster")
        compose.onAllNodes(hasContentDescription("Make the start page faster", substring = true) and hasClickAction()).onLast().performClick()
        says("It loaded every photo at once")
        for (page in listOf("Changes", "Files", "Options")) {
            compose.onNodeWithContentDescription("Session actions").performClick()
            compose.onNodeWithText(page).performClick()
            says(if (page == "Options") "Keep awake" else "gallery.ts")
            if (page == "Changes") says("1 file   +1")
            compose.onNodeWithText("Retry").assertDoesNotExist()
            picture("demo-code-android-panel-" + page.lowercase() + "-light")
            compose.onNodeWithText("Done").performClick()
            compose.waitForIdle()
        }
    }

    @Test fun theDemoExplainsTheScreenAndReturns() {
        first(code = true)
        compose.onAllNodes(hasContentDescription("Environments") and hasClickAction()).onLast().performClick()
        compose.onNodeWithTag("environment-screen").performClick()
        says("The demo has no live screen")
        picture("demo-code-android-environment-screen-light")
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithTag("environment-screen").assertExists()
    }
    @Test fun theDemoSwitchesStayTogether() {
        needsAComputer("Plugins")
        compose.onNodeWithTag("demo-fares").assertIsOn().performClick().assertIsOff()
        compose.onAllNodes(hasContentDescription("Routines") and hasClickAction()).onLast().performClick()
        compose.onNodeWithTag("demo-morning").assertIsOff().assertIsNotEnabled()
        says("Turn on Train fares")
    }

    @Test fun withTheSwitchOffThereIsNoDemo() {
        val launch = FakeLaunch.of(scenario = Scenario.unpaired).still()
        val client = launch.client()
        compose.setContent { OffersDemo(PhoneApp.moss, dark = false, offered = false) { MossApp(client, launch.launch, false) } }
        compose.onNodeWithText("Get started").assertExists()
        compose.onNodeWithTag("try-demo").assertDoesNotExist()
    }

    /** The rest of the reviewers' steps: another bot, a new session, and Settings with the way to the privacy policy. */
    @Test fun anotherBotAndSettings() {
        first(code = false)
        panel()
        says("Thistle")
        picture("demo-moss-android-panel-light")
        compose.onNode(hasTestTag("rail-demo-basil"), useUnmergedTree = true).performClick()
        says("from 18 receipts")
        panel()
        compose.onNode(hasContentDescription("Settings") and hasClickAction()).performClick()
        compose.onNodeWithContentDescription("About MOSS").performClick()
        compose.onNodeWithTag("settings-privacy-policy").assertExists()
        picture("demo-moss-android-about-light")
    }
    @Test fun aNewSession() {
        first(code = true)
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("new-prompt", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("new-prompt", useUnmergedTree = true).performClick().performTextInput("Add a dark mode")
        compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Start and send").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Start and send").performClick()
        says("There is a dark look now")
        picture("demo-code-android-new-session-light")
        compose.onNodeWithContentDescription("Stop").assertDoesNotExist()
    }

    @Test fun inTheDark() { first(code = false, dark = true); says("They fell this morning"); picture("demo-moss-android-chat-dark") }
    @Test fun inTheDarkCode() { first(code = true, dark = true); panel(); says("Make the start page faster"); picture("demo-code-android-list-dark") }
    @Test fun withTheLargestLetters() { first(code = false, largest = true); says("They fell this morning"); picture("demo-moss-android-chat-largest-light") }
    @Test fun inJapanese() { first(code = false, japanese = true); says("今朝下がりました"); picture("demo-moss-android-chat-ja-light") }
}
