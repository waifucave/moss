package com.waifucave.moss.code.android

import android.util.Log
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import com.waifucave.moss.phone.screen.goesOnWhile
import com.waifucave.moss.phonecore.RelayChoice
import java.net.Socket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith


/**
 * The runner's engine, reached from the emulator at 10.0.2.2 (`apps/android/engine/e2e/engine.ts`'s control port), over a
 * plain socket: the app's network rules refuse cleartext HTTP, and the control port is loopback on the runner only.
 */
object Runner {
    fun text(path: String): String = Socket("10.0.2.2", 8790).use { s ->
        s.soTimeout = 180_000
        s.getOutputStream().write("GET $path HTTP/1.1\r\nHost: 10.0.2.2\r\nConnection: close\r\n\r\n".toByteArray())
        val raw = s.getInputStream().readBytes().decodeToString()
        val status = raw.substringBefore("\r\n").split(" ").getOrNull(1)?.toIntOrNull() ?: 0
        val body = raw.substringAfter("\r\n\r\n", "")
        check(status in 200..299) { "$path answered $status: $body" }
        body
    }
    fun json(path: String): JSONObject = JSONObject(text(path))
}

/** What another app puts in the extras: never on the real build's screen. */
const val INJECTED = "INJECTED BY ANOTHER APP"

/** Polls until `cond` holds, or fails naming what it waited for. */
suspend fun eventually(what: String, ms: Long = 60_000, cond: suspend () -> Boolean) {
    val end = System.currentTimeMillis() + ms
    while (!cond()) {
        if (System.currentTimeMillis() > end) throw AssertionError("timed out: $what")
        delay(500)
    }
}

/**
 * MOSS Code on the real engine client, in an emulator, against the runner's engine: pairs, lists the sessions, opens one
 * and sends, sees the reply, answers a card the session raised, shows the session in the app's own screen, survives the
 * engine restarting, and unpairs.
 */
@RunWith(AndroidJUnit4::class)
class CodeEndToEndTest {
    // (The v2 rule: what a background task ends waits for the test's clock, which runs on the main thread. The older rule went on
    //  at once on that task's own thread, and now and then a frame was applied there: "addObserver must be called on the main thread".
    //  A new test class on an emulator takes the v2 rule too, and waits for the engine with goesOnWhile.)
    @get:Rule val compose = createEmptyComposeRule()
    private val TAG = "CodeE2E"

    /** Once on this phone the page of where messages go comes first; whichever of the rows opens the app first agrees. */
    private fun pastTheFirstPage(then: SemanticsMatcher) {
        val agree = hasTestTag("messages-go-agree")
        fun there(what: SemanticsMatcher) = compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty()
        compose.waitUntil(60_000) { there(agree) || there(then) }
        // The opening lies over it for a moment and takes what is pressed.
        if (there(agree)) { Thread.sleep(4_000); compose.onNode(agree).performClick() }
    }

    /** In the app's own screen: an answer is held and asked about in a side chat, which carries its words over the question and is answered; the
     *  session it stands beside has nothing of it. [cannot]: a session whose agent can't hold one. */
    private suspend fun asksBeside(ctx: android.content.Context, client: EngineClient, like: SessionRow, cannot: String) {
        suspend fun row(id: String) = runCatching { client.sessions().firstOrNull { it.id == id } }.getOrNull()
        suspend fun said(id: String) = runCatching { client.history(id, null, 60).messages }.getOrDefault(emptyList()).filter { it.role == MessageRole.user || it.role == MessageRole.agent }
        suspend fun answered(id: String) = said(id).any { it.role == MessageRole.agent } && row(id)?.status == SessionStatus.idle
        fun there(what: SemanticsMatcher) = compose.waitUntil(60_000) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() }

        val id = client.startSession(StartRequest("moss-code", like.computer, requireNotNull(like.root)))
        client.organizeSession(id, SessionEdit.Title("Asked beside"))
        client.send(id, "Which file first?", java.util.UUID.randomUUID().toString())
        eventually("the answer to ask about") { answered(id) && row(id)?.title == "Asked beside" }
        val before = said(id)
        val answer = before.last { it.role == MessageRole.agent }

