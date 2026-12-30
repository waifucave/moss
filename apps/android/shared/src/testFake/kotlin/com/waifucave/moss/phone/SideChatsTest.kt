package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.*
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

/** A coding session's side chats: its own, in no list of sessions, read and answered in the session. */
class SideChatsTest {
    private suspend fun listed() = SessionsListModel(FakeEngineClient(FakeEngineClient.Scenario.sideChats)).also { it.load() }

    @Test fun aSideChatIsItsSessionsAndNeverOneOfTheList() = runTest {
        val sessions = listed()
        assertTrue(sessions.sessions.none { it.sideOf != null })
        assertEquals(listOf("side1", "side2"), sessions.beside.of("c1").map { it.id })
        assertTrue(sessions.beside.of("c2").isEmpty())
        assertEquals("c1", sessions.beside.sessionOf("side2"))
    }

    @Test fun aSessionSaysThatItsSideChatNeedsThePerson() = runTest {
        val sessions = listed()
        val badge = { sessions.sessions.first { it.id == "c1" }.badge }
        assertEquals(SessionBadge.needsYou, badge())
        assertEquals(1, sessions.needsYouCount)
        // Answered: the session goes back to its own state. A new one that asks is heard as it comes.
        val chat = sessions.beside.of("c1").first()
        sessions.apply(EngineEvent.SessionChanged(chat.copy(needsYou = NeedsYou(0, 0))))
        assertEquals(SessionBadge.running, badge())
        sessions.apply(EngineEvent.SessionChanged(chat.copy(id = "side3", title = null, needsYou = NeedsYou(1, 0))))
        assertEquals(SessionBadge.needsYou, badge())
        assertEquals(listOf("Side chat"), sessions.beside.waiting("c1").map { it.sideTitle })
        sessions.apply(EngineEvent.SessionRemoved("side3"))
        assertEquals(setOf("side1", "side2"), sessions.beside.of("c1").map { it.id }.toSet())
        assertEquals(SessionBadge.running, badge())
    }
}

