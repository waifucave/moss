package com.waifucave.moss.phone

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.AlertDestination
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.ui.WhereMessagesGo
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.UUID

/** The stand-in environment; a press named in [no] is refused with the words beside it. */
private class RefusingTools(val tools: com.waifucave.moss.phone.client.FakeCodeTools, private val no: Map<String, String>) : CodeTools by tools {
    private fun ask(press: String) { no[press]?.let { throw EnvironmentRefused(it) } }
    /** A clone that is still at it until it is stopped. */
    private var stopped = false

    override suspend fun openTerminal(id: String, computer: String, cols: Int, rows: Int): String { ask("openTerminal"); return tools.openTerminal(id, computer, cols, rows) }
    override suspend fun closeTerminal(id: String, tab: String) { ask("closeTerminal"); tools.closeTerminal(id, tab) }
    override suspend fun changeFolder(id: String, folder: String) { ask("changeFolder"); tools.changeFolder(id, folder) }
    override suspend fun setStyle(id: String, style: String) { ask("setStyle"); tools.setStyle(id, style) }
    override suspend fun setCompactAt(id: String, size: Long?) { ask("setCompactAt"); tools.setCompactAt(id, size) }
    override suspend fun cloneRepo(computer: String, repo: String): String { ask("cloneRepo"); return tools.cloneRepo(computer, repo) }
    override suspend fun cloneStatus(computer: String, clone: String): CloneStatus = if (stopped) CloneStatus.Stopped else CloneStatus.Running("downloading", 45)
    override suspend fun stopClone(computer: String, clone: String) { ask("stopClone"); stopped = true }
    override suspend fun createPr(id: String, title: String?, body: String?, base: String?, draft: Boolean): PullRequest { ask("createPr"); return tools.createPr(id, title, body, base, draft) }
    override suspend fun overview(id: String): ChangeOverview = tools.overview(id).let { all -> all.copy(prs = all.prs.map { it.copy(linked = true) }) }
    override suspend fun unlinkPr(id: String, url: String) { ask("unlinkPr"); tools.unlinkPr(id, url) }
    override suspend fun goBack(id: String, point: String, now: String): Long { ask("goBack"); return tools.goBack(id, point, now) }
    override suspend fun markSeen(id: String, path: String, mark: String, seen: Boolean) { ask("markSeen"); tools.markSeen(id, path, mark, seen) }
    override suspend fun closePrivate(id: String) { ask("closePrivate"); tools.closePrivate(id) }
    override suspend fun pinPlugin(id: String, pinned: Boolean): PluginResult { ask("pinPlugin"); return tools.pinPlugin(id, pinned) }
    override suspend fun connectorSignIn(id: String, plugin: String) { ask("connectorSignIn"); tools.connectorSignIn(id, plugin) }
}

private class Refusing(val engine: FakeEngineClient) : EngineClient by engine {
    val no = mutableMapOf<String, String>()
    private val tools = RefusingTools(engine.code, no)
    override val code: CodeTools get() = tools
    private fun ask(press: String) { no[press]?.let { throw EnvironmentRefused(it) } }
    override suspend fun stop(session: String) { ask("stop"); engine.stop(session) }
    override suspend fun stopTask(id: String, task: String?): Int { ask("stopTask"); return engine.stopTask(id, task) }
    override suspend fun pin(id: String, seq: Long, on: Boolean) { ask("pin"); engine.pin(id, seq, on) }
    override suspend fun <T> host(request: HostRequest<T>): T { no[request.method]?.let { throw SettingsRefused(it) }; return engine.host(request) }
    override suspend fun selectHost(id: String): PairedComputer { ask("selectHost"); return engine.selectHost(id) }
    override suspend fun pendingSecrets(): List<SecretPrompt> {
        check(engine.connectionState() == ConnectionState.Connected)
        return engine.pendingSecrets()
    }
    /** One connector of every session waits for its sign-in. */
    override suspend fun sessionOptions(id: String): SessionOptions = engine.sessionOptions(id).let { all -> all.copy(connectors = all.connectors.map { it.copy(signIn = it.id == "issues") }) }
}

/**
 * What is pressed in a conversation of either app: each once where the environment says no, and its words stand there with everything as it was, then
 * where it works, and the change stands.
 */
