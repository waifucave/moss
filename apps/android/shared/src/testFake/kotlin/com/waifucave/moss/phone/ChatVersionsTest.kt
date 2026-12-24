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

/** All versions of a chat are one chat: one row, and a way from one to the next where they part (the desktop's `chat-versions.test.ts`). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ChatVersionsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun s(id: String, at: Long, from: String? = null, place: Long = 0, files: Boolean = false, title: String? = null) = SessionRow(id, computer = "Studio", title = title,
        status = SessionStatus.idle, startedAt = at, updatedAt = at, chat = true, version = from?.let { ChatVersion("a", it, place, files) })
    /** a: the first. b and c: its message at 5 written anew, twice. d: b's own message at 9. e: a's first message. x: a chat of its own. */
    private val all = listOf(s("a", 1, title = "Words"), s("b", 2, "a", 5, files = true), s("c", 3, "a", 5), s("d", 4, "b", 9), s("e", 5, "a", 0), s("x", 6, title = "Other"))
    private fun rows(l: List<SessionRow>, shown: String? = null) = ChatVersions.oneOfEach(l, shown).map { it.id to it.title }

    @Test fun theyAreOneRow() {
        assertEquals(listOf("e" to "Words", "x" to "Other"), rows(all))
        assertEquals(listOf("c" to "Words", "x" to "Other"), rows(all, "c"))
        assertEquals(listOf("d" to "Words", "x" to "Other"), rows(all.map { if (it.id == "d") it.copy(needsYou = NeedsYou(1, 0)) else it }))
    }

    @Test fun eachMessageWithVersionsSaysWhichIsShown() {
        fun p(at: Long, now: Int, vararg ids: String, files: Boolean = false) = ChatVersions.Place(at, ids.toList(), now, files)
        assertEquals(listOf(p(0, 0, "a", "e"), p(5, 0, "a", "b", "c")), ChatVersions.places("a", all))
        assertEquals(listOf(p(0, 0, "a", "e"), p(5, 1, "a", "b", "c", files = true), p(9, 1, "b", "d")), ChatVersions.places("d", all))
        assertEquals(listOf(p(0, 0, "a", "e"), p(5, 2, "a", "b", "c")), ChatVersions.places("c", all))
        assertEquals(listOf(p(0, 1, "a", "e")), ChatVersions.places("e", all))
        assertTrue(ChatVersions.places("x", all).isEmpty())
    }

    private suspend fun open(id: String, c: FakeEngineClient) = ConversationModel(ConversationModel.Source.OfSession(c.sessions().first { it.id == id }), c).also { it.load(); it.loadComposer() }

    @Test fun aMessageWrittenAnewGoesInItsPlaceInAnotherVersion() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        val m = open("chat1", c)
        m.draft = "Half a thought"
        val car = m.messages.first { it.id == "chat1#7" }
        assertTrue(m.canWriteAnew(car))
        assertFalse("an answer isn't the person's", m.canWriteAnew(m.messages.first { it.id == "chat1#10" }))
        m.writeAnew(car)
        assertEquals("And by car?", m.draft)
        m.leaveAnew()
        assertEquals("Half a thought", m.draft)
        m.writeAnew(car)
        m.draft = "And by bus?"
        assertTrue(m.send())
        assertEquals(listOf<BoxAct>(BoxAct.Anew(7)), c.acts)
        val to = m.opens as BoxPanel.Version
        assertEquals(to.id to "And by bus?", c.sent.last().first to c.sent.last().second)
        assertNull(m.anew)
        assertEquals("Half a thought", m.draft)
        assertEquals(ChatVersion("chat1", "chat1", 7), c.sessions().first { it.id == to.id }.version)
    }

    @Test fun whatDoesNotGoStays() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        val m = open("chat1", c)
        m.writeAnew(m.messages.first { it.id == "chat1#7" })
        c.boxSays = null
        assertFalse(m.send())
        assertEquals("And by car?", m.draft)
        assertNotNull(m.anew)
        assertEquals("Update MOSS on your environment to edit a message from here.", m.errorText)
    }

    @Test fun theArrowsLeadFromOneToTheOther() {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.chatVersions, openID = "chat1b").still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Version 2 of 2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Version after").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Version before").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Version 1 of 2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("You: And by car?").assertExists()
        compose.onNodeWithContentDescription("You: And by car?").performTouchInput { longClick() }
        compose.onNodeWithText("Edit").performClick()
        compose.onNodeWithTag("edit-preview").assertExists()
        compose.onNodeWithContentDescription("Cancel edit").performClick()
        compose.onNodeWithTag("edit-preview").assertDoesNotExist()
    }
}
