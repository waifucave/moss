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

/** Going on from an answer in a new session: the desktop's rules, with what the environment says of the session's agent. The iPhone's `BranchesTests`. */
class BranchesTest {
    private suspend fun model(id: String, c: FakeEngineClient, opens: Boolean = true) =
        ConversationModel(ConversationModel.Source.OfSession(c.sessions().first { it.id == id }), c).also { it.opensSessions = opens; it.load(); it.loadComposer() }
    private fun offered(m: ConversationModel) = m.messages.filter(m::canBranch).map { it.id }

    /** The desktop's rows (`beside.test.tsx`). */
    @Test fun whichAnswersANewSessionCanGoOnFrom() {
        // "b" is the line that says a turn began. In the second turn the person wrote while it answered ("u3"), and it said more.
        val all = listOf("u1" to 1, "b" to 2, "a1" to 3, "u2" to 5, "b" to 6, "a2" to 7, "u3" to 8, "a3" to 9).map { (t, n) ->
            if (t == "b") quietLine(QuietLine.Began, "c#$n", 0) else ChatMessage("c#$n", if (t[0] == 'u') MessageRole.user else MessageRole.agent, t, 0)
        }
        fun can(running: Boolean, from: BranchesFrom) = all.filter { m -> Branches.can(m, all, running, from) { it.id.substringAfter('#').toLong() } }.map { it.text }
        assertEquals("a reply the turn went on after is no place to go on from", listOf("a1", "a3"), can(false, BranchesFrom.answer))
        assertEquals("a running turn's own aren't finished", listOf("a1"), can(true, BranchesFrom.answer))
        assertEquals("one that copies its conversation as it stands goes on from its end", listOf("a3"), can(false, BranchesFrom.end))
        assertEquals(emptyList<String>(), can(true, BranchesFrom.end))
    }

    @Test fun whereItWorksIsAskedOnlyWhereThereIsAChoice() = runTest {
        val rows = FakeEngineClient(Scenario.branches).sessions()
        fun places(id: String, from: BranchesFrom) = Branches.places(rows.first { it.id == id }, from)
        assertEquals(listOf(BranchPlace.folder, BranchPlace.worktree), places("c2", BranchesFrom.answer))
        assertEquals(listOf(BranchPlace.folder), places("c2", BranchesFrom.end)); assertEquals(listOf(BranchPlace.folder), places("c3", BranchesFrom.answer))
    }

    @Test fun whatIsOfferedComesFromTheEnvironment() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        assertEquals(listOf("c2#4", "c2#10", "c2#16"), offered(model("c2", c)))
        assertEquals(listOf("c6#16"), offered(model("c6", c)))
        val none = model("c5", c)
        assertNull(none.branches); assertEquals(emptyList<String>(), offered(none))
        assertEquals("the environment the session runs on", List(3) { SampleData.computerName }, c.asked.toList())
        // Shown beside a bot's conversation there is no way to another session: nothing is offered.
        val beside = model("c2", c, opens = false)
        assertNull(beside.branches); assertTrue(beside.commands.none { it.name == "fork" })
    }

    @Test fun forkIsInTheSlashListAndSaysWhereItCant() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        val m = model("c2", c)
        val names = m.commands.map { it.name }
        assertEquals(names.indexOf("btw") + 1, names.indexOf("fork"))
        m.draft = "/fork"
        assertTrue(m.send()); assertNotNull(m.branching); assertNull(m.branching?.seq); assertEquals("", m.draft)
        assertTrue("it is no message", c.sent.isEmpty())
        val cannot = model("c5", c)
        val words = "Gemini can't copy its conversation, so a new session can't go on from here."
        assertEquals(words, cannot.commands.first { it.name == "fork" }.off)
        cannot.draft = "/fork"
        cannot.send()
        assertEquals(words, cannot.errorText); assertEquals("/fork", cannot.draft); assertNull(cannot.branching)
    }

    @Test fun theNewSessionHasTheConversationUpToThatAnswer() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        val id = BranchModel("c2", 4, BranchPlace.entries, c).go(BranchPlace.worktree)!!
        assertEquals(listOf<BoxAct>(BoxAct.Branch(4, BranchPlace.worktree)), c.acts)
        val rows = c.sessions()
        val made = rows.first { it.id == id }
        assertEquals("c2" to "Move the settings page to the new form (branch)", made.branchOf to made.title)
        // (Between the two the turn begins, which a chat doesn't show.)
        assertEquals(listOf(MessageRole.user, MessageRole.note, MessageRole.agent), c.history(id, null, 50).messages.map { it.role })
        // In the list it stands under the session it goes on from.
        assertEquals("c2", SessionNest.upper(made, rows)?.id)
    }

    /** A version of a chat names the one it goes on from too: the lists show the two as one chat, and nothing under it. */
    @Test fun aVersionOfAChatStandsWhereTheChatStood() = runTest {
        val rows = FakeEngineClient(Scenario.chatVersions).sessions()
        assertEquals("chat1", rows.first { it.id == "chat1b" }.branchOf)
        for (shown in listOf("chat1", "chat1b")) {
            val listed = ChatVersions.oneOfEach(rows, shown)
            assertEquals(listed.size, SessionNest(listed).tops.size); assertEquals(setOf(shown, "chat2"), listed.filter { it.chat }.map { it.id }.toSet())
        }
    }

    @Test fun aRefusalIsSaidInTheEnvironmentsWordsAndCanBeTriedAgain() = runTest {
        val c = FakeEngineClient(Scenario.branches)
        c.startRefusal = "A new session from an answer is made at one of your computers."
        val b = BranchModel("c3", null, listOf(BranchPlace.folder), c)
        assertNull(b.go(BranchPlace.folder)); assertEquals(c.startRefusal, b.note); assertNull(b.going)
        c.startRefusal = null
        assertNotNull(b.go(BranchPlace.folder)); assertNull(b.note)
    }
}

