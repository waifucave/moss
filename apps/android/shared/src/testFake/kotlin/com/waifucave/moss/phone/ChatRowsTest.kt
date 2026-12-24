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

/** A chat reads as a chat: listed with the chats, never under the folder it keeps for itself. */
@RunWith(RobolectricTestRunner::class)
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
        assertEquals(PermissionLevel.values().toList(), PermissionLevel.choices(false, PermissionLevel.Ask))
        assertEquals(listOf("Read only", "Ask before every tool", "Ask when needed", "Ask when needed", "Fully automatic"), PermissionLevel.values().map { it.title(true) })
    }

    @Test fun theStartIsAChatOrInAFolder() {
        open(AppLaunch.Screen.home)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("start-chat").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Good evening").assertExists()
        compose.onAllNodesWithText("Folder path").assertCountEquals(0)
        compose.onNodeWithTag("start-folder").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Good evening").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Folder").assertExists()
    }
}