// A sheet's rounded outline needs native hit testing. Touch mode leaves its handle's tooltip closed.
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class PressesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun touchMode() {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        AlertDestination.route = null; AlertDestination.note = null
    }
    @After fun leave() {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        AlertDestination.route = null; AlertDestination.note = null
    }

    private fun show(code: Boolean, client: EngineClient, launch: AppLaunch) {
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true) {
                if (code) MossCodeApp(client, launch, false) else MossApp(client, launch, false)
            }
        }
        compose.waitForIdle()
    }
    private fun session(id: String, prepare: (FakeEngineClient) -> Unit = {}): Refusing {
        val l = FakeLaunch.of(Screen.session, Scenario.work, openID = id).still()
        val client = Refusing(l.client().also(prepare))
        show(true, client, l.launch)
        return client
    }
    private fun there(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntil("${matcher.description} is there", 20_000) { compose.waitForIdle(); there(matcher) }
    private fun tap(node: SemanticsNodeInteraction) { node.performClick(); compose.waitForIdle() }
    private fun tap(tag: String) { waitFor(hasTestTag(tag)); tap(compose.onAllNodesWithTag(tag).onFirst()) }
    private fun words(text: String) = compose.onNodeWithText(text)
    private fun says(text: String) { waitFor(hasText(text, substring = true)); compose.onNodeWithText(text, substring = true).assertIsDisplayed() }
    /** One of the session's own menu. */
    private fun menu(entry: String) {
        waitFor(hasContentDescription("Session actions"))
        tap(compose.onNodeWithContentDescription("Session actions"))
        tap(compose.onNodeWithText(entry).performScrollTo())
    }
    private fun tool(page: String) { menu("Session tools"); tap(compose.onNodeWithTag("tool-$page").performScrollTo()) }

    @Test fun aTerminalOpensAndCloses() {
        val client = session("c3")
        client.no += mapOf("openTerminal" to "This session may not open a terminal.", "closeTerminal" to "A program there is still writing.")
        menu("Terminal")
        tap(words("New terminal on Studio"))
        says("This session may not open a terminal.")
        client.no -= "openTerminal"
        tap(words("New terminal on Studio"))
        says("Close terminal")
        tap(words("Close terminal").performScrollTo())
        says("A program there is still writing.")
        words("Close terminal").assertExists()
        assertEquals(1, client.engine.code.terminalText.value.size)
        client.no.clear()
        tap(words("Close terminal").performScrollTo())
        words("Close terminal").assertDoesNotExist()
        words("New terminal on Studio").assertExists()
        assertEquals(0, client.engine.code.terminalText.value.size)
    }

    @Test fun aBackgroundTaskIsStopped() {
        val client = session("c3")
        client.no["stopTask"] = "It is saving its work."
        menu("Background tasks")
        tap("task-review")
        tap(words("Stop"))
        says("It is saving its work.")
        tap(words("OK"))
        words("Stop").assertExists()
        client.no.clear()
        tap(words("Stop"))
        words("It is saving its work.").assertDoesNotExist()
        words("Stop").assertDoesNotExist()
        assertEquals(1, runBlocking { client.engine.work("c3") }.running)
    }

    @Test fun anAnswerIsPinned() {
        val client = session("c3")
        client.no["pin"] = "Twenty answers are pinned already."
        waitFor(hasContentDescription("Pin answer"))
        val before = runBlocking { client.engine.pins("c3") }.size
        tap(compose.onAllNodesWithContentDescription("Pin answer").onLast())
        says("Twenty answers are pinned already.")
        tap(words("OK"))
        assertEquals(before, runBlocking { client.engine.pins("c3") }.size)
        client.no.clear()
        tap(compose.onAllNodesWithContentDescription("Pin answer").onLast())
        waitFor(hasContentDescription("Unpin answer"))
        assertEquals(before + 1, runBlocking { client.engine.pins("c3") }.size)
    }

    @Test fun aSessionsStyleAndItsSummaryAreChosen() {
        val client = session("c2")
        client.no += mapOf("setStyle" to "That style is gone.", "setCompactAt" to "The model has less room than that.")
        tool("Style")
        val brief = hasTestTag("set-style") and hasText("Brief")
        tap(compose.onNode(brief))
        says("That style is gone.")
        compose.onNode(brief).assertIsNotSelected()
        client.no -= "setStyle"
        tap(compose.onNode(brief))
        words("That style is gone.").assertDoesNotExist()
        compose.onNode(brief).assertIsSelected()
        tap(words("Done"))
        tool("Context")
        val size = hasTestTag("compact-size") and hasText("32,000 tokens")
        waitFor(size)
        tap(compose.onNode(size).performScrollTo())
        says("The model has less room than that.")
        compose.onNode(size).assertIsNotSelected()
        client.no.clear()
        tap(compose.onNode(size).performScrollTo())
        waitFor(size and isSelected())
        words("The model has less room than that.").assertDoesNotExist()
        assertEquals(32_000L, client.engine.code.thresholds["c2"])
    }

    @Test fun aSessionsFolderIsChanged() {
        val client = session("c2")
        client.no["changeFolder"] = "That folder belongs to another session."
        fun choose() {
            tap(compose.onNodeWithTag("change-folder").performScrollTo())
            waitFor(hasText("Garden"))
            tap(compose.onNode(hasTestTag("browse-child") and hasText("Garden")).performScrollTo())
            tap("folder-use")
        }
        tool("Branch")
        choose()
        says("That folder belongs to another session.")
        assertNull(client.engine.code.roots["c2"])
        client.no.clear()
        choose()
        compose.onNodeWithTag("change-folder").assertDoesNotExist()
        assertEquals("home/Studio/Garden", client.engine.code.roots["c2"])
    }

    @Test fun aRepositoryIsClonedAndTheCloneStopped() {
        val client = session("c2")
        client.no += mapOf("cloneRepo" to "GitHub knows no such repository.", "stopClone" to "It is writing its last files.")
        tool("Branch")
        tap(compose.onNodeWithTag("change-folder").performScrollTo())
        tap(words("GitHub"))
        compose.onNodeWithTag("repo-name").performTextInput("sample/orchard")
        tap("repo-clone")
        says("GitHub knows no such repository.")
        compose.onNodeWithTag("repo-name").assertTextContains("sample/orchard")
        client.no -= "cloneRepo"
        tap("repo-clone")
        says("Downloading 45%")
        tap("clone-stop")
        says("It is writing its last files.")
        compose.onNodeWithTag("clone-stop").assertExists()
        client.no.clear()
        tap("clone-stop")
        says("Clone stopped.")
        compose.onNodeWithTag("clone-stop").assertDoesNotExist()
        compose.onNodeWithTag("repo-name").assertTextContains("sample/orchard")
    }

    @Test fun aPullRequestIsMadeAndUnlinked() {
        val client = session("c2")
        client.no += mapOf("createPr" to "The branch has nothing new.", "unlinkPr" to "It was linked by its author.")
        menu("Changes")
        waitFor(hasText("Create pull request"))
        tap(words("Create pull request"))
        compose.onNodeWithTag("pr-title").performScrollTo().performTextInput("Garden plan")
        tap(words("Push and create pull request").performScrollTo())
        says("The branch has nothing new.")
        compose.onNodeWithTag("pr-title").assertTextContains("Garden plan")
        client.no -= "createPr"
        tap(words("Push and create pull request").performScrollTo())
        waitFor(hasText("#42  Garden plan"))
        compose.onNodeWithTag("pr-title").assertDoesNotExist()
        tap(words("Unlink #42").performScrollTo())
        says("It was linked by its author.")
        words("Unlink #42").assertExists()
        client.no.clear()
        tap(words("Unlink #42").performScrollTo())
        waitFor(hasText("Create pull request"))
        words("Unlink #42").assertDoesNotExist()
        words("It was linked by its author.").assertDoesNotExist()
    }

    @Test fun aChangeIsMarkedSeen() {
        val client = session("c2")
        client.no["markSeen"] = "The file changed meanwhile."
        menu("Changes")
        waitFor(hasTestTag("changed-file"))
        tap(compose.onAllNodesWithTag("changed-file").onFirst().performScrollTo())
        tap(words("Mark seen"))
        says("The file changed meanwhile.")
        words("Mark seen").assertExists()
        client.no.clear()
        tap(words("Mark seen"))
        says("Mark unseen")
        words("The file changed meanwhile.").assertDoesNotExist()
        assertEquals(setOf("c2" to "notes"), client.engine.code.seen)
    }

    @Test fun filesAreRestored() {
        val client = session("c2")
        client.no["goBack"] = "The files changed since you looked."
        tool("Rewind")
        tap("choose-point")
        // (Its page is called so too.)
        val restore = hasText("Restore files") and hasClickAction()
        waitFor(restore)
        tap(compose.onNode(restore).performScrollTo())
        says("The files changed since you looked.")
        words("Change · Toolbar.kt").assertExists()
        client.no.clear()
        tap(compose.onNode(restore).performScrollTo())
        says("Restored 1 files.")
        compose.onNodeWithTag("choose-point").assertExists()
    }

    @Test fun aConnectorsSignInIsBegunOnTheEnvironment() {
        val client = session("c2")
        client.no["connectorSignIn"] = "No browser opens on Studio."
        tool("Connectors")
        waitFor(hasText("Sign in to Issues"))
        tap(words("Sign in to Issues").performScrollTo())
        says("No browser opens on Studio.")
        words("Finish sign-in on Studio.").assertDoesNotExist()
        client.no.clear()
        tap(words("Sign in to Issues").performScrollTo())
        says("Finish sign-in on Studio.")
        words("No browser opens on Studio.").assertDoesNotExist()
    }

    @Test fun aPluginsVersionIsKept() {
        val client = Refusing(FakeEngineClient(Scenario.work))
        client.no["pinPlugin"] = "An update of it is running."
        compose.setContent { MossTheme { SettingsScreen(SettingsModel(client, "1", PhoneApp.code), "MOSS Code", {}, {}, plugin = "weather") } }
        waitFor(hasTestTag("settings-plugin-access"))
        tap(compose.onNodeWithTag("settings-plugin-access").performScrollTo())
        tap("pin-version")
        says("An update of it is running.")
        compose.onNodeWithTag("pin-version").assertIsNotSelected()
        client.no.clear()
        tap("pin-version")
        waitFor(hasTestTag("pin-version") and isSelected())
        // (And let go again by the same press.)
        tap("pin-version")
        waitFor(hasTestTag("pin-version") and isNotSelected())
        assertTrue(client.engine.code.held.isEmpty())
    }

    /** The files a plugin may open: what stands there isn't all while they weren't read. */
    @Test fun aPluginsFilesAreReadAgain() {
        val client = Refusing(FakeEngineClient(Scenario.work))
        client.no["plugin.grant.list"] = "The files are busy."
        compose.setContent { MossTheme { SettingsScreen(SettingsModel(client, "1", PhoneApp.code), "MOSS Code", {}, {}, plugin = "weather") } }
        waitFor(hasTestTag("settings-plugin-access"))
        tap(compose.onNodeWithTag("settings-plugin-access").performScrollTo())
        waitFor(hasTestTag("plugin-read-again"))
        compose.onNodeWithTag("picked-back").assertDoesNotExist()
        client.no.clear()
        tap(compose.onNodeWithTag("plugin-read-again").performScrollTo())
        waitFor(hasTestTag("picked-back"))
        compose.onNodeWithTag("plugin-read-again").assertDoesNotExist()
    }

    @Test fun aPrivateChatIsClosed() {
        val l = FakeLaunch.of(Screen.home, Scenario.quiet).still()
        val client = Refusing(l.client())
        val id = runBlocking { client.engine.code.startPrivate(SampleData.computerName, null, null) }
        client.no["closePrivate"] = "Its last answer is still being written."
        show(true, client, l.launch)
        tap("resume-private")
        menu("Close private chat")
        tap(words("Close and delete"))
        says("Its last answer is still being written.")
        words("Close and delete").assertExists()
        assertTrue(id in client.engine.code.controls.value.privateChats)
        client.no.clear()
        tap(words("Close and delete"))
        words("Close and delete").assertDoesNotExist()
        compose.onNodeWithTag("resume-private").assertDoesNotExist()
        assertTrue(client.engine.code.controls.value.privateChats.isEmpty())
    }

    @Test fun aTurnIsStopped() {
        val l = FakeLaunch.of(Screen.conversation, Scenario.midTurn, openID = "alpha").still()
        val client = Refusing(l.client())
        client.no["stop"] = "Alpha is handing over to another environment."
        show(false, client, l.launch)
        waitFor(hasContentDescription("Stop"))
        tap(compose.onNodeWithContentDescription("Stop"))
        says("Alpha is handing over to another environment.")
        compose.onNodeWithContentDescription("Stop").assertExists()
        client.no.clear()
        tap(compose.onNodeWithContentDescription("Stop"))
        compose.waitUntil(20_000) { compose.waitForIdle(); !there(hasContentDescription("Stop")) }
        assertEquals(1, client.engine.stopped.size)
    }

    // A notification's own press starts `OpenAlert`, which opens what was sent and names where it leads (`AlertDestination.route`): these begin there.

    private fun paired(code: Boolean): Refusing {
        WhereMessagesGo.agree(compose.activity)
        return Refusing(FakeEngineClient(Scenario.multiHost)).also { show(code, it, AppLaunch(still = true)) }
    }
    private fun pressed(host: String, bot: String? = null, session: String? = null, card: String? = null) {
        compose.runOnIdle { AlertDestination.route = AlertDestination.Route(host, bot, session, card) }
        compose.waitForIdle()
    }

    @Test fun aNotificationOfABotOpensItOnItsEnvironment() {
        val client = paired(code = false)
        client.no["selectHost"] = "Workstation is being updated."
        pressed(SampleData.secondHostId, bot = "cedar")
        says("Workstation is being updated.")
        tap(words("OK"))
        assertEquals("default", runBlocking { client.engine.hosts().single { it.isActive }.id })
        client.no.clear()
        pressed(SampleData.secondHostId, bot = "cedar")
        waitFor(hasText("Hello from Cedar on Workstation.", substring = true))
        assertNull(AlertDestination.route); assertNull(AlertDestination.note)
        pressed(SampleData.secondHostId, bot = "nobody")
        says("That bot isn't there any more.")
    }

    @Test fun aNotificationOfASessionOpensIt() {
        paired(code = true)
        pressed("default", session = "nothing")
        says("That session isn't there any more.")
        tap(words("OK"))
        pressed("default", session = "c2")
        waitFor(hasTestTag("session-top") and hasAnyDescendant(hasText("Move the settings page to the new form", substring = true)))
        assertNull(AlertDestination.route)
    }

    /** The link goes while the person types a secret: its card stays and says so, sends nothing, and takes what stands in its field once the link is back. */
    @Test fun aSecretsCardOutlivesTheLink() {
        val l = FakeLaunch.of(Screen.conversation, Scenario.quiet, openID = "alpha").still()
        val client = Refusing(l.client())
        val asked = SecretPrompt("sample", "alpha", "Calendar access", "Read the schedule", false)
        client.engine.showPrompts(listOf(asked))
        show(false, client, l.launch)
        waitFor(hasTestTag("private-entry-card"))
        fun field(view: View): EditText? = when (view) {
            is EditText -> view.takeIf { it.contentDescription?.toString()?.endsWith("Paste or type it here") == true }
            is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { field(view.getChildAt(it)) }
            else -> null
        }
        fun typed() = compose.runOnIdle { requireNotNull(field(compose.activity.window.decorView)) }
        val value = "made-up-" + UUID.randomUUID()
        compose.runOnIdle { client.engine.setConnection(ConnectionState.Unreachable(null)) }
        waitFor(hasTestTag("private-entry-away"))
        compose.onNodeWithTag("private-entry-card").assertIsDisplayed()
        words("Your environment can’t be reached right now.").assertExists()
        val first = typed()
        compose.runOnIdle { first.setText(value) }
        words("Save").assertIsNotEnabled(); words("Not now").assertIsNotEnabled()
        // (The link of before is over: the same request comes again with the new one.)
        client.engine.showPrompts(listOf(asked.copy(generation = 1)))
        compose.waitForIdle()
        compose.onNodeWithTag("private-entry-card").assertIsDisplayed()
        compose.runOnIdle { client.engine.setConnection(ConnectionState.Connected) }
        compose.waitUntil(20_000) { compose.waitForIdle(); !there(hasTestTag("private-entry-away")) }
        assertSame(first, typed())
        assertTrue("what was typed stands in its field", compose.runOnIdle { first.text.toString() == value })
        tap(words("Save"))
        waitFor(hasTestTag("private-entry-saved"))
        compose.onNodeWithTag("private-entry-card").assertDoesNotExist()
        assertTrue("and nowhere else", compose.runOnIdle { first.text.isEmpty() })
        compose.onAllNodesWithText(value, substring = true).assertCountEquals(0)
        val kept = compose.activity.getSharedPreferences("moss.phone", Context.MODE_PRIVATE).all.values
        assertTrue(kept.none { value in it.toString() })
    }

    /** A request that is over by the time the link is back takes its card with it. */
    @Test fun aSecretNobodyWaitsForAnyMoreGoesWithTheNextAnswer() {
        val l = FakeLaunch.of(Screen.conversation, Scenario.quiet, openID = "alpha").still()
        val client = Refusing(l.client())
        client.engine.showPrompts(listOf(SecretPrompt("sample", "alpha", "Calendar access", "Read the schedule", false)))
        show(false, client, l.launch)
        waitFor(hasTestTag("private-entry-card"))
        compose.runOnIdle { client.engine.setConnection(ConnectionState.Unreachable(null)) }
        waitFor(hasTestTag("private-entry-away"))
        client.engine.showPrompts(emptyList())
        compose.waitForIdle()
        compose.onNodeWithTag("private-entry-card").assertExists()
        compose.runOnIdle { client.engine.setConnection(ConnectionState.Connected) }
        compose.waitUntil(20_000) { compose.waitForIdle(); !there(hasTestTag("private-entry-card")) }
    }
}
