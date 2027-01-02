package com.waifucave.moss.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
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
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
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
import com.waifucave.moss.phone.model.ScreenPath
import com.waifucave.moss.phone.model.ScreenSession
import com.waifucave.moss.phone.model.ScreenSoundOffer
import com.waifucave.moss.phone.model.TabEndReason
import com.waifucave.moss.phone.model.TabPiece
import com.waifucave.moss.phone.model.TabVideoCodec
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

    private var left = 0

    private fun open() {
        start()
        rule.waitUntil(10_000) { rule.onNodeWithContentDescription("Keyboard").isShown() }
        rule.waitForIdle()
    }

    private fun start() {
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        rule.setContent { MossTheme(false) { CompositionLocalProvider(LocalStill provides true) { ScreenFlow(client, "Studio") { left += 1 } } } }
    }

    private fun androidx.compose.ui.test.SemanticsNodeInteraction.isShown() = try { fetchSemanticsNode(); true } catch (e: AssertionError) { false }

    private fun picture(name: String) = rule.onRoot().captureRoboImage("build/outputs/roborazzi/screen-watch-$name.png")

    private val width get() = rule.onNodeWithTag("screen-picture").fetchSemanticsNode().size.width

    /** What a real computer sends: a video. Its surface is there while the page still opens, for the decoder to begin with. */
    @Test fun aVideoHasItsSurfaceBeforeTheFirstPicture() {
        client.screens.script = listOf(TabPiece.Config(TabVideoCodec.h264, 1440, 900, "avc1.42001f"), TabPiece.Frame(true, 1, byteArrayOf(0, 0, 0, 1)))
        start()
        fun surface(v: View): Boolean = v is SurfaceView || v is ViewGroup && (0 until v.childCount).any { surface(v.getChildAt(it)) }
        rule.waitUntil(10_000) { surface(rule.activity.window.decorView) }
        assertFalse("nothing was drawn yet", rule.onNodeWithContentDescription("Keyboard").isShown())
    }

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

    @Test fun whatIsTypedIsSentOnceEach() {
        open()
        rule.onNodeWithContentDescription("Keyboard").performClick()
        rule.waitForIdle()
        for (t in listOf("a", "a", "b", "cd")) { rule.onNode(hasSetTextAction()).performTextInput(t); rule.waitForIdle() }
        assertEquals(listOf("a", "a", "b", "cd"), watch.inputs.filterIsInstance<ScreenInput.Text>().map { it.text })
    }

    @Test fun anotherDisplayIsShownInTheSamePlaceAndTheFirstIsLetGo() {
        open()
        val first = watch
        rule.onNodeWithContentDescription("Display").performClick()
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

    @Test fun aShortPullStaysOpenForATapAndBackClosesOnlyTheFan() {
        open()
        val edge = rule.onNodeWithTag("screen-fan-edge")
        edge.performTouchInput { down(center); moveBy(Offset(40f * density, 0f)); up() }
        rule.onNodeWithTag("screen-fan-search").assertExists()
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
        assertEquals(0, left)
        rule.onNodeWithTag("screen-fan-search").assertDoesNotExist()
        rule.tapFanHandle()
        rule.onNodeWithTag("screen-fan-close").performClick()
        rule.onNodeWithTag("screen-fan-undo").assertDoesNotExist()
        assertTrue(watch.inputs.isEmpty())
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        assertEquals(1, left)
    }

    @Test fun fanChoicesDriveThePageAndTheSharedClipboard() {
        open()
        rule.waitUntil(10_000) { rule.onNodeWithContentDescription("Clipboard").isShown() }
        fun tap(action: String) {
            rule.tapFanHandle()
            rule.onNodeWithTag("screen-fan-$action").performClick()
            rule.waitForIdle()
        }
        tap("windows")
        tap("copy")
        clipboard.setPrimaryClip(ClipData.newPlainText("", "from the phone"))
        tap("paste")
        rule.waitUntil(10_000) { rule.waitForIdle(); watch.pasted.isNotEmpty() }
        assertEquals(ScreenClip.Text("from the phone"), watch.pasted.single())
        tap("undo")
        tap("keyboard")
        rule.onNode(hasSetTextAction()).performTextInput("a")
        rule.waitForIdle()
        assertEquals(ScreenInput.Text("a"), watch.inputs.last())
        tap("keyboard")
        rule.onNodeWithTag("screen-fan-edge").performTouchInput {
            down(center)
            moveTo(center + Offset(82f, 0f) * density)
            moveTo(center + Offset(0f, -136f) * density)
            up()
        }
        rule.onNode(hasSetTextAction()).assertExists()
        assertEquals(listOf(126, 8, 9, 6, 49), watch.inputs.filterIsInstance<ScreenInput.KeyDown>().map { it.code })
    }

    @Test fun releasingOnScreenshotSharesOnlyTheReceivedPicture() {
        open()
        rule.onNodeWithTag("screen-fan-edge").performTouchInput {
            down(center)
            moveTo(center + Offset(82f, 0f) * density)
            moveTo(center + Offset(0f, 136f) * density)
            up()
        }
        val activity = org.robolectric.Shadows.shadowOf(rule.activity)
        rule.waitUntil(10_000) { rule.waitForIdle(); activity.peekNextStartedActivity() != null }
        val chooser = activity.nextStartedActivity
        assertEquals(android.content.Intent.ACTION_CHOOSER, chooser.action)
        val send = androidx.core.content.IntentCompat.getParcelableExtra(chooser, android.content.Intent.EXTRA_INTENT, android.content.Intent::class.java)!!
        assertEquals("image/png", send.type)
        val uri = androidx.core.content.IntentCompat.getParcelableExtra(send, android.content.Intent.EXTRA_STREAM, Uri::class.java)!!
        assertNotNull(rule.activity.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) })
        assertTrue(watch.inputs.isEmpty())
    }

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

    @Test fun theWayTouchesPointIsTheOneChosenBefore() {
        com.waifucave.moss.phone.ui.ScreenTouch.choose(rule.activity, false)
        open()
        assertTrue(rule.onNodeWithText("Drag to move the pointer", substring = true).isShown())
    }

    @Test fun soundIsOneButtonAndOffAtFirst() {
        open()
        rule.waitUntil(10_000) { rule.onNodeWithContentDescription("Sound").isShown() }
        rule.onNodeWithTag("screen-sound").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Off"))
        assertTrue(watch.sound.isEmpty())
        rule.onNodeWithContentDescription("Sound").performClick()
        rule.waitForIdle()
        for (tag in listOf("screen-sound-all", "screen-sound-front", "screen-sound-com.example.browser", "screen-sound-com.example.music", "screen-sound-none")) assertTrue(tag, rule.onNodeWithTag(tag).isShown())
        menu("screen-sound-all", "sound")
        assertEquals(listOf(true), watch.sound)
        says("On")
        rule.onNodeWithContentDescription("Sound").performClick()
        menu("screen-sound-com.example.music")
        assertEquals(listOf("com.example.music"), watch.heard)
        says("Music")
        picture("sound-app")
        // It ends there: silent, and it says so.
        watch.say(ScreenCursorEvent.Session(ScreenSession(sound = true, clip = true, path = ScreenPath.direct, soundFrom = ScreenSoundOffer(emptyList(), gone = true))))
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithText("Music isn't open").isShown() }
        rule.onNodeWithContentDescription("Sound").performClick()
        rule.waitForIdle()
        assertTrue(rule.onNodeWithText("Not open there now").isShown())
        menu("screen-sound-none", "sound-gone")
        assertEquals(listOf(true, false), watch.sound)
        says("Off")
    }

    private fun says(words: String) { rule.waitForIdle(); rule.onNodeWithTag("screen-sound").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, words)) }

    /** An environment whose MOSS sends only everything: the button is the switch it was. */
    @Test fun anOlderEnvironmentsSoundIsASwitch() {
        open()
        watch.say(ScreenCursorEvent.Session(ScreenSession(sound = true, clip = true, path = ScreenPath.direct)))
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithContentDescription("Sound").isShown() }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Sound").performClick()
        says("On")
        assertEquals(listOf(true), watch.sound)
        assertEquals(emptyList<String>(), watch.heard)
    }

    @Test fun moreHoldsTheDisplaysDirectTouchAndHowTheWatchRuns() {
        open()
        rule.waitUntil(15_000) { rule.mainClock.advanceTimeBy(100); Thread.sleep(20); org.robolectric.shadows.ShadowLooper.idleMainLooper(100, java.util.concurrent.TimeUnit.MILLISECONDS); rule.waitForIdle(); rule.onNodeWithContentDescription("More").isShown() }
        rule.onNodeWithContentDescription("More").performClick()
        rule.waitUntil(15_000) { org.robolectric.shadows.ShadowLooper.idleMainLooper(200, java.util.concurrent.TimeUnit.MILLISECONDS); rule.waitForIdle(); rule.onNodeWithTag("screen-numbers").isShown() }
        assertFalse("they have a button of their own", rule.onNodeWithTag("screen-show-2").isShown())
        fun top(tag: String) = rule.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.top
        assertTrue("the figures are the heading over Direct touch", top("screen-numbers") < top("screen-direct-touch"))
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
        rule.onNodeWithContentDescription("More").performClick()
        menu("screen-turn")
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, rule.activity.requestedOrientation)
        rule.runOnUiThread { rule.activity.setContentView(android.view.View(rule.activity)) }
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
        // The buttons stand beside the picture, never over it: the cross and the keyboard at the top of the right side, more at its foot, the middle free.
        val picture = rule.onNodeWithTag("screen-picture").fetchSemanticsNode().boundsInRoot
        val dp = rule.density.density
        val all = listOf("Done", "Keyboard", "More").map { rule.onNodeWithContentDescription(it).fetchSemanticsNode().boundsInRoot }
        for (b in all) assertTrue("$b $picture", b.left >= picture.right)
        assertEquals(22f, all[0].top / dp, 1f)
        assertEquals(412f - 22f, all[2].bottom / dp, 1f)
        assertTrue("$all", all[1].top > all[0].bottom && all[2].top - all[1].bottom > 120 * dp)
        // What has no room there is under More.
        rule.onNodeWithContentDescription("More").performClick()
        rule.waitForIdle()
        for (tag in listOf("screen-turn", "screen-show-1", "screen-show-2", "screen-copy", "screen-paste", "screen-sound", "screen-direct-touch")) assertTrue(tag, rule.onNodeWithTag(tag).isShown())
        menu("screen-sound", "side-more")
        menu("screen-sound-front", "side-sound")
        assertEquals(listOf("front"), watch.heard)
        rule.onNodeWithContentDescription("More").performClick()
        menu("screen-copy")
        picture("side")
        rule.onNodeWithContentDescription("Keyboard").performClick()
        rule.waitForIdle()
        assertTrue(rule.onNodeWithContentDescription("Hide keyboard").isShown())
        picture("side-keys")
    }

    @Config(qualifiers = "w915dp-h412dp-land-xxhdpi")
    @Test fun whatIsTypedInStaysInSightWhenTheKeysTakeTheirRoom() {
        open()
        rule.onNodeWithTag("screen-touches").performTouchInput { down(Offset(width / 2f, height * 0.97f)); up() }
        rule.waitForIdle()
        val clicked = (watch.inputs.last() as ScreenInput.Up).y / 900
        rule.onNodeWithContentDescription("Keyboard").performClick()
        rule.waitForIdle()
        val picture = rule.onNodeWithTag("screen-picture").fetchSemanticsNode(); val room = rule.onNodeWithTag("screen-touches").fetchSemanticsNode()
        assertTrue("the keys took room", room.size.height < picture.size.height)
        val y = picture.positionInRoot.y + picture.size.height * clicked
        assertTrue("$y within ${room.boundsInRoot}", y <= room.boundsInRoot.bottom)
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

    // How it opens, how it is left, and what is said when it can't be had

    @Test fun itOpensOnTheMainDisplayWhereverTheComputerListsItAndLeavesInOneGo() {
        client.screens.displays = client.screens.displays.reversed()
        open()
        assertEquals("the main one, not the first", listOf(1L), client.screens.asked)
        assertFalse("no list of displays", rule.onNodeWithText("Main display").isShown())
        rule.onNodeWithContentDescription("Done").performClick()
        assertEquals(1, left)
        // The system's own way back is the same one step.
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
        assertEquals(2, left)
    }

    @Test fun whenItCannotBeHadOneLineSaysWhyAndTryAgainOpensIt() {
        val words = "Screen viewing isn't allowed on this Mac yet: allow Screen Recording for MOSS Screen in MOSS's Settings."
        client.screens.refusal = words
        start()
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithText(words).isShown() }
        assertTrue(rule.onNodeWithContentDescription("Done").isShown())
        assertFalse("no buttons of a screen that isn't there", rule.onNodeWithContentDescription("Keyboard").isShown())
        // Its displays may be others by the time it can.
        client.screens.refusal = null
        client.screens.displays = client.screens.displays.map { it.copy(main = !it.main) }
        rule.onNodeWithTag("screen-again").performClick()
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithContentDescription("Keyboard").isShown() }
        assertEquals(listOf(1L, 2L), client.screens.asked)
    }

    @Test fun aComputerWithNoDisplayAndAnOlderOneSaySoOnTheSamePage() {
        client.screens.displays = emptyList()
        start()
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithText("Your environment has no screen to share right now.").isShown() }
        client.screens.offered = false
        rule.onNodeWithTag("screen-again").performClick()
        rule.waitUntil(10_000) { rule.waitForIdle(); rule.onNodeWithText("Your environment doesn't share its screen with this phone yet. Update MOSS on the environment.").isShown() }
        assertTrue(rule.onNodeWithContentDescription("Done").isShown())
    }

    // What the fingers send, as the page's own line says it

    /** What [touch] on the picture sent, in the order it came. */
    private fun sent(touch: androidx.compose.ui.test.TouchInjectionScope.() -> Unit): List<ScreenInput> {
        // Apart from the touch before it: no double click.
        rule.mainClock.advanceTimeBy(600); Thread.sleep(500)
        val before = watch.inputs.size
        rule.onNodeWithTag("screen-touches").performTouchInput(touch)
        rule.waitForIdle()
        return watch.inputs.drop(before)
    }

    private fun kinds(all: List<ScreenInput>) = all.map {
        when (it) {
            is ScreenInput.Down -> "down ${it.button} ${it.clicks}"
            is ScreenInput.Up -> "up ${it.button} ${it.clicks}"
            is ScreenInput.Move -> "move"
            is ScreenInput.Wheel -> if (it.dy > 0) "wheel up" else "wheel down"
            else -> "$it"
        }
    }.fold(listOf<String>()) { all2, k -> if (all2.lastOrNull() == k) all2 else all2 + k }

    private fun androidx.compose.ui.test.TouchInjectionScope.twoFingers(by: Offset) {
        down(0, center - Offset(60f, 0f)); down(1, center + Offset(60f, 0f))
        repeat(8) { updatePointerBy(0, by / 8f); updatePointerBy(1, by / 8f); move() }
        up(0); up(1)
    }

    @Test fun likeATrackpadTheFingersDoWhatTheLineSays() {
        open()
        rule.onNodeWithContentDescription("More").performClick()
        menu("screen-direct-touch")
        assertTrue(rule.onNodeWithText("Drag to move the pointer", substring = true).isShown())
        // It is the person's choice from now on: the next opening has it too.
        assertEquals(false, com.waifucave.moss.phone.ui.ScreenTouch.chosen(rule.activity))
        assertEquals(listOf("down left 1", "up left 1"), kinds(sent { down(center); up() }))
        assertEquals("two fingers' tap", listOf("down right 1", "up right 1"), kinds(sent { down(0, center - Offset(60f, 0f)); down(1, center + Offset(60f, 0f)); up(0); up(1) }))
        val drag = sent { down(center); repeat(10) { moveBy(Offset(20f, 10f)) }; up() }
        assertEquals("a drag moves the pointer", listOf("move"), kinds(drag))
        val k = 1440.0 / width
        (drag.last() as ScreenInput.Move).let { assertEquals(720 + 200 * k, it.x, 2.0); assertEquals(450 + 100 * k, it.y, 2.0) }
        assertEquals("hold, then drag, to drag", listOf("down left 1", "move", "up left 1"), kinds(sent { down(center); advanceEventTime(900); repeat(10) { moveBy(Offset(-20f, 0f)) }; up() }))
        assertEquals("two fingers down", listOf("wheel up"), kinds(sent { twoFingers(Offset(0f, 200f)) }))
        assertEquals("two fingers up", listOf("wheel down"), kinds(sent { twoFingers(Offset(0f, -200f)) }))
        assertEquals("a pinch sends nothing", emptyList<String>(), kinds(sent { pinch(center - Offset(40f, 0f), center - Offset(200f, 0f), center + Offset(40f, 0f), center + Offset(200f, 0f)) }))
        assertTrue(width > 1164)
    }

    private fun at(i: ScreenInput) = when (i) { is ScreenInput.Move -> i.x to i.y; is ScreenInput.Down -> i.x to i.y; is ScreenInput.Up -> i.x to i.y; else -> error("$i") }
    private fun near(x: Double, y: Double, i: ScreenInput) { assertEquals("$i", x, at(i).first, 3.0); assertEquals("$i", y, at(i).second, 3.0) }

    // The left edge, where the round menu is pulled out

    private val menuIsOut get() = rule.onNodeWithTag("screen-fan-search").isShown()

    /** A place on the picture that lies in the strip the menu is pulled out of too: how far from the picture's left side, in pixels. */
    private fun inTheStrip(): Float {
        val x = rule.onNodeWithTag("screen-fan-edge").fetchSemanticsNode().boundsInRoot.right - 6 * rule.density.density - rule.onNodeWithTag("screen-touches").fetchSemanticsNode().boundsInRoot.left
        assertTrue("$x", x > 0 && x < 26 * rule.density.density)
        return x
    }

    @Test fun atTheLeftEdgeTheComputerGetsEverythingButAPullToTheRight() {
        open()
        val x = inTheStrip(); val dp = rule.density.density; val k = 1440.0 / width
        val click = listOf("move", "down left 1", "up left 1")
        val tap = sent { down(Offset(x, 4 * dp)); up() }
        assertEquals("a tap at the Apple menu's place", click, kinds(tap)); near(x * k, 4 * dp * k, tap[1])
        assertFalse(menuIsOut)
        val two = sent { down(0, Offset(x, 40 * dp)); down(1, Offset(x, 90 * dp)); up(0); up(1) }
        assertEquals("two fingers' tap", listOf("move", "down right 1", "up right 1"), kinds(two)); near(x * k, 65 * dp * k, two[1])
        assertEquals("held in place", listOf("move", "down left 1", "move", "up left 1"), kinds(sent { down(Offset(x, 60 * dp)); advanceEventTime(900); up() }))
        // Down, and with a slant: a sidebar scrolls, a selection grows. The press is where the finger went down.
        for (way in listOf(Offset(0f, 12 * dp), Offset(6 * dp, 9 * dp))) {
            val drag = sent { down(Offset(x, 40 * dp)); repeat(10) { moveBy(way) }; up() }
            assertEquals("a drag down", listOf("move", "down left 1", "move", "up left 1"), kinds(drag))
            near(x * k, 40 * dp * k, drag[1]); near((x + 10 * way.x) * k, (40 * dp + 10 * way.y) * k, drag.last())
        }
        assertEquals("two fingers scroll", listOf("move", "wheel up"), kinds(sent {
            down(0, Offset(x, 40 * dp)); down(1, Offset(x, 90 * dp))
            repeat(8) { updatePointerBy(0, Offset(0f, 10 * dp)); updatePointerBy(1, Offset(0f, 10 * dp)); move() }
            up(0); up(1)
        }))
        assertFalse(menuIsOut)
        assertEquals("a pull sends nothing", emptyList<ScreenInput>(), sent { down(Offset(x, 60 * dp)); repeat(4) { moveBy(Offset(10 * dp, 0f)) }; up() })
        assertTrue("and opens the menu", menuIsOut)
        rule.onNodeWithTag("screen-fan-close").performClick()
        rule.waitForIdle()
        val fits = width
        assertEquals("a pinch is the phone's own", emptyList<ScreenInput>(), sent { pinch(Offset(x, 60 * dp), Offset(x, 20 * dp), Offset(x, 100 * dp), Offset(x, 180 * dp)) })
        assertTrue("$fits, then $width", width > fits * 2)
        assertFalse(menuIsOut)
    }

    @Test fun withThePointerTheLeftEdgeIsTheComputersToo() {
        com.waifucave.moss.phone.ui.ScreenTouch.choose(rule.activity, false)
        open()
        val x = inTheStrip(); val dp = rule.density.density
        assertEquals(listOf("down left 1", "up left 1"), kinds(sent { down(Offset(x, 4 * dp)); up() }))
        assertEquals(listOf("down right 1", "up right 1"), kinds(sent { down(0, Offset(x, 40 * dp)); down(1, Offset(x, 90 * dp)); up(0); up(1) }))
        assertEquals(listOf("move"), kinds(sent { down(Offset(x, 40 * dp)); repeat(10) { moveBy(Offset(0f, 12 * dp)) }; up() }))
        assertFalse(menuIsOut)
        assertEquals(emptyList<ScreenInput>(), sent { down(Offset(x, 60 * dp)); repeat(4) { moveBy(Offset(10 * dp, 0f)) }; up() })
        assertTrue(menuIsOut)
    }

    /** A tablet on its side: the picture begins at the edge itself, and the handle lies over it. */
    @Config(qualifiers = "w1280dp-h800dp-land-xhdpi")
    @Test fun overThePictureTheHandleTakesATapOnItselfAlone() {
        open()
        val dp = rule.density.density
        val picture = rule.onNodeWithTag("screen-picture").fetchSemanticsNode().boundsInRoot
        val middle = rule.onNodeWithTag("screen-touches").fetchSemanticsNode().size.height / 2f
        assertTrue("$picture", picture.left < 4 * dp && middle in picture.top..picture.bottom)
        assertEquals("beside the handle", listOf("move", "down left 1", "up left 1"), kinds(sent { down(Offset(24 * dp, middle)); up() }))
        assertEquals("under it", listOf("move", "down left 1", "up left 1"), kinds(sent { down(Offset(6 * dp, middle + 40 * dp)); up() }))
        val drag = sent { down(Offset(6 * dp, middle)); repeat(10) { moveBy(Offset(0f, 12 * dp)) }; up() }
        assertEquals("a drag down from the handle", listOf("move", "down left 1", "move", "up left 1"), kinds(drag))
        assertFalse(menuIsOut)
        assertEquals("the handle", emptyList<ScreenInput>(), sent { down(Offset(6 * dp, middle)); up() })
        assertTrue(menuIsOut)
    }

    /** TalkBack finds the edge as one button and presses it by its action. */
    @Test fun readOutTheEdgeIsOneButtonThatOpensTheMenu() {
        open()
        val edge = rule.onNodeWithContentDescription("Screen controls")
        edge.assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, androidx.compose.ui.semantics.Role.Button))
        edge.performSemanticsAction(SemanticsActions.OnClick)
        rule.waitForIdle()
        assertTrue(menuIsOut)
        assertTrue(watch.inputs.isEmpty())
    }

    @Test fun withDirectTouchTheyDoItWhereTheyAre() {
        open()
        assertTrue("on to begin with", rule.onNodeWithText("Tap to click, tap with two fingers to right-click, drag to drag. Drag with two fingers to scroll, pinch to zoom.").isShown())
        val tap = sent { val p = percentOffset(0.25f, 0.25f); down(p); up() }
        assertEquals(listOf("move", "down left 1", "up left 1"), kinds(tap)); near(360.0, 225.0, tap[1])
        val two = sent { val p = percentOffset(0.5f, 0.75f); down(0, p - Offset(60f, 0f)); down(1, p + Offset(60f, 0f)); up(0); up(1) }
        assertEquals(listOf("move", "down right 1", "up right 1"), kinds(two)); near(720.0, 675.0, two[1])
        val drag = sent { down(percentOffset(0.25f, 0.5f)); repeat(10) { moveBy(Offset(width / 20f, 0f)) }; up() }
        assertEquals(listOf("move", "down left 1", "move", "up left 1"), kinds(drag))
        near(360.0, 450.0, drag[1]); near(1080.0, 450.0, drag.last())
        val scroll = sent { twoFingers(Offset(0f, 200f)) }
        assertEquals("what is under the fingers scrolls", listOf("move", "wheel up"), kinds(scroll))
        assertEquals(720.0, at(scroll[0]).first, 3.0)
    }
}
