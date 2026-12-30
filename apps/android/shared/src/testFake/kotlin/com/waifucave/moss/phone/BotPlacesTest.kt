package com.waifucave.moss.phone

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ApplicationProvider
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.ChatReplyFile
import com.waifucave.moss.phone.model.LibraryItem
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.BotPlacesBar
import com.waifucave.moss.phone.ui.Found
import com.waifucave.moss.phone.ui.LibraryKind
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.PhoneTab
import com.waifucave.moss.phone.ui.SearchTab
import com.waifucave.moss.phone.ui.agentsByBot
import com.waifucave.moss.phone.ui.around
import com.waifucave.moss.phone.ui.foundPieces
import com.waifucave.moss.phone.ui.libraryColumns
import com.waifucave.moss.phone.ui.libraryParts
import com.waifucave.moss.phone.ui.shownAgents
import com.waifucave.moss.phone.ui.word
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The page behind the grid sign, what stands on it, and the search over all bots. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotPlacesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun app() {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet).still()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { val c = remember { l.client().also { it.startAgents(SampleData.botAgents) } }; MossApp(c, l.launch, false) } }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("conversation-list").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    @Test fun theBarHoldsTheChatThreePinnedOnesAndTheGridAndIsKept() {
        val prefs = ApplicationProvider.getApplicationContext<Context>().getSharedPreferences("places-test", Context.MODE_PRIVATE)
        val bar = BotPlacesBar(prefs)
        assertEquals(listOf(PhoneTab.Chat, PhoneTab.Routines, PhoneTab.Library, PhoneTab.More), bar.tabs)
        bar.toggle(PhoneTab.Agents)
        bar.toggle(PhoneTab.Screen)
        assertEquals("three and no more", listOf(PhoneTab.Routines, PhoneTab.Library, PhoneTab.Agents), bar.pinned)
        bar.toggle(PhoneTab.Routines)
        bar.move(PhoneTab.Library, 0)
        val again = BotPlacesBar(prefs)
        assertEquals(listOf(PhoneTab.Library, PhoneTab.Agents), again.pinned)
        assertEquals(PhoneTab.Library, again.order.first())
        assertEquals(6, again.order.toSet().size)
    }

    @Test fun aBlockOpensItsPageAndTheArrowLeadsBack() {
        app()
        compose.onNodeWithTag("tab-More").performClick()
        for (one in listOf("Plugins", "Routines", "Computer", "Agents", "Library", "Screen")) compose.onNodeWithTag("place-$one").assertIsDisplayed()
        compose.onNodeWithTag("place-Agents").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("agents-luna").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Read the receipts into one table").assertIsDisplayed()
        compose.onNodeWithTag("tab-More").assertIsSelected()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithTag("place-Agents").assertIsDisplayed()
    }

    @Test fun withoutMossCodeANoteSaysSo() {
        app()
        compose.onNodeWithTag("tab-More").performClick()
        compose.onNodeWithTag("open-moss-code").performScrollTo().performClick()
        compose.onNodeWithText("MOSS Code isn’t on this phone").assertIsDisplayed()
        compose.onNodeWithText("Install it to work with your coding agents from here.").assertIsDisplayed()
        compose.onNodeWithText("OK").performClick()
        compose.onNodeWithTag("open-moss-code").assertIsDisplayed()
        assertEquals(null, org.robolectric.Shadows.shadowOf(compose.activity).nextStartedActivity)
    }

    @Test fun theBlockBringsMossCodeToTheFrontAndGivesItNothing() {
        val packages = org.robolectric.Shadows.shadowOf(compose.activity.packageManager)
        val main = android.content.ComponentName(com.waifucave.moss.phone.ui.MOSS_CODE, "com.waifucave.moss.code.android.MainActivity")
        packages.addActivityIfNotPresent(main)
        packages.addIntentFilterForActivity(main, android.content.IntentFilter(android.content.Intent.ACTION_MAIN).apply { addCategory(android.content.Intent.CATEGORY_LAUNCHER) })
        app()
        compose.onNodeWithTag("tab-More").performClick()
        compose.onNodeWithTag("open-moss-code").performScrollTo().performClick()
        val opened = org.robolectric.Shadows.shadowOf(compose.activity).nextStartedActivity
        assertEquals(main, opened.component)
        assertEquals(null, opened.data)
        assertEquals(null, opened.extras)
        assertTrue(compose.onAllNodesWithText("MOSS Code isn’t on this phone").fetchSemanticsNodes().isEmpty())
        // Its pairing reads only an address: here is none.
        val links = com.waifucave.moss.phone.ui.PairingLinkInbox()
        com.waifucave.moss.phone.ui.takePairingLink(opened, links)
        assertEquals(null, links.pending)
    }

    @Test fun theBotsScreenShowsItsTabAndTakeOver() {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.browserTab).still()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossApp(remember { l.client() }, l.launch, false) } }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("conversation-list").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("tab-More").performClick()
        compose.onNodeWithTag("place-Screen").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("tab-picture").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("tab-picture").assertIsDisplayed()
    }

    @Test fun aHeldBlockGoesIntoTheBar() {
        app()
        compose.onNodeWithTag("tab-More").performClick()
        compose.onNodeWithTag("place-Agents").performTouchInput { longClick() }
        compose.onNodeWithText("Pin to tab bar").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("tab-Agents").assertIsDisplayed()
        compose.onNodeWithTag("place-Screen").performTouchInput { longClick() }
        compose.onNodeWithText("Pin to tab bar").assertIsNotEnabled()
    }

    @Test fun theSearchFindsWhatWasSaidInEveryTab() {
        app()
        compose.onNodeWithTag("tab-More").performClick()
        compose.onNodeWithTag("places-search").performClick()
        for (tab in SearchTab.entries) compose.onNodeWithTag("search-" + tab.name).assertExists()
        compose.onNodeWithTag("panel-search").performTextInput("docs fix")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("match-m1").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("match-m1").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("conversation-list").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun theBellsListLiesOverTheChatAsASheet() {
        app()
        compose.onNode(hasContentDescription("Notices") or hasContentDescription("Needs you")).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("notifications").fetchSemanticsNodes().isNotEmpty() || compose.onAllNodesWithText("When a bot needs your answer, it shows up here.").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Notifications").assertIsDisplayed()
        compose.onNodeWithTag("conversation-list").assertExists()
        // (Pressed as a screen reader does: in a test the focus is on the sheet's handle, and the first touch only ends its tooltip.)
        compose.onNodeWithContentDescription("Close").performSemanticsAction(SemanticsActions.OnClick)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Notifications").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("conversation-list").assertIsDisplayed()
    }

    @Test fun agentsStandUnderTheirBotWhatRunsFirst() {
        val groups = agentsByBot(SampleData.bots, SampleData.botAgents + SampleData.sessions)
        assertEquals(listOf("luna", "juniper", "wren"), groups.map { it.bot.id }.filter { it in setOf("luna", "juniper", "wren") })
        val luna = groups.first { it.bot.id == "luna" }.agents.filter { it.id.startsWith("a") }
        assertEquals(listOf("a1", "a2", "a4", "a6", "a7"), luna.map { it.id })
        assertEquals(listOf("a1", "a2", "a4"), shownAgents(luna, whole = false).map { it.id })
        assertEquals(5, shownAgents(luna, whole = true).size)
        assertEquals("one more than three stands there too", 4, shownAgents(luna.take(4), whole = false).size)
    }

    /** The tasks a bot's copies are at stand beside its agents until they end; a routine's run is none of them. */
    @Test fun aBotsTasksStandBesideItsAgents() {
        fun row(id: String, kind: String, status: SessionStatus, backend: String? = null) =
            SessionRow(id, kind = kind, bot = "luna", computer = "Studio", title = id, status = status, startedAt = 0, updatedAt = 1, backend = backend)
        val rows = listOf(row("task", "side-thread", SessionStatus.prompting, "fork"), row("waits", "side-thread", SessionStatus.idle, "fork"), row("over", "side-thread", SessionStatus.stopped, "fork"),
            row("agent", "agent", SessionStatus.idle, "codex"), row("routine", "side-thread", SessionStatus.prompting))
        assertEquals(listOf("task", "waits", "agent"), agentsByBot(SampleData.bots, rows).single().agents.map { it.id })
        assertEquals(listOf("Running", "Waiting", "Ended"), rows.take(3).map { it.word })
    }

    @Test fun theLibrarysNewestAreSquaresAndWhatIsNarrowedToRows() {
        val files = (1..9).map { LibraryItem("f$it", "File $it", if (it % 3 == 0) "picture" else "document", 100L - it, on = "Studio", of = if (it < 5) "Alpha" else "Luna") }
        assertEquals("two full rows", 6 to 3, libraryParts(files, LibraryKind.All, false, 3).let { it.first.size to it.second.size })
        assertEquals(8 to 1, libraryParts(files, LibraryKind.All, false, 4).let { it.first.size to it.second.size })
        assertEquals("pictures alone are all squares", 9 to 0, libraryParts(files, LibraryKind.Pictures, true, 3).let { it.first.size to it.second.size })
        assertEquals(0 to 9, libraryParts(files, LibraryKind.Documents, true, 3).let { it.first.size to it.second.size })
        assertEquals(listOf(3, 3, 5), listOf(320f, 373f, 650f).map { libraryColumns(it) })
        assertEquals("with the largest letters", listOf(2, 2, 3), listOf(320f, 373f, 650f).map { libraryColumns(it, true) })
    }

    @Test fun picturesFilesAndLinksOfWhatWasSaid() {
        val alpha = SampleData.bots.first { it.id == "alpha" }
        val said = listOf(Found(alpha, ChatMessage("1", MessageRole.bot, "Read [the notes](https://example.com/a) and https://example.org/b.", 1,
            files = listOf(ChatReplyFile(1, "Harbour.jpg", true, "ok"), ChatReplyFile(2, "Plan.pdf", false, "ok", 1_000)))))
        assertEquals(listOf("https://example.com/a", "https://example.org/b"), foundPieces(said, SearchTab.Links, "").map { it.url })
        assertEquals(listOf("Harbour.jpg"), foundPieces(said, SearchTab.Images, "").map { it.name })
        assertEquals(listOf("Plan.pdf"), foundPieces(said, SearchTab.Files, "plan").map { it.name })
        assertTrue(foundPieces(said, SearchTab.Files, "harbour").isEmpty())
        assertEquals("by its bot's name too, in any order", listOf("Plan.pdf"), foundPieces(said, SearchTab.Files, "alpha plan").map { it.name })
        assertEquals("Read the notes and https://example.org/b.", said.single().words)
        val part = Found(alpha, ChatMessage("2", MessageRole.bot, "```moss-bot\n{\"type\":\"session\",\"id\":\"c2\"}\n```", 2))
        assertEquals("what a reply draws is no words", "", part.words)
        val long = "word ".repeat(30) + "needle at the end"
        assertTrue(around(long, "needle").length < long.length && "needle" in around(long, "needle"))
    }
}
