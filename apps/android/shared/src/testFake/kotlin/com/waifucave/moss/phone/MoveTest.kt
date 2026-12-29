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

/** A session or chat goes to another of the person's environments, step by step by their own presses. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class MoveTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private suspend fun moving(id: String, c: FakeEngineClient) = MoveModel(c.sessions().first { it.id == id }, c).also { it.load() }

    @Test fun aChatIsLookedAtOnThePressAndGoesOnTheNext() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        val m = moving("chat1", c)
        assertEquals(listOf("Laptop" to false, "Workstation" to true), m.others.map { it.name to it.away })
        m.pick("Laptop")
        assertEquals(listOf<MoveAct>(MoveAct.Begin("Laptop", asks = false)), c.moved)
        assertEquals(MoveStand.State.ready, m.stand?.state)
        m.go()
        assertEquals(MoveAct.Go(emptyList()), c.moved.last())
        assertEquals(MoveStand.State.done, m.stand?.state)
        assertEquals("Laptop", c.sessions().first { it.id == "chat1" }.computer)
    }

    @Test fun aSessionTakesWhatIsTickedAlong() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        val m = moving(SampleData.sessions.first { MoveModel.can(it) && it.computer == "Studio" }.id, c)
        m.pick("Laptop")
        assertTrue("nothing is asked of it before the person says how", c.moved.isEmpty())
        m.begin(asks = true)
        assertEquals(setOf("home/Studio/Downloads/brand"), m.taken)
        assertEquals(listOf(false, true), m.stand?.things?.map { it.folded })
        m.taken = m.taken + "home/Studio/Desktop/notes.md"
        m.go()
        assertEquals(MoveAct.Go(listOf("home/Studio/Downloads/brand", "home/Studio/Desktop/notes.md")), c.moved.last())
    }

    @Test fun aChatWhoseEnvironmentIsOffGoesOnWithACopy() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        val m = moving("chat2", c)
        assertTrue(m.isOff)
        val made = m.copy()
        assertEquals("Studio", c.sessions().first { it.id == made }.computer)
    }

    @Test fun aNoIsSaidInTheEnvironmentsWordsAndOneThatGoesOnIsShown() = runTest {
        val c = FakeEngineClient(FakeEngineClient.Scenario.chatVersions)
        c.startRefusal = "Laptop's MOSS is older. Update MOSS there."
        val m = moving("chat1", c)
        m.pick("Laptop")
        assertEquals("Laptop's MOSS is older. Update MOSS there.", m.refused)
        assertNull(m.stand)
        c.startRefusal = null
        c.setMove(MoveStand(MoveStand.State.waiting, "Laptop"), "chat1")
        assertEquals(MoveStand.State.waiting, moving("chat1", c).stand?.state)
        c.setMove(MoveStand(MoveStand.State.failed, "Laptop", why = "no room"), "chat1")
        assertNull("what an earlier one ended with isn't this one's", moving("chat1", c).stand)
    }

    @Test fun sizesAndPlacesReadAsAPersonSaysThem() {
        assertEquals(listOf("0 B", "12 KB", "340 MB", "1.2 MB", "2 GB"), listOf(0L, 12_000, 340_000_000, 1_240_000, 2_000_000_000).map(MoveStand::words))
        assertEquals("projects/shop", MoveStand.placeWords("home/Studio/projects/shop"))
    }

    @Test fun thePageLeadsFromTheMenuToTheMovedChat() {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, FakeEngineClient.Scenario.chatVersions, openID = "chat1b").still()
        val client = launch.client()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(client, launch.launch, false) } }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNodeWithText("Organize").performClick()
        compose.onNodeWithText("Move").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("move-to-Laptop").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("move-to-Workstation").assertIsNotEnabled()
        compose.onNodeWithTag("move-to-Laptop").performClick()
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Move to Laptop") and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("Move to Laptop") and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Open the chat").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Open the chat").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("move-sheet").fetchSemanticsNodes().isEmpty() }
    }
}
