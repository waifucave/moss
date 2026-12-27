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
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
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
                    Box(Modifier.size(80.dp).zoomPlace("p", 12.dp).clickable { zoom.show(ZoomedFile("p", "Harbour.png", ZoomKind.Picture, { small }) { null }) }.testTag("place"))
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

    /** Places beside each other, each opening the one it stands for; [got] says which were fetched. */
    private fun row(names: List<String>, got: MutableList<String>, more: (suspend (Boolean) -> Unit)? = null, tall: Boolean = false, list: () -> List<String> = { names }) {
        val small = Bitmap.createBitmap(40, 30, Bitmap.Config.ARGB_8888)
        val file = java.io.File(compose.activity.cacheDir, "one.png").apply { outputStream().use { small.compress(Bitmap.CompressFormat.PNG, 100, it) } }
        fun whole(name: String) = ZoomedFile(name, name, zoomKind(name)!!, { small }) { got += name; file }
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true) { MossTheme(false) { ZoomsFiles {
                val zoom = LocalFileZoom.current!!
                val at = androidx.compose.foundation.lazy.rememberLazyListState()
                androidx.compose.foundation.lazy.LazyColumn(state = at) { items(names.size) { n ->
                    Box(Modifier.size(80.dp, if (tall) 400.dp else 80.dp).zoomPlace(names[n], 12.dp).clickable { zoom.show(whole(names[n]), ZoomRow({ list().map(::whole) }, more, bring = { f -> names.indexOf(f.id).takeIf { it >= 0 }?.let { at.scrollToItem(it) } })) }.testTag("place-" + names[n]))
                } }
            } } }
        }
    }
    private fun swipe(on: Boolean = true) { compose.onNodeWithTag("zoom").performTouchInput { if (on) swipeLeft() else swipeRight() }; compose.waitForIdle() }
    private fun stands(name: String) { compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription(name).fetchSemanticsNodes().isNotEmpty() && compose.onAllNodesWithContentDescription(name)[0].isDisplayed() } }
    private fun films(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    @Test fun aSwipeGoesOnAndTheLastOneShownGoesBackIntoItsPlace() {
        val got = mutableListOf<String>()
        row((1..8).map { "$it.png" }, got, tall = true)
        compose.onNodeWithTag("place-1.png").performClick()
        for (n in 2..6) { swipe(); stands("Picture: $n.png") }
        swipe(false); stands("Picture: 5.png")
        compose.onNodeWithTag("zoom-close").performClick()
        compose.waitUntil(10_000) { !open() }
        // The list went along: it was far out of sight.
        compose.onNodeWithTag("place-5.png").assertIsDisplayed()
    }

    @Test fun aFilmSwipedToWaitsForAPressAndNothingBesideIsFetched() {
        val got = mutableListOf<String>()
        row(listOf("1.png", "2.mp4", "3.png"), got)
        compose.onNodeWithTag("place-1.png").performClick()
        compose.waitUntil(10_000) { compose.waitForIdle(); got.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf("1.png"), got)
        swipe(); stands("Film: 2.mp4")
        assertEquals(1, films("film-start"))
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        assertEquals("a film is got when it is pressed", listOf("1.png"), got)
        compose.onNodeWithTag("film-start").performClick()
        compose.waitUntil(10_000) { compose.waitForIdle(); "2.mp4" in got }
    }

    @Test fun theListIsReadOnPastWhatItBrought() {
        val got = mutableListOf<String>(); val all = androidx.compose.runtime.mutableStateOf(listOf("3.png", "4.png"))
        row(listOf("3.png", "4.png"), got, more = { before -> if (before && all.value.size == 2) all.value = listOf("1.png", "2.png") + all.value else if (!before && all.value.last() == "4.png") all.value = all.value + "5.png" }, list = { all.value })
        compose.onNodeWithTag("place-3.png").performClick()
        compose.waitUntil(10_000) { compose.waitForIdle(); all.value.size == 5 }
        // What came in before it moved nothing.
        stands("Picture: 3.png")
        swipe(false); stands("Picture: 2.png")
        for (n in 3..5) { swipe(); stands("Picture: $n.png") }
    }

    @Test fun aBiggerPictureIsMovedAboutFirst() {
        row(listOf("1.png", "2.png"), mutableListOf())
        compose.onNodeWithTag("place-1.png").performClick()
        stands("Picture: 1.png")
        compose.onNodeWithTag("zoom").performTouchInput { doubleClick(center) }
        compose.waitForIdle()
        compose.onNodeWithTag("zoom").performTouchInput { swipeLeft(startX = centerX + 60f, endX = centerX - 60f) }
        stands("Picture: 1.png")
        // At its edge it goes on.
        repeat(4) { if (!compose.onAllNodesWithContentDescription("Picture: 2.png").fetchSemanticsNodes().any { it.boundsInRoot.left < 10f && it.boundsInRoot.right > 0f }) swipe() }
        stands("Picture: 2.png")
    }
}