        ActivityScenario.launch<MainActivity>(android.content.Intent(ctx, MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)).use {
            val mine = hasContentDescription("Asked beside.", substring = true)
            pastTheFirstPage(mine)
            there(mine)
            compose.onAllNodes(mine)[0].performClick()
            // What can be done beside the session is known a moment after its words are there; the marks under the answer show then.
            there(hasTestTag("branch-answer"))
            compose.onNodeWithTag("transcript-" + answer.id, useUnmergedTree = true).performTouchInput { longClick() }
            there(hasText(SideAsk.ABOUT))
            compose.onNodeWithText(SideAsk.ABOUT).performClick()
            there(hasTestTag("side-ask-about"))
            compose.onNodeWithTag("side-ask-field").performTextInput("Why that one?")
            compose.onNodeWithTag("side-ask-send").performClick()
            compose.goesOnWhile { eventually("the side chat in the list") { client.sessions().any { it.sideOf == id } } }
            // The chat takes the page's place, with the question in it.
            there(hasContentDescription("Why that one?", substring = true) and hasContentDescription(answer.text, substring = true))
        }
        val chat = client.sessions().single { it.sideOf == id }.id
        eventually("its answer") { answered(chat) }
        assertEquals(listOf("\u201c${answer.text}\u201d\n\nWhy that one?", "Coding reply"), said(chat).map { it.text })
        assertEquals("the session has nothing of it", before.map { it.id }, said(id).map { it.id })
        Log.i(TAG, "a side chat was begun about a held answer, its words quoted, and answered; the session has nothing of it")

