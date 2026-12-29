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

class CodingProjectsTest {
    @Test fun theProjectDraftUsesThePairedFolderAndOnlyEligibleLeads() = runTest {
        val fake = FakeEngineClient()
        val client = object : EngineClient by fake {
            override suspend fun backends(computer: String?) = fake.backends(computer) + AgentBackend("member", "Member only")
            override suspend fun recentStart() = fake.recentStart().copy(roots = listOf("home/Other/code", "home/Studio/code"))
        }
        val home = NewSessionModel(client, "Studio").also { it.prompt = "Still drafting" }
        val draft = NewSessionModel(client, "Studio", creatingProject = true)
        draft.load()
        assertFalse(draft.canStart)
        assertEquals(listOf("home/Studio/code"), draft.folders)
        assertFalse(draft.backends.any { it.id == "member" })
        assertTrue(draft.leadHint.contains("instruction"))
        draft.projectName = "a".repeat(121)
        assertFalse(draft.canStart)
        draft.projectName = "  Store  "
        draft.typedFolder = "cart"
        draft.chooseBackend("moss-code")
        assertTrue(draft.leadHint.contains("limits built-in tools"))
        draft.chooseModel("gpt-5")
        val id = requireNotNull(draft.start())
        val lead = fake.sessions().single { it.id == id }
        assertEquals(CodingProject(id, "Store"), lead.codingProject)
        assertEquals("home/Studio/cart", lead.root)
        assertEquals("gpt-5", lead.model)
        assertEquals("Still drafting", home.prompt)
        assertEquals("Store", fake.started.single().projectName)
    }

    @Test fun independentOfNamesAndFoldersAndLinkedWithoutLiveTraffic() = runTest {
        val fake = FakeEngineClient(FakeEngineClient.Scenario.projects)
        val rows = fake.sessions()
        val lead = rows.single { it.isProjectLead }
        val other = lead.copy(id = "another", codingProject = lead.codingProject!!.copy(id = "another"))
        val groups = projectGroups(rows + other)
        assertEquals(2, groups.size)
        assertEquals(lead, groups.first().lead)
        assertEquals(listOf("c5", "c1", "c2", "c3"), groups.first().rows.map { it.id })
        assertNull(projectGroups(rows.filter { it.id == "c2" }).single().lead)
        val graph = canvasGraph(rows, emptyList(), CodeDirectory(pairs = listOf("c1" to "c5")))
        assertEquals(setOf("c1", "c2", "c3"), graph.lines.map { it.to }.toSet())
        assertEquals(3, graph.lines.size)
        assertTrue(graph.lines.all { it.from == lead.id })
        assertTrue(rows.all { it.parent == null })
        assertEquals("Working", rows.first { it.id == "c1" }.projectState(false))
        assertEquals("Done", rows.first { it.id == "c3" }.projectState(false))
        assertEquals("Reviewed the new settings form.", fake.memberActivity("c3"))
        assertTrue(fake.historyCalls.isEmpty())
    }