// Native graphics: a sheet is rounded only at its top, and without them that outline takes no touch inside it.
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SideChatScreensTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** As a phone in the hand: outside touch mode a sheet's handle takes the focus and shows its hint. */
    @Before fun touched() = InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
    @After fun untouched() = InstrumentationRegistry.getInstrumentation().setInTouchMode(false)

    /** Waits for it; a wait in vain says what is on the screen. */
    private fun shows(what: SemanticsMatcher) {
        try { compose.waitUntil(10_000) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() } }
        catch (e: ComposeTimeoutException) {
            val roots = compose.onAllNodes(isRoot())
            throw AssertionError("not shown: ${what.description}\n" + roots.fetchSemanticsNodes().indices.joinToString("\n") { roots[it].printToString() }, e)
        }
    }

    /** The sheet has come to rest: a tap goes where it stands. */
    private fun settled() { compose.waitForIdle(); compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }

    @Test fun oneUnreadableReplyLeavesTheSideChatOpen() {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.sideChats, openID = "c1").still()
        val client = launch.client()
        val source = "The four words come from the other device, so the test has to wait until they are there."
        val reader = throwingReader(source)
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalReplyReader provides reader) {
                MossCodeApp(client, launch.launch, false)
            }
        }
        shows(hasTestTag("side-chat-waits"))
        compose.onNodeWithTag("side-chat-waits").performClick()
        shows(hasText("Which runs do you mean?"))
        compose.onNodeWithContentDescription("All side chats").performClick()
        settled()
        compose.onNodeWithTag("side-chat-side2").performClick()
        shows(hasContentDescription("You: Why does the test wait at all?"))
        compose.onNodeWithTag("plain-reply", useUnmergedTree = true).assertTextEquals(source)
        compose.onNodeWithContentDescription("All side chats").assertExists()
    }

    @Test fun theOneThatAsksIsOpenedFromItsSessionAndTheRestFromTheMenu() {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.sideChats, openID = "c1").still()
        val client = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("side-chat-waits").assertIsDisplayed().performClick()
        shows(hasText("Which runs do you mean?"))
        compose.onNodeWithContentDescription("All side chats").performClick()
        settled()
        compose.onNodeWithTag("side-chat-side2").assertIsDisplayed().performClick()
        shows(hasContentDescription("You: Why does the test wait at all?"))
        compose.onNodeWithContentDescription("All side chats").performClick()
        settled()
        compose.onNodeWithText("Done").performClick()
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Side chats").performClick()
        settled()
        compose.onNodeWithTag("side-chat-side1").assertIsDisplayed()
        // And has the box to begin another one.
        compose.onNodeWithTag("side-ask-field").assertIsDisplayed()
    }

    private fun app() {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.sideChats, openID = "c1").still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitForIdle()
    }
    /** (A field in a question of its own never comes to rest here: the clock is held while it is open.) */
    private fun named(name: String, ask: () -> Unit) {
        compose.mainClock.autoAdvance = false
        ask()
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithTag("session-rename").performTextReplacement(name)
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithText("Save").performClick()
        compose.mainClock.advanceTimeBy(1_000)
        compose.mainClock.autoAdvance = true
        shows(hasText(name))
    }
    @Test fun aBareFieldInAQuestion() {
        compose.setContent { androidx.compose.material3.AlertDialog({}, { androidx.compose.material3.Text("OK") }, text = {
            androidx.compose.material3.OutlinedTextField("a", {}, androidx.compose.ui.Modifier.testTag("bare"), singleLine = true) }) }
        println("BARE " + runCatching { compose.onNodeWithTag("bare").assertExists(); "rests" }.getOrElse { it.toString().take(120) })
    }

    /** A side chat's name can be changed, as at the computer. */
    @Test fun aSideChatIsRenamed() {
        app()
        compose.onNodeWithTag("side-chat-waits").performClick()
        shows(hasText("Which runs do you mean?"))
        compose.onAllNodesWithContentDescription("Session actions").onLast().performClick()
        named("The wait") { compose.onNodeWithTag("side-chat-rename").performClick() }
    }

    @Test fun aSessionIsRenamed() {
        app()
        compose.onNodeWithContentDescription("Session actions").performClick()
        named("The wait") { compose.onNodeWithText("Rename").performClick() }
    }

    private fun open(session: String) {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.branches, openID = session).still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitForIdle()
        shows(hasTestTag("branch-answer"))
    }

    @Test fun theFirstOneIsBegunFromTheMenu() {
        open("c2")
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Side chats").performClick()
        shows(hasTestTag("side-chat-hint")); settled()
        compose.onNodeWithTag("side-ask-send").assertIsNotEnabled()
        compose.onNodeWithTag("side-ask-field").performTextInput("How long does it take?")
        compose.onNodeWithTag("side-ask-send").performClick()
        shows(hasContentDescription("You: How long does it take?"))
        // It takes the page's place, and going back from it shows the list with it in.
        compose.onNodeWithTag("side-chats").assertDoesNotExist()
        compose.onNodeWithContentDescription("All side chats").performClick()
        shows(hasTestTag("side-chats")); settled()
        compose.onNode(hasText("Earlier side chats")).assertIsDisplayed()
    }

    @Test fun anAnswerIsHeldAndAskedAbout() {
        open("c2")
        compose.onNodeWithTag("transcript-c2#10", useUnmergedTree = true).performTouchInput { longClick() }
        shows(hasText("Ask about this in a side chat"))
        compose.onNodeWithText("Ask about this in a side chat").performClick()
        shows(hasTestTag("side-ask-about")); settled()
        compose.onNodeWithTag("side-ask-field").performTextInput("Why that one?")
        compose.onNodeWithTag("side-ask-send").performClick()
        shows(hasContentDescription("Why that one?", substring = true) and hasContentDescription("Starting with profile.", substring = true))
    }
}
