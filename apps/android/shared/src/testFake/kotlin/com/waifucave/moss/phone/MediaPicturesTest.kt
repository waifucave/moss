package com.waifucave.moss.phone

import android.graphics.BitmapFactory
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowMediaPlayer
import org.robolectric.shadows.util.DataSource
import java.io.File

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xhdpi")
class MediaPicturesTest(private val dark: Boolean) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "dark={0}")
        fun cases() = listOf(arrayOf<Any>(false), arrayOf<Any>(true))

        // Same four frames as the iPhone's lake.
        private val lake = """
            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
        """.trimIndent()
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @After fun resetFolder() = forgetTheSharedFolder()
    private val bytes get() = android.util.Base64.decode(lake, android.util.Base64.DEFAULT)
    @OptIn(ExperimentalRoborazziApi::class)
    private fun shot(name: String) {
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/moss-media-$name-${if (dark) "dark" else "light"}.png")
    }

    @Test fun frameReaderUsesTheGifClockAndComposesEachFrame() {
        val data = bytes
        val reader = LegacyGif(java.io.DataInputStream(data.inputStream()), 120)
        val first = requireNotNull(reader.next())
        val second = requireNotNull(reader.next())
        assertEquals(450L, first.second)
        assertFalse(first.first.sameAs(second.first))
        assertEquals(-1, reader.repeats)
        assertNotNull(reader.next())
        assertNotNull(reader.next())
        assertNull(reader.next())
    }

    @Test fun soundHasTheSystemOutputButtonAndTransport() {
        val audio = File(compose.activity.cacheDir, "Field recording.wav")
        ShadowMediaPlayer.addMediaInfo(DataSource.toDataSource(audio.path), ShadowMediaPlayer.MediaInfo(12000, 0))
        assertEquals(ZoomKind.Sound, zoomKind(audio.name))
        assertEquals(ZoomKind.Sound, zoomKind("Track.M4A"))
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true) {
                MossTheme(dark) { ZoomsFiles {
                    val zoom = LocalFileZoom.current!!
                    Box(Modifier.size(80.dp).testTag("recording").clickable {
                        zoom.show(ZoomedFile("audio", audio.name, ZoomKind.Sound, { null }) { audio })
                    })
                } }
            }
        }
        compose.onNodeWithTag("recording").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("film-play").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("player-routes").assertIsDisplayed().assertContentDescriptionEquals("Audio output")
        compose.onNodeWithTag("film-play").assertIsDisplayed().performClick()
        shot("sound")
        compose.onNodeWithTag("zoom-close").performClick()
        compose.onNodeWithTag("player-routes").assertDoesNotExist()
    }

    @Test fun aGifInAReplyAndARowAndTheFullView() {
        val launch = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = Scenario.quiet, openID = "alpha").still()
        val fake = launch.client()
        val gif = ChatReplyFile(1, "Sunrise.gif", true, "ok", preview = lake, shown = ChatReplyFile.Shown(120, 76))
        val next = photoRowPages.getValue("rowtwo")().last().files.last()
        fake.setConversation("s_alpha", listOf(
            ChatMessage("s_alpha#1", MessageRole.bot, "Sunrise at the lake", 1, files = listOf(gif.copy(name = "Lake.gif"))),
            ChatMessage("s_alpha#2", MessageRole.bot, "Both views", 2, files = listOf(gif, next))))
        fake.replyFileBytes["s_alpha#1#1"] = bytes
        fake.replyFileBytes["s_alpha#2#1"] = bytes
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { MossApp(fake, launch.launch, dark) }
            }
        }
        val row = "Picture: Sunrise.gif, 1 of 2"
        compose.waitUntil(15_000) { compose.onAllNodesWithContentDescription(row).fetchSemanticsNodes().isNotEmpty() }
        shot("reply")
        compose.onNodeWithContentDescription(row).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("zoom-share").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Picture: Sunrise.gif").assertIsDisplayed()
        shot("whole")
        compose.onNodeWithTag("zoom-close").performClick()
    }

    @Test fun libraryShowsTheOriginalGif() {
        val launch = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha").still()
        val fake = launch.client()
        fake.libraryItems = listOf(LibraryItem("lake", "Sunrise.gif", "picture", 1L, bytes.size.toLong(), "Studio")) + fake.libraryItems
        fake.smallPictures["lake"] = bytes
        fake.libraryBytes["lake"] = bytes
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { MossApp(fake, launch.launch, dark) }
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("tab-Library").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("tab-Library").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("library-small", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        shot("library")
    }

    @Test fun theGifDecoderIsOnlyRequestedWhileVisibleAndMoving() {
        val data = bytes
        assertTrue(gifBytes(data))
        val first = BitmapFactory.decodeByteArray(data, 0, data.size).asImageBitmap()
        val resolver = compose.activity.contentResolver
        val scale = Settings.Global.ANIMATOR_DURATION_SCALE
        val previous = Settings.Global.getString(resolver, scale)
        var visible by mutableStateOf(true)
        var requested = 0
        try {
            // Drive the same setting as Accessibility, inside this Robolectric application.
            Settings.Global.putFloat(resolver, scale, 0f)
            compose.setContent {
                if (visible) GifPicture(first, "Lake", Modifier.size(160.dp), ContentScale.Fit, "lake") {
                    requested++
                    GifInput.Bytes(data)
                }
            }
            compose.onNodeWithContentDescription("Lake").assertIsDisplayed()
            compose.runOnIdle { assertEquals(0, requested); Settings.Global.putFloat(resolver, scale, 1f) }
            compose.waitForIdle()
            compose.runOnIdle { assertEquals(1, requested); visible = false }
            compose.waitForIdle()
            compose.runOnIdle { Settings.Global.putFloat(resolver, scale, 0f); visible = true }
            compose.onNodeWithContentDescription("Lake").assertIsDisplayed()
            compose.runOnIdle { assertEquals(1, requested) }
        } finally {
            Settings.Global.putString(resolver, scale, previous)
        }
    }
}