    @Test fun theMembersOwnCardAndLevelSurviveGroupingAndFinishing() = runTest {
        val fake = FakeEngineClient(FakeEngineClient.Scenario.projects)
        val sessions = SessionsListModel(fake)
        sessions.load()
        val member = sessions.sessions.first { it.id == "c2" }
        assertEquals("Approval needed", member.projectState(false))
        var tick = 0L
        val cards = CardsModel(fake, PhoneApp.code, now = { SampleData.now }, tick = com.waifucave.moss.phone.vm.SteadyClock { tick })
        cards.load()
        val card = cards.cards.single { it.session == member.id }
        sessions.finishProject("c5")
        assertTrue(sessions.sessions.none { it.codingProject != null })
        assertEquals(member.copy(codingProject = null), sessions.sessions.first { it.id == member.id })
        tick += ARM_MS
        cards.answer(card, card.options.single { it.kind == CardOption.Kind.deny })
        assertEquals(listOf(card.id to "deny"), fake.answered)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ProjectScreensTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun open(screen: AppLaunch.Screen, scenario: FakeEngineClient.Scenario = FakeEngineClient.Scenario.projects): FakeEngineClient {
        val launch = FakeLaunch.of(screen, scenario).still()
        val client = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossCodeApp(client, launch.launch, false)
            }
        }
        compose.waitForIdle()
        return client
    }

    @Test fun theFirstCardAfterHistoryOpensClearOfTheComposer() {
        val client = open(AppLaunch.Screen.session, FakeEngineClient.Scenario.quiet)
        compose.onNodeWithTag("session-title", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("Deny").assertDoesNotExist()
        compose.runOnIdle { client.raise(SampleData.cards.single { it.session == "c2" }) }
        compose.mainClock.advanceTimeBy(1_000)
        val deny = compose.onNodeWithContentDescription("Deny").assertIsDisplayed()
        val composerTop = compose.onNodeWithTag("composer-area").fetchSemanticsNode().boundsInRoot.top
        assertTrue(deny.fetchSemanticsNode().boundsInRoot.bottom <= composerTop)
    }

    @Test fun createThenFinishKeepsTheConversation() {
        val fake = open(AppLaunch.Screen.home)
        compose.onNodeWithContentDescription("New project").performClick()
        compose.onNodeWithTag("project-name").performTextInput("Shopping cart")
        compose.onNodeWithText("Create").assertIsEnabled().performClick()
        compose.onNodeWithTag("session-title", useUnmergedTree = true).assertTextEquals("Shopping cart")
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Organize").performClick()
        compose.onNodeWithText("Finish project").performClick()
        compose.onNodeWithText("Finish and keep sessions").performClick()
        compose.onNodeWithTag("session-title", useUnmergedTree = true).assertTextEquals("Shopping cart")
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Rename").assertIsDisplayed()
        compose.onNodeWithText("Organize").performClick()
        compose.onNodeWithText("Copy session ID").assertIsDisplayed()
        compose.onNodeWithText("Finish project").assertDoesNotExist()
        assertEquals("Shopping cart", fake.started.single().projectName)
    }

    /** The list's menu shows all it holds at once, no place in it twice, and the rest is behind View and More, as on the iPhone. */
    @Test fun theListMenuIsWholeInSightAndTheRestIsOnePressFurther() {
        open(AppLaunch.Screen.search, FakeEngineClient.Scenario.multiHost)
        fun rows(names: List<String>) = names.forEach { name ->
            compose.onNode(hasText(name) and hasClickAction() and hasAnyAncestor(isPopup())).assertIsDisplayed()
        }
        compose.onNodeWithContentDescription("Session list actions").performClick()
        rows(listOf("New session", "New project", "Search", "View", "More", "Settings"))
        compose.onNode(hasText("Usage") and hasAnyAncestor(isPopup())).assertDoesNotExist()
        compose.onNodeWithTag("list-menu-view").performClick()
        rows(listOf("Priority", "By folder", "By time", "By label", "Newest first", "Archived"))
        compose.onNode(hasText("View") and hasAnyAncestor(isPopup())).performClick()
        compose.onNodeWithTag("list-menu-more").performClick()
        rows(listOf("Library", "Projects", "Routines", "Instructions and memory", "Earlier conversations", "From other agents"))
        compose.onNode(hasText("Library") and hasAnyAncestor(isPopup())).performClick()
        compose.onNodeWithTag("library-filter").assertIsDisplayed()
    }

    @Test fun openAMemberWithItsOwnCardAndReturnToLead() {
        val fake = open(AppLaunch.Screen.search)
        compose.onNodeWithTag("project-c5").assertIsDisplayed().performClick()
        compose.onNodeWithTag("project-member-c2").assertIsDisplayed().performClick()
        val deny = compose.onNodeWithContentDescription("Deny").assertIsDisplayed()
        val composerTop = compose.onNodeWithTag("composer-area").fetchSemanticsNode().boundsInRoot.top
        assertTrue(deny.fetchSemanticsNode().boundsInRoot.bottom <= composerTop)
        compose.onNodeWithContentDescription("Allow").assertIsDisplayed()
        // The animation clock and the model's tap delay both have to elapse.
        val shown = System.nanoTime()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitUntil(5_000) { (System.nanoTime() - shown) / 1_000_000 >= ARM_MS }
        deny.assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(listOf("card_9f8e7d6c" to "deny"), fake.answered)
        compose.onNodeWithTag("project-back").performClick()
        compose.onNodeWithTag("project-members").performScrollToNode(hasTestTag("project-member-c2"))
        compose.onNodeWithTag("project-member-c2").assertIsDisplayed()
        compose.onNodeWithText("Approval needed").assertDoesNotExist()
    }
}
