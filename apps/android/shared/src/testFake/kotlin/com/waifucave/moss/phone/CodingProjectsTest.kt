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
        val cards = CardsModel(fake, PhoneApp.code, now = { SampleData.now }, tick = { tick })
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

    private fun open(screen: AppLaunch.Screen): FakeEngineClient {
        val launch = FakeLaunch.of(screen, FakeEngineClient.Scenario.projects).still()
        val client = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                MossCodeApp(client, launch.launch, false)
            }
        }
        compose.waitForIdle()
        return client
    }

    @Test fun openAMemberWithItsOwnCardAndReturnToLead() {
        open(AppLaunch.Screen.search)
        compose.onNodeWithTag("project-c5").assertIsDisplayed().performClick()
        compose.onNodeWithTag("project-member-c2").assertIsDisplayed().performClick()
        compose.onNodeWithContentDescription("Deny").assertIsDisplayed()
        compose.onNodeWithContentDescription("Allow").assertIsDisplayed()
        compose.onNodeWithTag("project-back").performClick()
        compose.onNodeWithTag("project-member-c2").assertIsDisplayed()
    }
}
