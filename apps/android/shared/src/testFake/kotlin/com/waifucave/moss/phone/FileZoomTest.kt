package com.waifucave.moss.phone

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** An app shares its files out of one folder for life, and Android's own door for them remembers it. Here each test is an app of its own with a new
 *  folder: what a test before left remembered refused the next one's file. */
internal fun forgetTheSharedFolder() {
    val kept = androidx.core.content.FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }.get(null) as HashMap<*, *>
    synchronized(kept) { kept.clear() }
}

/** Pictures and films open out of their place over the whole window, and go back. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FileZoomTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @After fun leave() = forgetTheSharedFolder()
    private fun open() = compose.onAllNodesWithTag("zoom").fetchSemanticsNodes().isNotEmpty()

    @Test fun picturesAndFilmsAreToldFromOtherFiles() {
        assertEquals(listOf(ZoomKind.Picture, ZoomKind.Film, ZoomKind.Film, null, null, ZoomKind.Picture),
            listOf(zoomKind("Harbour.JPG"), zoomKind("Harbour.mp4"), zoomKind("walk.mov"), zoomKind("Plan.pdf"), zoomKind("sign.svg", picture = true), zoomKind("photo", picture = true)))
        assertEquals("whole, in the middle", Rect(Offset(0f, 50f), Size(400f, 300f)), wholeIn(Size(400f, 400f), Size(800f, 600f)))
        assertEquals(listOf("0:00", "0:04", "2:05"), listOf(900, 4_000, 125_000).map(::filmClock))
    }

    @Test fun oneThatDoesNotComeLeavesNothingOpen() {
        val small = Bitmap.createBitmap(40, 30, Bitmap.Config.ARGB_8888)
        compose.setContent {
            MossTheme(false) {
                ZoomsFiles {
                    val zoom = LocalFileZoom.current!!
                    Box(Modifier.size(80.dp).zoomPlace("p", 12.dp).clickable { zoom.shown = ZoomedFile("p", "Harbour.png", ZoomKind.Picture, small) { null } }.testTag("place"))
                }
            }
        }
        // (The file doesn't come and nothing says why: nothing stays open.)
        compose.onNodeWithTag("place").performClick()
        compose.waitUntil(10_000) { !open() }
        compose.onNodeWithTag("place").assertIsDisplayed()
    }

    @Test fun aCodeAnswerOpensItsPictureAndReturnsToTheSameSession() {
        val launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still()
        val fake = launch.client()
        val bytes = com.waifucave.moss.phone.client.KeptFileSamples.small
        val file = ChatReplyFile(1, "Harbour.jpg", true, "ok", preview = java.util.Base64.getEncoder().encodeToString(bytes))
        fake.replyFileBytes["c1#5#1"] = bytes
        fake.setConversation("c1", listOf(ChatMessage("c1#5", MessageRole.agent, "Here it is.", 1, files = listOf(file))))
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossCodeApp(fake, launch.launch, false) }
        }
        val picture = "Picture: Harbour.jpg"
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription(picture).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription(picture).performClick()
        compose.waitUntil(10_000) { open() }
        compose.onNodeWithTag("zoom-close").assertIsDisplayed().performClick()
        // Closing the viewer does not cancel the fetch. The source still says “Stop getting”
        // until its bytes arrive, even when the overlay is already gone.
        compose.waitUntil(10_000) {
            !open() && compose.onAllNodesWithContentDescription(picture).fetchSemanticsNodes().size == 1
        }
        compose.onNodeWithTag("conversation-list").assertIsDisplayed()
        compose.onNodeWithContentDescription(picture).assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf(Triple("c1", 5L, 1)), fake.replyFileRequests) }
    }

    @Test fun theConversationsPictureFillsTheWindowAndGoesBack() {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha").still()
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossApp(remember { l.client() }, l.launch, false) } }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("conversation-list").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        for (back in listOf("the cross", "a drag")) {
            // (The list stands before its messages have come.)
            compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Picture: Harbour.jpg").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithContentDescription("Picture: Harbour.jpg").performClick()
            compose.waitUntil(10_000) { open() }
            compose.onNodeWithContentDescription("Picture: Harbour.jpg").assertIsDisplayed()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("zoom-close").fetchSemanticsNodes().isNotEmpty() }
            if (back == "the cross") compose.onNodeWithTag("zoom-close").performClick() else compose.onNodeWithTag("zoom").performTouchInput { swipeDown() }
            compose.waitUntil(10_000) { !open() }
            compose.onNodeWithTag("conversation-list").assertIsDisplayed()
        }
    }
}