        val name = client.backends(like.computer).first { it.id == "fake-agent" }.also { assertFalse(it.sideChats) }.name
        val other = ConversationModel(ConversationModel.Source.OfSession(row(cannot)!!), client).also { it.opensSessions = true; it.load(); it.loadComposer() }
        eventually("what the agent can do") { other.commands.any { it.name == "btw" } }
        assertFalse(other.asksBeside)
        assertEquals(SideAsk.off(name), other.commands.first { it.name == "btw" }.off)
        val refused = SideAskModel(cannot, null, client)
        refused.draft = "Why that one?"
        assertNull(refused.send())
        assertEquals("the engine's own words, and the question stays", "$name can't hold a side chat." to "Why that one?", refused.note to refused.draft)
        assertTrue(client.sessions().none { it.sideOf == cannot })
        Log.i(TAG, "a side chat was refused for an agent that can't hold one")
    }

    private suspend fun retryFailedTurn(client: EngineClient) {
        val id = Runner.json("/retry-session").getString("id")
        client.send(id, "Review the garden plan", java.util.UUID.randomUUID().toString())
        eventually("the failed coding turn in history") {
            client.sessions().any { it.id == id && it.status == SessionStatus.idle } &&
                client.history(id, null, 60).failedTurn != null
        }
        val row = client.sessions().first { it.id == id }
        val model = ConversationModel(ConversationModel.Source.OfSession(row), client)
        model.load()
        model.draft = "A separate draft"
        assertTrue(model.canRetryTurn)
        model.retryTurn()
        assertFalse(model.canRetryTurn)
        assertEquals("A separate draft", model.draft)
        eventually("one successful retry from the original message") {
            val page = client.history(id, null, 60)
            page.failedTurn == null && page.messages.count { it.role == MessageRole.user && it.text == "Review the garden plan" } == 2 &&
                page.messages.count { it.role == MessageRole.agent && it.text == "Echo: Review the garden plan" } == 1
        }
        Log.i(TAG, "the environment retried the failed turn and the draft stayed")
    }

    private suspend fun proposedSessions(client: EngineClient, like: SessionRow) {
        val id = client.startSession(StartRequest("moss-code", like.computer, requireNotNull(like.root)))
        client.send(id, "Review the keyboard controls.", java.util.UUID.randomUUID().toString())
        suspend fun history() = client.history(id, null, 60).messages
        eventually("the source conversation is ready") {
            history().any { it.role == MessageRole.agent } && client.sessions().any { it.id == id && it.status == SessionStatus.idle }
        }
        suspend fun offer(choice: Boolean?): WorkProposal {
            val suffix = choice?.let { "&conversation=$it" }.orEmpty()
            val key = Runner.json("/propose?session=$id$suffix").getString("proposal")
            eventually("proposal in the linked session") { history().any { it.proposal?.id == key } }
            return history().mapNotNull { it.proposal }.single { it.id == key && it.state == "open" }
        }
        val alone = offer(null)
        assertFalse(alone.conversation)
        assertEquals("Knows only its task", alone.knowledge)
        assertNull(client.answerProposal(id, alone.id, false))
        eventually("the dismissed receipt") { history().any { it.proposal?.id == alone.id && it.proposal?.state == "dismissed" } }

        val shared = offer(true)
        assertTrue(shared.conversation)
        assertEquals("Knows this conversation", shared.knowledge)
        val child = requireNotNull(client.answerProposal(id, shared.id, true))
        eventually("the child starts with the original conversation") { client.sessions().any { it.id == child && it.branchOf == id } }
        eventually("the started receipt") { history().any { it.proposal?.session == child } }
        val receipt = history().mapNotNull { it.proposal }.single { it.id == shared.id && it.state == "started" }
        assertFalse(receipt.conversation)
        assertTrue(receipt.after(shared).conversation)
        assertFalse(offer(false).conversation)
        Log.i(TAG, "proposal choice, branch and decision receipt verified")
    }

    @Test
    fun pairsListsSessionsTalksAnswersSurvivesARestartAndUnpairs(): Unit = runBlocking {
        withTimeout(900_000) {
            val ctx = InstrumentationRegistry.getInstrumentation().targetContext
            // The tab bar's first item asks for the notification permission once (Android 13+); the test grants it up front so no
            // system dialog stands over the screen it drives.
            runCatching { InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(ctx.packageName, "android.permission.POST_NOTIFICATIONS") }
            val client = Engines.client(ctx, PhoneApp.code, RelayChoice.Disabled)
            client.unpair()
            // Pairing, as the pairing screen drives it: the code the computer shows, the four words compared with the ones the
            // engine's person read on its add card, then confirmed.
            val offer = Runner.json("/pair")
            val pairing = PairingModel(client, PhoneApp.code)
            pairing.scanned(offer.getString("qr"))
            val proposal = (pairing.step as? PairingModel.Step.Confirming)?.proposal ?: throw AssertionError("no words: ${pairing.step}")
            val engineWords = Runner.text("/words?pairing=${offer.getString("pairingId")}").split(" ")
            assertEquals(engineWords, proposal.words)
            Log.i(TAG, "the four words match")
            pairing.confirm()
            assertTrue("paired: ${pairing.step}", pairing.step is PairingModel.Step.Paired)
            eventually("the engine lists this phone as code") { Runner.text("/phones").contains("\"app\":\"code\"") }
            eventually("connected") { client.connectionState() == ConnectionState.Connected && runCatching { client.sessions() }.isSuccess }

            // The sessions.
            val sessionId = Runner.json("/coding").getString("id")
            val list = SessionsListModel(client)
            eventually("the coding session in the list") { list.load(); list.groups.any { g -> g.sessions.any { it.id == sessionId } } }
            val row = list.sessions.first { it.id == sessionId }
            Log.i(TAG, "listed ${row.title}")

            // The person's icon for a session (`session.setIcon` through the core): set, read back on the session's row, then cleared.
            client.setSessionIcon(sessionId, "rocket")
            eventually("the icon on the row") { client.sessions().first { it.id == sessionId }.icon == "rocket" }
            client.setSessionIcon(sessionId, null)
            eventually("the icon cleared") { client.sessions().first { it.id == sessionId }.icon == null }
            Log.i(TAG, "the icon was set and cleared")

            // The session's own approval level (`session.setLevel` through the core), on a session the engine's agent manager runs: "ask" is taken
            // (at once or at the turn's end) and reads back on the session's row; fully automatic is taken with the phone's one confirmation.
            val levelSession = Runner.json("/agentcoding").getString("id")
            eventually("the agent session in the list") { client.sessions().any { it.id == levelSession } }
            val asked = client.setSessionLevel(levelSession, "ask", false)
            Log.i(TAG, "the level ask was taken, applies when the turn ends: ${asked.appliesWhenTurnEnds}")
            eventually("the level on the row") { client.sessions().first { it.id == levelSession }.level == "ask" }
            client.setSessionLevel(levelSession, "automatic", true)
            Log.i(TAG, "the level automatic was taken after the confirmation")

            // A chat begun from the phone: the environment gives it a folder of its own.
            val chatId = client.startSession(StartRequest("moss-code", client.sessions().first { it.id == levelSession }.computer, "", chat = true))
            assertTrue(client.sessions().first { it.id == chatId }.chat)
            Log.i(TAG, "a chat was begun")
            eventually("the phone can ask for deletion") { "deleteSession" in client.code.controls.value.features }
            list.load()
            val toDelete = list.rows.first { it.id == chatId }
            assertTrue(list.offersDeletion(toDelete))
            assertTrue(runCatching { client.deleteCodingSession(chatId, false) }.isFailure)
            assertTrue(client.sessions().any { it.id == chatId })
            list.delete(toDelete, true)
            assertTrue(list.sessions.none { it.id == chatId })
            val afterDeletion = client.sessions()
            assertTrue(afterDeletion.none { it.id == chatId })
            assertTrue(afterDeletion.any { it.id == sessionId })
            Log.i(TAG, "Only the confirmed test session was removed")

            // Exercise the generated Kotlin binding and paired calls through the same engine as the desktop.
            val coding = client.sessions().first { it.id == levelSession }
            assertTrue(client.backends().any { it.id == "fake-agent" && it.canOrchestrate })
            val projectId = client.startSession(StartRequest("fake-agent", coding.computer, requireNotNull(coding.root), projectName = "Store"))
            val lead = client.sessions().first { it.id == projectId }
            assertEquals(CodingProject(projectId, "Store"), lead.codingProject)
            val projectChat = ConversationModel(ConversationModel.Source.OfSession(lead), client)
            val listeningToLead = launch(Dispatchers.Default) { projectChat.run() }
            try {
                eventually("the main agent loaded") { projectChat.offers != null }
                projectChat.draft = "Check the store"
                assertTrue(projectChat.send())
                eventually("the main agent answered") { projectChat.messages.any { it.text == "Coding reply" } && !projectChat.isRunning }
            } finally { listeningToLead.cancel(); listeningToLead.join() }
            client.finishProject(projectId)
            val kept = client.sessions().first { it.id == projectId }
            assertNull(kept.codingProject)
            assertEquals(SessionStatus.stopped, kept.status)
            Log.i(TAG, "Project started, answered, finished and kept its session")

            val conv = ConversationModel(ConversationModel.Source.OfSession(row), client)
            val listening = launch(Dispatchers.Default) { conv.run() }
            eventually("the session loaded") { conv.errorText == null && conv.offers != null }
            conv.draft = "hello from Android"
            assertTrue("sent", conv.send())
            eventually("the reply") { conv.messages.any { it.role == MessageRole.agent && it.text == "Echo: hello from Android" } }
            Log.i(TAG, "the session answered")

            val cards = CardsModel(client, PhoneApp.code)
            val cardsListening = launch(Dispatchers.Default) { cards.run() }
            val cardId = Runner.json("/card?session=$sessionId").getString("cardId")
            eventually("the card shown") { cards.cards.any { it.id == cardId } }
            val card = cards.cards.first { it.id == cardId }
            eventually("past the new card's wait") { cards.waitLeft(card) == 0L }
            // This model has no screen: it is told what a screen would say, that the card's values fit (shown whole).
            cards.scrolled(card, overflows = false, reachedEnd = false)
            cards.answer(card, card.options.first { it.kind == CardOption.Kind.approve })
            assertNull("no note: ${cards.notes[cardId]}", cards.notes[cardId])
            val decision = Runner.json("/decision?card=$cardId").getJSONObject("decision")
            assertTrue("approved: $decision", decision.getBoolean("allowed"))
            Log.i(TAG, "the card was answered")

            // Another app starts the real build's activity with every extra the fake build reads (a scenario that sends on
            // open, a draft, a file to stage, a session to start, a screen, a pairing code): the real build reads none of them.
            val before = Runner.text("/counts")
            val hostile = android.content.Intent(ctx, MainActivity::class.java).apply {
                addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra("scenario", "sendFails"); putExtra("draft", INJECTED); putExtra("file", true); putExtra("bigFile", true)
                putExtra("startNew", true); putExtra("screen", "session"); putExtra("open", "$sessionId"); putExtra("newBotName", INJECTED)
            }
            val scenario = ActivityScenario.launch<MainActivity>(hostile)
            pastTheFirstPage(hasContentDescription("Phone test session.", substring = true))
            compose.waitUntil(60_000) { compose.onAllNodes(hasContentDescription("Phone test session.", substring = true)).fetchSemanticsNodes().isNotEmpty() }
            // The person opens the conversation, as the hostile scenario wanted: nothing is sent, typed or staged.
            compose.onAllNodes(hasContentDescription("Phone test session.", substring = true))[0].performClick()
            compose.goesOnWhile { delay(4_000) }
            compose.waitForIdle()
            assertTrue("no injected draft", compose.onAllNodes(hasText(INJECTED, substring = true)).fetchSemanticsNodes().isEmpty())
            assertTrue("no sample file", compose.onAllNodes(hasText("Quarterly", substring = true)).fetchSemanticsNodes().isEmpty())
            assertEquals("nothing reached the engine", before, Runner.text("/counts"))

            // A reply that holds an interface: the echo of a message with an openui-lang block draws its button (not code), and a
            // tap on it sends the button's label as the person's next message, once.
            conv.draft = "Pick one\n\n```openui-lang\nroot = Card([Buttons([Button(\"Monday\"), Button(\"Tuesday\")])])\n```"
            assertTrue("the program sent: ${conv.errorText}", conv.send())
            val drawnButton = hasText("Tuesday") and hasClickAction() and isEnabled()
            compose.waitUntil(60_000) { compose.onAllNodes(drawnButton).fetchSemanticsNodes().isNotEmpty() }
            val pressesBefore = Runner.json("/counts")
            compose.onAllNodes(drawnButton)[0].performSemanticsAction(SemanticsActions.OnClick)
            compose.goesOnWhile { eventually("the echo of the press") { conv.messages.count { it.text == "Echo: Tuesday" } == 1 }; delay(2_000) }
            assertEquals("one echo of the press", 1, conv.messages.count { it.text == "Echo: Tuesday" })
            Log.i(TAG, "a drawn button sent its label once (before: $pressesBefore)")
            scenario.close()
            Log.i(TAG, "the app's screen shows the session, and no extra reached the engine")
            asksBeside(ctx, client, coding, cannot = levelSession)
            proposedSessions(client, coding)
            retryFailedTurn(client)

            Runner.text("/restart")
            eventually("the sessions again after the restart", 180_000) {
                runCatching { client.sessions().any { it.id == sessionId } }.getOrDefault(false) && client.connectionState() == ConnectionState.Connected
            }
            eventually("a message after the restart", 120_000) { conv.draft = "again after a restart"; conv.send() }
            eventually("the reply after the restart", 120_000) { conv.messages.any { it.text == "Echo: again after a restart" } }
            Log.i(TAG, "survived the restart")
            listening.cancel(); cardsListening.cancel()

            // Unpairing leaves nothing of the pairing or of this phone's identity in the store.
            val settings = SettingsModel(client, "test")
            // (As the screen does: it reads which one is in use before it can unpair it.)
            settings.load()
            settings.unpair()
            assertNull(client.pairedComputer())
            assertEquals(0, client.store.itemCount())
            assertFalse(client.store.hasKey())
            Log.i(TAG, "unpaired: the store is empty")

        }
    }
}
