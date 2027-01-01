package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A coding session's message box: the commands of a typed `/`, the messages that wait, the side chat, and the hints. The iPhone's `MessageBoxTests`, case for case. */
class MessageBoxTest {
    @Test fun onlyTheLastFailureStandsInABotChatUntilANewMessage() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val first = ChatMessage("f", MessageRole.note, "First", 1, turnError = true)
        val next = ChatMessage("n", MessageRole.note, "Second", 2, turnError = true, failureDetails = "Network")
        client.setConversation("s_alpha", listOf(first, next))
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        m.load()
        assertEquals(listOf("Second"), m.messages.map { it.text })
        assertEquals("Network", m.messages.single().failureDetails)
        assertFalse(m.canRetryTurn)
        m.draft = "Hi"
        assertTrue(m.send())
        assertEquals(listOf("Hi"), client.sent.map { it.second })
        assertTrue(client.acts.isEmpty())
        assertTrue(client.code.resent.isEmpty())
        client.setConversation("s_alpha", listOf(first, next, ChatMessage("u", MessageRole.user, "Hi", 3)))
        m.load()
        assertEquals(listOf("Hi"), m.messages.map { it.text })
    }

    @Test fun warningsStandUntilTheNextMessage() = runTest {
        val client = FakeEngineClient(Scenario.warnings)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        val all = client.conversation("alpha", null, 50).messages
        suspend fun shown(vararg more: ChatMessage): List<ChatMessage> { client.setConversation("s_alpha", all + more); m.load(); return m.messages }
        assertEquals(listOf(Warning.modelEnded, Warning.localModel, Warning.plan, Warning.allowance, Warning.internet), shown().mapNotNull { it.warning })
        // Of each kind only the newest.
        val again = ChatMessage("again", MessageRole.note, "Again.", 5, warning = Warning.internet)
        assertEquals(listOf("Again."), shown(again).filter { it.warning == Warning.internet }.map { it.text })
        // Any message takes them away, the person's or the bot's; one said since stands.
        for (role in listOf(MessageRole.user, MessageRole.bot)) {
            val said = ChatMessage("said", role, "Hi", 6)
            assertEquals(emptyList<Warning>(), shown(again, said).mapNotNull { it.warning })
            assertEquals(listOf(Warning.internet), shown(said, again).mapNotNull { it.warning })
        }
    }

    @Test fun shortenDoesNotResendOrReplaceTheDraft() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val note = ChatMessage("c3#1", MessageRole.note, "Chat", 1, shortenChat = true)
        client.setConversation("c3", listOf(note))
        val m = model("c3", client)
        m.draft = "keep this"
        for (id in listOf("old", note.id, note.id)) m.shortenChat(id)
        assertEquals(listOf<BoxAct>(BoxAct.Compact), client.acts.toList())
        assertTrue(client.sent.isEmpty())
        assertEquals("keep this", m.draft)
        assertEquals(note.id, m.shortenedAfter)
    }
    private suspend fun model(id: String, client: FakeEngineClient) =
        ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == id }), client).also { it.load(); it.loadComposer() }

    @Test fun aSlashListsWhatTheEnvironmentOffersAndNarrowsWhileTyping() = runTest {
        val m = model("c3", FakeEngineClient(Scenario.quiet))
        assertTrue(m.commandRows.isEmpty())
        m.draft = "/"
        assertEquals(listOf("model", "permissions", "compact", "diff", "btw", "rename", "release-notes", "tidy-tests", "init", "review", "tests.run", "review.diff"), m.commandRows.map { it.name })
        m.draft = "/re"
        assertEquals(listOf("rename", "release-notes", "review", "review.diff"), m.commandRows.map { it.name })
        m.draft = "/review"
        assertEquals(listOf("review", "review.diff"), m.commandRows.map { it.name })
        // Its name is written: what follows is its words.
        m.draft = "/review "
        assertTrue(m.commandRows.isEmpty())
        for (plain in listOf("/usr/bin is missing", " /", "a /re", "/re\nmore", "/ x")) { m.draft = plain; assertTrue(plain, m.commandRows.isEmpty()) }
    }

    @Test fun theSessionLauncherOpensTheSamePanelsWithoutSending() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val model = model("c3", client)
        model.opensSessions = true
        for ((word, page) in listOf("context" to CodePage.Context, "tasks" to CodePage.Tasks, "output-style" to CodePage.Style,
            "rewind" to CodePage.Rewind, "help" to CodePage.Help, "agents" to CodePage.Overview)) {
            model.draft = "/$word"
            assertTrue(model.send())
            assertEquals(page, model.page)
            assertEquals("", model.draft)
        }
        assertTrue(client.sent.isEmpty())
    }

    @Test fun aCodingFailureUsesOnlyTheCompletedTurnRetry() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val row = SampleData.sessions.first { it.id == "c3" }.copy(status = SessionStatus.idle)
        val error = ChatMessage("c3#89", MessageRole.note, "Offline", 1, turnError = true, failureDetails = "Network")
        client.setConversation(row.id, listOf(error))
        client.failures[row.id] = 90L
        val model = ConversationModel(ConversationModel.Source.OfSession(row), client)
        model.load()
        assertEquals("Network", model.messages.single().failureDetails)
        assertTrue(client.code.resent.isEmpty())
        assertTrue(client.acts.isEmpty())
        assertTrue(model.canRetryTurn)
        model.retryTurn()
        model.retryTurn()
        assertEquals(listOf(row.id), client.code.resent)
    }

    @Test fun aTurnStartedOnThisPhoneCanStillBeRetriedAfterItFails() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val row = SampleData.sessions.first { it.id == "c3" }.copy(status = SessionStatus.idle)
        val m = ConversationModel(ConversationModel.Source.OfSession(row), client)
        m.draft = "Check it"
        assertTrue(m.send())
        m.apply(EngineEvent.Message(row.id, ChatMessage("c3#99", MessageRole.user, "Check it", 1)))
        m.apply(EngineEvent.StatusLine(row.id, "Working"))
        m.apply(EngineEvent.StatusLine(row.id, null, 102, true))
        assertTrue(m.canRetryTurn)
        m.retryTurn()
        assertEquals(listOf(row.id), client.code.resent)
        assertEquals(1, client.sent.size)
    }

    @Test fun retryingAFailedTurnKeepsTheDraftAndDoesNotReplayIt() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val row = SampleData.sessions.first { it.id == "c3" }.copy(status = SessionStatus.idle)
        client.failures[row.id] = 90L
        val m = ConversationModel(ConversationModel.Source.OfSession(row), client)
        m.load()
        m.draft = "A later thought"
        assertTrue(m.canRetryTurn)
        m.retryTurn()
        assertFalse(m.canRetryTurn)
        m.retryTurn()
        assertEquals(listOf(row.id), client.code.resent)
        assertTrue(client.sent.isEmpty())
        assertEquals("A later thought", m.draft)
        m.apply(EngineEvent.StatusLine(row.id, null, 102, true))
        assertTrue(m.canRetryTurn)
        m.apply(EngineEvent.StatusLine(row.id, "Working"))
        assertFalse(m.canRetryTurn)
        m.apply(EngineEvent.StatusLine(row.id, null, 103, false))
        assertFalse(m.canRetryTurn)
        m.apply(EngineEvent.StatusLine(row.id, null, 104, true))
        m.apply(EngineEvent.Message(row.id, ChatMessage("c3#105", MessageRole.user, "New message", 20)))
        assertFalse(m.canRetryTurn)
    }

    @Test fun anOlderEnvironmentShowsNoListAndNoHint() = runTest {
        val client = FakeEngineClient(Scenario.midTurn).also { it.boxSays = null }
        val m = model("c1", client)
        m.draft = "/"
        assertNull(m.box); assertNull(m.hint); assertTrue(m.commandRows.isEmpty())
        // And what is typed is a message like any other.
        m.draft = "/compact"
        m.send()
        assertEquals(listOf("/compact"), client.sent.map { it.second }); assertTrue(client.acts.isEmpty())
    }

    @Test fun btwBeginsASideChatWithItsWordsAndOpensIt() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val m = model("c3", client)
        m.draft = "/btw how long does it take?"
        assertTrue(m.send())
        val opened = m.opens as BoxPanel.SideChat
        assertNull(opened.unsent)
        assertEquals(listOf(opened.id to "how long does it take?"), client.sent.map { it.first to it.second })
        assertEquals("", m.draft)
        val side = client.sessions().first { it.id == opened.id }
        assertEquals("c3", side.sideOf)
        // A side chat has none of its own.
        val inside = ConversationModel(ConversationModel.Source.OfSession(side), client).also { it.loadComposer() }
        assertTrue(inside.commands.none { it.name in setOf("btw", "diff", "rename", "permissions") })
        assertTrue(inside.commands.isNotEmpty())
    }

    @Test fun mossesOwnCommandsAreNoMessagesAndTheAgentsAre() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val m = model("c3", client)
        for ((typed, opens) in listOf("/model" to BoxPanel.Model, "/permissions" to BoxPanel.Permissions, "/DIFF" to BoxPanel.Changes)) {
            m.opens = null; m.draft = typed
            m.send()
            assertEquals(opens, m.opens); assertEquals("", m.draft)
        }
        m.draft = "/compact"; m.send()
        m.draft = "/tests.run"; m.send()
        m.draft = "/rename"; m.send()
        assertEquals("with no name it stays, and says what is missing", "/rename", m.draft); assertNotNull(m.errorText)
        m.draft = "/rename Pairing, once more"; m.send()
        assertEquals(listOf<BoxAct>(BoxAct.Compact), client.acts.toList()); assertEquals(listOf("tests.run"), client.commandsRun.toList())
        assertTrue(client.sent.isEmpty())
        assertEquals("Pairing, once more", client.sessions().first { it.id == "c3" }.title)
        m.draft = "/review the last two"; m.send()
        m.draft = "/unknown thing"; m.send()
        assertEquals(listOf("/review the last two", "/unknown thing"), client.sent.map { it.second })
    }

    @Test fun aMessageGoesInAtOnceOrWaitsItsTurn() = runTest {
        val client = FakeEngineClient(Scenario.midTurn)
        val events = Channel<EngineEvent>(Channel.UNLIMITED)
        backgroundScope.launch { client.events().collect { events.send(it) } }
        runCurrent()
        val m = model("c1", client)
        suspend fun TestScope.heard() { runCurrent(); while (true) m.apply(events.tryReceive().getOrNull() ?: break); runCurrent() }
        heard()
        assertTrue(m.isRunning)
        m.draft = "Use the short name"; m.send()
        m.draft = "And then the notes"; m.send(queue = true)
        // The agent's own command is only ever a message of its own.
        m.draft = "/init"; m.send()
        heard()
        assertEquals(listOf("And then the notes", "/init"), m.box!!.waiting.map { it.text })
        assertTrue(m.messages.any { it.text == "Use the short name" })
        assertFalse("it stands over the box, not in the conversation", m.messages.any { it.text == "And then the notes" })
        val (first, second) = m.box!!.waiting
        m.draft = "typed since"
        m.takeBack(first); heard()
        assertEquals("And then the notes\ntyped since", m.draft)
        assertFalse(m.messages.any { it.text == "And then the notes" })
        m.sendNow(second); heard()
        assertTrue(m.box!!.waiting.isEmpty())
        assertTrue(m.messages.any { it.text == "/init" })
        // Gone meanwhile: it is said, and nothing is typed.
        m.draft = ""
        m.takeBack(first)
        assertEquals("", m.draft); assertEquals("That message isn't waiting any more.", m.errorText)
        // Without the link nobody knows whether it still waits.
        m.draft = "One more"; m.send(queue = true); heard()
        val third = m.box!!.waiting.single()
        client.dropLink()
        m.takeBack(third)
        assertEquals("That didn't work.", m.errorText)
        m.sendNow(third)
        assertEquals("That didn't work.", m.errorText)
    }

    @Test fun theHintsAreOnlyWhatIsTrueNow() = runTest {
        val all = SlashCommands.all(MessageBox(joins = true, compacts = true, sideChats = true), ComposerOffers(), sideChat = false)
        fun can(box: MessageBox?, running: Boolean, commands: List<SlashCommand> = all) = BoxHint.can(box, commands, running)
        assertTrue(can(null, false).isEmpty()); assertTrue(can(null, true).isEmpty())
        assertEquals(listOf(BoxHint.Commands, BoxHint.Diff), can(MessageBox(joins = true), false))
        assertEquals(listOf(BoxHint.Compact, BoxHint.Commands, BoxHint.Diff), can(MessageBox(joins = true, used = 0.95), false))
        assertEquals(listOf(BoxHint.Queue, BoxHint.Btw), can(MessageBox(joins = true), true))
        assertEquals(listOf(BoxHint.QueueOnly, BoxHint.Btw), can(MessageBox(joins = false), true))
        val side = SlashCommands.all(MessageBox(joins = true, sideChats = true), ComposerOffers(), sideChat = true)
        assertEquals(listOf(BoxHint.Commands), can(MessageBox(joins = true), false, side)); assertEquals(listOf(BoxHint.Queue), can(MessageBox(joins = true), true, side))
        // One after the other; a full context before all; never the last again while there is another.
        assertEquals(BoxHint.Commands, BoxHint.next(listOf(BoxHint.Commands, BoxHint.Diff), emptyList()))
        assertEquals(BoxHint.Diff, BoxHint.next(listOf(BoxHint.Commands, BoxHint.Diff), listOf(BoxHint.Commands)))
        assertEquals(BoxHint.Commands, BoxHint.next(listOf(BoxHint.Commands, BoxHint.Diff), listOf(BoxHint.Queue, BoxHint.Commands, BoxHint.Diff)))
        assertEquals(BoxHint.Compact, BoxHint.next(listOf(BoxHint.Compact, BoxHint.Commands, BoxHint.Diff), listOf(BoxHint.Commands)))
        assertEquals(BoxHint.Commands, BoxHint.next(listOf(BoxHint.Commands), listOf(BoxHint.Commands)))
        assertNull(BoxHint.next(emptyList(), listOf(BoxHint.Commands)))
        val m = model("c1", FakeEngineClient(Scenario.quiet))
        assertEquals(BoxHint.Commands, m.hint)
        m.apply(EngineEvent.StatusLine("c1", "Working"))
        assertEquals(BoxHint.Queue, m.hint)
        m.apply(EngineEvent.StatusLine("c1", null))
        assertEquals(BoxHint.Diff, m.hint)
    }

    @Test fun aBotsConversationHasNone() = runTest {
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), FakeEngineClient(Scenario.midTurn)).also { it.load(); it.loadComposer() }
        m.draft = "/"
        assertNull(m.box); assertTrue(m.commandRows.isEmpty()); assertNull(m.hint)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MessageBoxScreensTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @Before fun touched() = InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
    @After fun untouched() = InstrumentationRegistry.getInstrumentation().setInTouchMode(false)

    private fun show(scenario: Scenario, id: String, composer: FakeComposer): FakeEngineClient {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, scenario, openID = id, composer = composer).still()
        val client = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) }
        }
        compose.waitForIdle()
        return client
    }
    private fun shows(what: SemanticsMatcher) = compose.waitUntil(10_000) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() }

    @Test fun aPressOnACommandFillsItInAndTheListGoes() {
        show(Scenario.quiet, "c3", FakeComposer("/rel", focus = true))
        shows(hasTestTag("command-release-notes"))
        compose.onNodeWithTag("command-release-notes").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("commands").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("composer-input").assertTextEquals("/release-notes ")
    }

    @Test fun holdingSendQueuesAndAWaitingMessageIsTakenBack() {
        val client = show(Scenario.messageBox, "c1", FakeComposer("Use the short name", focus = true))
        shows(hasTestTag("waiting-901"))
        compose.onNodeWithTag("send-while-working").performTouchInput { longClick() }
        shows(hasText("Queue"))
        compose.onNodeWithText("Queue").performClick()
        shows(hasTestTag("waiting-1001"))
        compose.onNodeWithTag("composer-input").assertTextEquals("")
        assertEquals("Use the short name", client.sent.single().second)
        compose.onAllNodesWithContentDescription("Take back")[0].performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("waiting-901").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("composer-input").assertTextEquals("Then run the whole file once more")
    }
}