// Native graphics: a sheet is rounded only at its top, and without them that outline takes no touch inside it.
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BranchScreensTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** As a phone in the hand: outside touch mode a sheet's handle takes the focus and shows its hint. */
    @Before fun touched() = InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
    @After fun untouched() = InstrumentationRegistry.getInstrumentation().setInTouchMode(false)

    private fun shows(what: SemanticsMatcher) = compose.waitUntil(10_000) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() }
    private fun settled() { compose.waitForIdle(); compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle() }
    private fun open(session: String) {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, Scenario.branches, openID = session).still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitForIdle()
    }

    @Test fun branchOffAsksWhereAndOpensTheNewSession() {
        open("c2")
        shows(hasTestTag("branch-answer"))
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Organize").performClick()
        compose.onNodeWithText("Branch off").performClick()
        shows(hasTestTag("branch-worktree")); settled()
        compose.onNodeWithText("Both sessions work on the same files.").assertExists()
        compose.onNodeWithTag("branch-worktree").performClick()
        shows(hasText("Move the settings page to the new form (branch)", substring = true))
    }

    @Test fun anEarlierAnswerIsHeld() {
        open("c2")
        shows(hasTestTag("branch-answer"))
        compose.onNodeWithTag("transcript-c2#10", useUnmergedTree = true).performTouchInput { longClick() }
        shows(hasText(Branches.TITLE))
        compose.onNodeWithText(Branches.TITLE).performClick()
        shows(hasTestTag("branch-folder")); settled()
        compose.onNodeWithTag("branch-folder").performClick()
        shows(hasText("Move the settings page to the new form (branch)", substring = true))
    }

    /** On a small phone with large letters the menu scrolls to each of its entries, and to each that Organize opens. */
    @Config(sdk = [35], qualifiers = "w360dp-h640dp-xxhdpi")
    @Test fun everyEntryOfTheMenuIsReachedOnASmallPhone() {
        org.robolectric.RuntimeEnvironment.setFontScale(2f)
        open("c2")
        shows(hasTestTag("branch-answer"))
        compose.onNodeWithContentDescription("Session actions").performClick()
        fun reached(vararg names: String) { for (name in names) compose.onNode(hasText(name) and hasClickAction() and hasAnyAncestor(isPopup())).performScrollTo().assertIsDisplayed() }
        reached("New session", "Mark unread", "Session tools", "Pin", "Rename", "Organize", "Archive", "Changes", "Files", "Folders", "Options", "Side chats")
        compose.onNodeWithTag("session-menu-organize").performScrollTo().performClick()
        reached("Move", "Branch off", "Nest under", "Copy session ID")
    }

    @Test fun withNothingToChooseItOpensAtOnce() {
        open("c3")
        shows(hasTestTag("branch-answer"))
        compose.onNodeWithTag("branch-answer").performClick()
        shows(hasText("Read the failing CI log (branch)", substring = true))
    }

    @Test fun oneThatCantBeMadeSaysWhy() {
        open("c4")
        compose.waitUntil(10_000) {
            if (compose.onAllNodesWithText("Organize").fetchSemanticsNodes().isEmpty()) compose.onAllNodesWithContentDescription("Session actions").onFirst().performClick()
            compose.onAllNodesWithText("Organize").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Organize").performClick()
        compose.onNodeWithText("Branch off").performClick()
        shows(hasText("There is no answer to go on from yet."))
    }

    @Test fun anAgentThatCantOffersNothing() {
        open("c5")
        shows(hasContentDescription("Copy answer"))
        settled()
        compose.onAllNodesWithTag("branch-answer").assertCountEquals(0)
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Rename").assertExists()
        compose.onNodeWithText("Organize").performClick()
        compose.onNodeWithText("Copy session ID").assertExists()
        compose.onAllNodesWithText("Branch off").assertCountEquals(0)
    }
}
