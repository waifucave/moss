package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A chat reads as a chat: listed with the chats, never under the folder it keeps for itself. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ChatRowsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun open(screen: AppLaunch.Screen, id: String? = null) {
        val launch = FakeLaunch.of(screen, FakeEngineClient.Scenario.chats, openID = id).still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitForIdle()
    }

    @Test fun aChatHasNoFolderAndAWordOfItsOwn() {
        val (named, fresh) = SampleChats.sessions.take(2)
        assertEquals("", named.project)
        assertEquals("Chat", named.place)
        assertEquals("New chat", fresh.untitled)
        assertEquals("New chat", ConversationModel(ConversationModel.Source.OfSession(fresh), FakeEngineClient()).title)
    }

    @Test fun theListHoldsTheChatsTogether() {
        open(AppLaunch.Screen.search)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Chats").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("chat1-7f3a", substring = true).assertCountEquals(0)
        compose.onAllNodesWithContentDescription("New session in chat1-7f3a").assertCountEquals(0)
    }

    @Test fun itsHeaderSaysChat() {
        open(AppLaunch.Screen.session, "chat1")
        compose.onNodeWithTag("session-subtitle", useUnmergedTree = true).assertTextEquals("Studio • Chat")
    }

    @Test fun aNewOneBeginsWhereThePersonWasLast() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chats)
        val places = MemoryBarStore(chatLast = true)
        val m = NewSessionModel(c, "Studio", places = places)
        m.load()
        assertTrue(m.chat)
        assertEquals("moss-code", m.backend)
        assertTrue("a chat needs no folder", m.canStart)
        val id = m.start()
        assertEquals(listOf(StartRequest("moss-code", "Studio", "", m.model, m.effort, chat = true)), c.started)
        assertEquals(true, c.sessions().firstOrNull { it.id == id }?.chat)

        m.opened(SampleData.sessions.first())
        assertFalse(m.chat); assertFalse(places.chatLast); assertNotEquals("", m.folder)
        m.opened(SampleChats.sessions.first())
        assertTrue(m.chat); assertTrue(places.chatLast)
        // Words already written stay for what they were for.
        m.prompt = "Trains to the coast"
        m.opened(SampleData.sessions.first())
        assertTrue(m.chat); assertFalse(places.chatLast)
    }

    @Test fun aChatStartWithoutAnAnswerAndARefusedLevelKeepTheFirstWords() = runTest {
        val engine = FakeEngineClient(FakeEngineClient.Scenario.chats)
        val client = object : EngineClient by engine {
            override suspend fun startSession(request: StartRequest): String = throw StartUnconfirmed()
            override suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): LevelChange =
                throw EnvironmentRefused("That level is unavailable.")
        }
        val m = NewSessionModel(client, "Studio", places = MemoryBarStore(chatLast = true))
        m.load()
        m.prompt = "Read the notes"
        assertNull(m.start())
        assertTrue(m.errorText.orEmpty().contains("chat may have started"))
        m.permission = PermissionLevel.Ask
        assertFalse(m.applyLevel("c2"))
        assertTrue(m.errorText.orEmpty().contains("That level is unavailable."))
        assertEquals("Read the notes", m.prompt)
    }

    @Test fun theLevelIsGivenBeforeTheFirstWordsGo() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chats)
        val m = NewSessionModel(c, "Studio", places = MemoryBarStore(chatLast = true))
        m.load()
        m.permission = PermissionLevel.Ask
        val id = requireNotNull(m.start())
        assertTrue(m.applyLevel(id))
        assertEquals("ask", c.sessions().first { it.id == id }.level)
        assertNull(m.permission)
        m.permission = PermissionLevel.ReadOnly
        c.failNext = FakeEngineClient.Failure("down")
        assertFalse(m.applyLevel(id))
        assertNotNull(m.errorText)
        m.letGo()
        assertNull(m.errorText); assertNull(m.permission)
    }

    @Test fun aSessionAgainHasTheAgentChosenBefore() = runTest {
        val m = NewSessionModel(FakeEngineClient(FakeEngineClient.Scenario.chats), "Studio")
        m.load()
        val was = m.backend
        assertNotEquals("moss-code", was)
        m.begin(true)
        assertEquals("moss-code", m.backend)
        m.begin(false)
        assertEquals(was, m.backend)
    }

    @Test fun aChatHasItsOwnWordsForTheLevels() {
        assertEquals(listOf("read-only", "ask", "ask-risky", "automatic"), PermissionLevel.choices(true, null).map { it.id })
        assertEquals(listOf("read-only", "ask", "accept-edits", "automatic"), PermissionLevel.choices(true, PermissionLevel.AcceptEdits).map { it.id })
        assertEquals(PermissionLevel.values().drop(1), PermissionLevel.choices(false, PermissionLevel.Ask))
        // Plan stands first where the session's agent has that mode, and never in a chat.
        assertEquals(PermissionLevel.values().toList(), PermissionLevel.choices(false, PermissionLevel.Ask, plans = true))
        assertEquals(false, PermissionLevel.Plan in PermissionLevel.choices(true, null, plans = true))
        assertEquals(listOf("Plan", "Read only", "Ask before every tool", "Ask when needed", "Ask when needed", "Fully automatic"), PermissionLevel.values().map { it.title(true) })
    }

    @Test fun aLevelThatMeansSomethingElseForTheAgentSaysSo() {
        val notes = mapOf("ask-risky" to "Codex has no mode for this: MOSS answers what it asks.")
        assertEquals(notes["ask-risky"], PermissionLevel.AskRisky.detail(false, notes))
        assertEquals(PermissionLevel.Ask.detail(false), PermissionLevel.Ask.detail(false, notes))
        assertEquals(listOf(true, false), listOf(false, true).map { PermissionLevel.OWN_MODE_LINE in PermissionLevel.more(it) })
    }

    @Test fun openingAMissingChatKeepsTheWordsAndNeverStartsItAgain() {
        val launch = FakeLaunch.of(AppLaunch.Screen.home, FakeEngineClient.Scenario.chats).still()
        val engine = launch.client()
        var starts = 0
        val client = object : EngineClient by engine {
            override suspend fun startSession(request: StartRequest): String { starts++; return "not-listed" }
        }
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Chat").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("new-prompt").performTextInput("Read the notes")
        compose.onNodeWithContentDescription("Start and send").performClick()
        compose.onNodeWithText("The session list hasn’t refreshed yet.").assertExists()
        compose.onNodeWithText("Open created chat").performClick()
        compose.onNodeWithText("That session isn't there any more.").assertExists()
        compose.onNodeWithTag("new-prompt").assertTextContains("Read the notes")
        compose.onNodeWithContentDescription("Start and send").assertIsEnabled()
        assertEquals(1, starts)
    }

    @Test fun theStartIsAChatOrInAFolder() {
        open(AppLaunch.Screen.home)
        fun here(says: String) = compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription(says).fetchSemanticsNodes().isNotEmpty() }
        here("Chat")
        compose.onNodeWithText("Good evening").assertExists()
        compose.onNodeWithTag("start-in").performClick()
        compose.onAllNodesWithTag("start-folder")[1].performClick()
        here("Folder, home/Studio/website")
        compose.onNodeWithText("What shall we work on?").assertExists()
        compose.onNodeWithTag("start-in").performClick()
        compose.onNodeWithTag("start-chat").performClick()
        here("Chat")
        compose.onNodeWithText("Good evening").assertExists()
    }
}
