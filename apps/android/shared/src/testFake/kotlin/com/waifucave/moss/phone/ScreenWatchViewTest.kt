package com.waifucave.moss.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import com.github.takahirom.roborazzi.captureRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeScreenWatch
import com.waifucave.moss.phone.model.ScreenClip
import com.waifucave.moss.phone.model.ScreenCursorEvent
import com.waifucave.moss.phone.model.ScreenInput
import com.waifucave.moss.phone.model.ScreenKeys
import com.waifucave.moss.phone.model.TabEndReason
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.ScreenClipboard
import com.waifucave.moss.phone.ui.ScreenFlow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream

/** The computer's screen on the phone, used as a person does: made larger, typed on with a computer's keys, turned, and another display. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class ScreenWatchViewTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val client = FakeEngineClient(Scenario.screenShare)
    private val watch: FakeScreenWatch get() = client.screens.watches.last()

    @Before fun begin() = forgetTheSharedFolder()

    private fun open() {
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        rule.setContent { MossTheme(false) { CompositionLocalProvider(LocalStill provides true) { ScreenFlow(client, "Studio", openDisplay = 1L) {} } } }
        rule.waitUntil(10_000) { rule.onNodeWithContentDescription("Keyboard").isShown() }
        rule.waitForIdle()
    }

    private fun androidx.compose.ui.test.SemanticsNodeInteraction.isShown() = try { fetchSemanticsNode(); true } catch (e: AssertionError) { false }

    private fun picture(name: String) = rule.onRoot().captureRoboImage("build/outputs/roborazzi/screen-watch-$name.png")

    private val width get() = rule.onNodeWithTag("screen-picture").fetchSemanticsNode().size.width

    @Test fun twoFingersMakeThePictureLargerAndNothingIsSentForIt() {
        open()
        picture("upright")
        val fits = width
        val sent = watch.inputs.size
        rule.onNodeWithTag("screen-touches").performTouchInput {
            pinch(center - Offset(40f, 0f), center - Offset(200f, 0f), center + Offset(40f, 0f), center + Offset(200f, 0f))
        }
        rule.waitForIdle()
        assertTrue("$fits, then $width", width > fits * 2)
        assertEquals(sent, watch.inputs.size)
        picture("zoomed")
    }

    @Test fun aModifierIsHeldForTheNextKeyAndTheKeysAComputerNeedsAreThere() {
        open()
        rule.onNodeWithContentDescription("Keyboard").performClick()
        rule.waitForIdle()
        rule.onNodeWithTag("screen-key-command").assertIsOff().performClick().assertIsOn()
        picture("keys")
        rule.onNodeWithContentDescription("Left arrow").performScrollTo().performClick()
        rule.onNodeWithTag("screen-key-command").assertIsOff()
        assertEquals(listOf(55, ScreenKeys.LEFT, -ScreenKeys.LEFT, -55), watch.inputs.takeLast(4).map { if (it is ScreenInput.KeyDown) it.code else -(it as ScreenInput.KeyUp).code })
        for (k in ScreenKeys.Soft.entries) assertTrue(k.name, rule.onNodeWithContentDescription(k.accessibilityName).isShown())
    }

    @Test fun anotherDisplayIsShownInTheSamePlaceAndTheFirstIsLetGo() {
        open()
        val first = watch
        rule.onNodeWithContentDescription("More").performClick()
        // By its action, as the other tests press what a menu holds: a menu is a window of its own.
        rule.onNodeWithTag("screen-show-2").performSemanticsAction(SemanticsActions.OnClick)
        // The watch is asked for on the main thread, which runs only while the test waits for it.
        rule.waitUntil(10_000) { rule.waitForIdle(); client.screens.watches.size == 2 }
        assertNotSame(first, watch)
        assertTrue(first.stopped)
        assertTrue(rule.onNodeWithTag("screen-picture").isShown())
    }

    /** What a menu holds is a window of its own: it is pressed by its action, and drawn by itself. */
    private fun menu(tag: String, name: String? = null) {
        val item = rule.onNodeWithTag(tag)
        rule.waitUntil(10_000) { item.isShown() }
        if (name != null) rule.onNode(isPopup()).captureRoboImage("build/outputs/roborazzi/screen-watch-$name.png")
        item.performSemanticsAction(SemanticsActions.OnClick)
        rule.waitForIdle()
    }

    private val clipboard get() = rule.activity.getSystemService(ClipboardManager::class.java)

    @Test fun copyBringsWhatIsMarkedThereAndPasteSendsWhatIsOnThePhone() {
        open()
        rule.waitUntil(10_000) { rule.onNodeWithContentDescription("Clipboard").isShown() }
        rule.onNodeWithContentDescription("Clipboard").performClick()
        menu("screen-copy", "clipboard")
        val keys = watch.inputs.takeLast(2)
        assertEquals(listOf(8, 8), keys.map { if (it is ScreenInput.KeyDown) it.code else (it as ScreenInput.KeyUp).code })
        watch.say(ScreenCursorEvent.Copied(ScreenClip.Text("The numbers from the sheet")))
        rule.waitUntil(10_000) { rule.waitForIdle(); clipboard.primaryClip?.getItemAt(0)?.text?.toString() == "The numbers from the sheet" }
        assertTrue("nothing is pasted by itself", watch.pasted.isEmpty())
        clipboard.setPrimaryClip(ClipData.newPlainText("", "from the phone"))
        rule.onNodeWithContentDescription("Clipboard").performClick()
        menu("screen-paste")
        rule.waitUntil(10_000) { rule.waitForIdle(); watch.pasted.isNotEmpty() }
        assertEquals(ScreenClip.Text("from the phone"), watch.pasted.single())
    }

    @Test fun aPhotoIsPastedAsPngAndACopiedPictureIsOneThePhoneCanPaste() = runBlocking {
        val photo = Bitmap.createBitmap(3000, 1500, Bitmap.Config.ARGB_8888)
        val jpeg = ByteArrayOutputStream().also { photo.compress(Bitmap.CompressFormat.JPEG, 60, it) }.toByteArray()
        val png = ScreenClipboard.png(jpeg)!!
        assertArrayEquals(byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47), png.copyOf(4))
        val size = BitmapFactory.decodeByteArray(png, 0, png.size)
        assertEquals(2048 to 1024, size.width to size.height)
        // What was copied there is on the phone's clipboard as a picture: pasted again, it is the same one.
        assertTrue("this Android shows by itself that something was copied", ScreenClipboard.put(rule.activity, ScreenClip.Picture(png)))
        val again = ScreenClipboard.clip(rule.activity, ScreenClipboard.now(rule.activity))
        assertArrayEquals(png, (again as ScreenClip.Picture).png)
        assertNull(ScreenClipboard.clip(rule.activity, null))
        assertEquals(ScreenClip.Text("https://example.com/a"), ScreenClipboard.clip(rule.activity, ClipData.newRawUri("", Uri.parse("https://example.com/a"))))
    }

    @Test fun soundIsOneButtonAndOffAtFirst() {
        open()
        rule.waitUntil(10_000) { rule.onNodeWithContentDescription("Sound").isShown() }
        rule.onNodeWithTag("screen-sound").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Off"))
        assertTrue(watch.sound.isEmpty())
        rule.onNodeWithContentDescription("Sound").performClick()
        rule.waitForIdle()
        assertEquals(true, watch.sound.first())
    }

    @Test fun moreHoldsTheDisplaysDirectTouchAndHowTheWatchRuns() {
        open()
        rule.waitUntil(15_000) { rule.mainClock.advanceTimeBy(100); Thread.sleep(20); org.robolectric.shadows.ShadowLooper.idleMainLooper(100, java.util.concurrent.TimeUnit.MILLISECONDS); rule.waitForIdle(); rule.onNodeWithContentDescription("More").isShown() }
        rule.onNodeWithContentDescription("More").performClick()
        rule.waitUntil(15_000) { org.robolectric.shadows.ShadowLooper.idleMainLooper(200, java.util.concurrent.TimeUnit.MILLISECONDS); rule.waitForIdle(); rule.onNodeWithTag("screen-numbers").isShown() }
        assertTrue(rule.onNodeWithTag("screen-show-2").isShown())
        fun top(tag: String) = rule.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.top
        assertTrue("the figures are the heading over Direct touch", top("screen-show-2") < top("screen-numbers") && top("screen-numbers") < top("screen-direct-touch"))
        menu("screen-direct-touch", "more")
    }

    @Test fun thePhoneStaysAwakeOnlyWhileTheScreenIsWatched() {
        open()
        fun awake(v: android.view.View): Boolean = v.keepScreenOn || (v is android.view.ViewGroup && (0 until v.childCount).any { awake(v.getChildAt(it)) })
        val root = rule.activity.window.decorView
        assertTrue(awake(root))
        watch.end(TabEndReason.linkLost)
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithText("Watch again").isShown() }
        assertFalse("the environment has gone", awake(root))
    }

    @Test fun whatCannotBeDoneWhileNoOneIsThereStandsUnderThePicture() {
        open()
        assertTrue(rule.onNodeWithText("When no one is there").isShown())
        assertTrue(rule.onNodeWithText("You're in control").isShown())
        rule.onNodeWithContentDescription("Keyboard").performClick()
        rule.waitForIdle()
        assertFalse("while he types there is no room for it", rule.onNodeWithText("When no one is there").isShown())
    }

    @Test fun theButtonTurnsThePhoneAndLeavingLeavesItAsItIsHeld() {
        open()
        rule.onNodeWithContentDescription("Turn the picture").performClick()
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, rule.activity.requestedOrientation)
        rule.onNodeWithContentDescription("Back").performClick()
        rule.waitForIdle()
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, rule.activity.requestedOrientation)
    }

    @Config(qualifiers = "w915dp-h412dp-land-xxhdpi")
    @Test fun onItsSideThePictureHasTheWholePhone() {
        open()
        assertTrue(rule.onNodeWithContentDescription("Done").isShown())
        assertFalse(rule.onNodeWithText("Studio").isShown())
        val room = rule.onNodeWithTag("screen-touches").fetchSemanticsNode().size
        assertEquals(rule.onRoot().fetchSemanticsNode().size.height, room.height)
        // The buttons stand beside the picture, never over it.
        val picture = rule.onNodeWithTag("screen-picture").fetchSemanticsNode().boundsInRoot
        assertTrue("$picture", rule.onNodeWithContentDescription("Done").fetchSemanticsNode().boundsInRoot.left >= picture.right)
        picture("side")
        rule.onNodeWithContentDescription("Keyboard").performClick()
        rule.waitForIdle()
        assertTrue(rule.onNodeWithContentDescription("Hide keyboard").isShown())
        picture("side-keys")
    }

    @Config(qualifiers = "w640dp-h360dp-land-xhdpi")
    @Test fun whereThePictureNeedsTheWholePhoneTheButtonsGoWhileHeWorksAndComeBackAtTheEdge() {
        client.screens.displays = listOf(client.screens.displays[1].copy(id = 1, main = true))
        open()
        assertTrue(rule.onNodeWithContentDescription("Done").isShown())
        picture("side-over")
        rule.onNodeWithTag("screen-touches").performTouchInput { down(center); moveBy(Offset(60f, 0f)); up() }
        rule.waitForIdle()
        assertFalse(rule.onNodeWithContentDescription("Done").isShown())
        picture("side-working")
        rule.onNodeWithTag("screen-edge").performClick()
        rule.waitForIdle()
        assertTrue(rule.onNodeWithContentDescription("Done").isShown())
    }

    @Test fun uprightThePictureStandsAloneAtTheTopWithItsButtonsUnderIt() {
        open()
        val picture = rule.onNodeWithTag("screen-picture").fetchSemanticsNode().boundsInRoot
        val room = rule.onNodeWithTag("screen-touches").fetchSemanticsNode().boundsInRoot
        assertEquals(picture.height, room.height, 2f)
        val keyboard = rule.onNodeWithContentDescription("Keyboard").fetchSemanticsNode().boundsInRoot
        assertTrue("$picture $keyboard", keyboard.top >= picture.bottom && keyboard.bottom < rule.onRoot().fetchSemanticsNode().size.height / 2)
        val control = rule.onNodeWithText("You're in control").fetchSemanticsNode().boundsInRoot
        assertTrue("$keyboard $control", control.top >= keyboard.bottom)
    }
}
