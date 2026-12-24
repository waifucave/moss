package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.ConversationModel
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
}
