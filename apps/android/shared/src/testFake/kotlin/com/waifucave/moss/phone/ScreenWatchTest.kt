package com.waifucave.moss.phone

import android.view.KeyEvent
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeScreenSamples
import com.waifucave.moss.phone.client.FakeScreenWatch
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.ScreenSoundChange
import com.waifucave.moss.phone.ui.ScreenSounding
import com.waifucave.moss.phone.ui.heldAsShown
import com.waifucave.moss.phone.vm.ScreenDisplaysModel
import com.waifucave.moss.phone.vm.ScreenFanAct
import com.waifucave.moss.phone.ui.ScreenFanPull
import androidx.compose.ui.geometry.Offset
import com.waifucave.moss.phone.vm.ScreenWatchModel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** The video decoder stand-in: it answers each frame with the next of `results` (then `shown`). */
private class ScreenStubVideo(val results: MutableList<DecodeResult> = mutableListOf()) : TabVideoDecoder {
    val decoded = mutableListOf<Long>()
    var configured: Pair<Int, Int>? = null
    var resets = 0
    override fun configure(width: Int, height: Int) { configured = width to height }
    override fun attach(surface: android.view.Surface?) {}
    override suspend fun decode(annexB: ByteArray, key: Boolean, timestampUs: Long): DecodeResult {
        decoded.add(timestampUs)
        return if (results.isEmpty()) DecodeResult.shown else results.removeAt(0)
    }
    override fun reset() { resets += 1 }
    override fun release() {}
    /** What the phone says it can decode; and whether its decoder gave nothing for it all the same. */
    var can: List<String> = emptyList()
    override suspend fun names() = can
    override var gaveNothing = false
}

private val MAIN = FakeScreenSamples.displays[0]
/** The main display (1440 x 900 points) drawn 360 x 225 pixels: a pixel of the picture is four points of the display. */
private val SURFACE = Dim(360.0, 225.0)

private fun stillsScript(vararg stamps: Long): List<TabPiece> =
    listOf<TabPiece>(TabPiece.Config(TabVideoCodec.jpeg, 720, 450, "jpeg")) + stamps.map { TabPiece.Frame(true, it, byteArrayOf(1, 2, 3)) }

private fun pointerEvents(): List<ScreenCursorEvent> =
    listOf(ScreenCursorEvent.Shape("arrow", byteArrayOf(1), Pt.zero), ScreenCursorEvent.Cursor(720.0, 450.0, "arrow"))

private fun down(b: ScreenButton, x: Double, y: Double, clicks: Int = 1) = ScreenInput.Down(b, x, y, clicks)
private fun up(b: ScreenButton, x: Double, y: Double, clicks: Int = 1) = ScreenInput.Up(b, x, y, clicks)

/** A fake client sharing its screen with a scripted watch, and the model over it (a picture is `TabPicture(null)`, a cursor shape is 12 by 18 points). */
private class ScreenRig(scope: CoroutineScope, script: List<TabPiece> = stillsScript(1000, 2000), val video: ScreenStubVideo = ScreenStubVideo(), display: ComputerDisplay = MAIN, setup: FakeEngineClient.() -> Unit = {}) {
    val client = FakeEngineClient(Scenario.screenShare).also { it.screens.script = script; it.screens.cursor = pointerEvents(); it.setup() }
    var seconds = 0.0
    val model = ScreenWatchModel(display, client, video, { TabPicture(null) }, { CursorPicture(null, 12, 18) }, scope, { seconds })
    val watch: FakeScreenWatch get() = client.screens.watches.last()
}

/** The Android viewer of the computer's screen: the iPhone's `ScreenWatchTests`, in the same plain rows, against the fake client. */
@OptIn(ExperimentalCoroutinesApi::class)
class ScreenWatchTest {
    // The displays

    @Test fun theDisplaysAreListedMainFirst() = runTest {
        val client = FakeEngineClient(Scenario.screenShare)
        client.screens.displays = FakeScreenSamples.displays.reversed()
        val m = ScreenDisplaysModel(client)
        m.load()
        val s = m.state
        assertTrue("the displays are loaded, not $s", s is ScreenDisplaysModel.State.Loaded)
        val displays = (s as ScreenDisplaysModel.State.Loaded).displays
        assertEquals("the main display comes first", listOf(1L, 2L), displays.map { it.id })
        assertNull(m.words)
        // Listed between others, and with none marked: then the first is taken.
        fun display(id: Long, main: Boolean = false) = ComputerDisplay(id, width = 1920.0, height = 1080.0, main = main)
        client.screens.displays = listOf(display(7), display(3, main = true), display(9))
        m.load()
        assertEquals(listOf(3L, 7L, 9L), m.displays.map { it.id })
        client.screens.displays = listOf(display(7), display(3))
        m.load()
        assertEquals(listOf(7L, 3L), m.displays.map { it.id })
    }

    @Test fun aComputerWithNoScreenSaysWhy() = runTest {
        val m = ScreenDisplaysModel(FakeEngineClient(Scenario.idle))
        m.load()
        assertEquals(ScreenDisplaysModel.State.Empty("Your environment can't share its screen: screen control is not on this environment yet"), m.state)
        val bare = ScreenDisplaysModel(FakeEngineClient(Scenario.screenShare).also { it.screens.displays = emptyList() })
        bare.load()
        assertEquals("a list that is empty for no reason", ScreenDisplaysModel.State.Empty(ScreenDisplaysModel.noDisplayWords), bare.state)
    }

    @Test fun anOlderEngineSaysSoAndAnUnreachableComputerSaysThat() = runTest {
        val older = FakeEngineClient(Scenario.screenShare).also { it.screens.offered = false }
        val m = ScreenDisplaysModel(older)
        m.load()
        assertEquals(ScreenDisplaysModel.State.Failed(ScreenDisplaysModel.notOfferedWords), m.state)
        val down = FakeEngineClient(Scenario.screenShare).also { it.failNext = Exception("down") }
        val u = ScreenDisplaysModel(down)
        u.load()
        assertEquals(ScreenDisplaysModel.State.Failed("Your environment can't be reached right now."), u.state)
    }

    @Test fun aComputerThatSharesNothingRefusesAWatch() = runTest {
        val client = FakeEngineClient(Scenario.idle)
        try { client.watchScreen(1); fail("a watch was started on a computer that shares no screen") } catch (e: FakeEngineClient.Failure) {}
        try { client.watchScreen(99); fail("a watch of no display was started") } catch (e: FakeEngineClient.Failure) {}
    }

    // The live view

    @Test fun stillsAreShownAndEveryFrameIsAcknowledgedInOrder() = runTest {
        val r = ScreenRig(backgroundScope)
        assertEquals(ScreenWatchModel.State.Starting, r.model.state)
        r.model.start(); testScheduler.runCurrent()
        assertEquals(ScreenWatchModel.State.Live, r.model.state)
        assertEquals(2, r.model.framesShown)
        assertNotNull("the newest still is kept", r.model.picture)
        assertFalse(r.model.showsVideo)
        assertEquals(listOf(1000L, 2000L), r.watch.acked)
        assertTrue("a watch that can be driven can be controlled", r.model.canControl)
        r.model.stop()
        assertTrue("leaving the screen stops the watch", r.watch.stopped)
    }

    @Test fun aSlowRelayIsSaidAboveTheStillsAndADirectLinkSaysNothing() = runTest {
        val relayed = ScreenRig(backgroundScope) { screens.relayed = true }
        relayed.model.start(); testScheduler.runCurrent()
        assertTrue("a relayed watch says so", relayed.model.relayed)
        val plain = ScreenRig(backgroundScope)
        plain.model.start(); testScheduler.runCurrent()
        assertFalse("a direct watch says nothing", plain.model.relayed)
        assertEquals("the protocol's SCREEN_RELAY_NOTICE", "Less detail: the connection goes through a relay", ScreenWatchModel.relayWords)
    }

    @Test fun theEndIsSaidInPlainWords() = runTest {
        assertEquals("Your environment stopped sharing its screen.", ScreenWatchModel.words(TabEndReason.stopped, null))
        assertEquals("Your environment stopped sharing its screen.", ScreenWatchModel.words(TabEndReason.closed, null))
        assertEquals("Your environment couldn't keep sharing its screen.", ScreenWatchModel.words(TabEndReason.failed, null))
        assertEquals("The connection to your environment was lost.", ScreenWatchModel.words(TabEndReason.linkLost, null))
        assertEquals("Your environment sent something this phone couldn't show.", ScreenWatchModel.words(TabEndReason.broken, null))
        assertEquals("a message of a stopped screen is not added", "Your environment stopped sharing its screen.", ScreenWatchModel.words(TabEndReason.stopped, "x"))
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.watch.end(TabEndReason.failed, "the screen helper stopped"); testScheduler.runCurrent()
        assertEquals(
            ScreenWatchModel.State.Ended("Your environment couldn't keep sharing its screen. It said: the screen helper stopped"), r.model.state,
        )
        assertFalse("an ended watch takes no input", r.model.canControl)
        assertEquals("the last picture stays on screen", 2, r.model.framesShown)
    }

    @Test fun aLostLinkEndsTheWatchToo() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.watch.linkDrops(); testScheduler.runCurrent()
        assertEquals(ScreenWatchModel.State.Ended("The connection to your environment was lost."), r.model.state)
    }

    @Test fun aWatchThatCannotStartSaysSo() = runTest {
        val down = ScreenRig(backgroundScope) { failNext = Exception("down") }
        down.model.start(); testScheduler.runCurrent()
        assertEquals(ScreenWatchModel.State.Failed("This screen can't be watched right now."), down.model.state)
        val older = ScreenRig(backgroundScope) { screens.offered = false }
        older.model.start(); testScheduler.runCurrent()
        assertEquals(ScreenWatchModel.State.Failed(ScreenDisplaysModel.notOfferedWords), older.model.state)
    }

    @Test fun aScreenThatCanOnlyBeWatchedSaysSoAndSendsNothing() = runTest {
        val r = ScreenRig(backgroundScope) { screens.control = false }
        r.model.start(); testScheduler.runCurrent()
        assertFalse(r.model.canControl)
        assertEquals(ScreenWatchModel.watchOnlyWords, r.model.controlNote)
        r.model.handle(ScreenGesture.Tap(Pt(10.0, 10.0)), SURFACE)
        r.model.type("hello")
        assertFalse("a key goes to the system when the screen can't be driven", r.model.hardwareKey(true, KeyEvent.KEYCODE_A, 0))
        assertTrue("nothing was sent", r.watch.inputs.isEmpty())
    }

    @Test fun leavingTheScreenLetsGoOfWhatIsHeldThenStops() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.model.handle(ScreenGesture.Press(GesturePhase.began, Pt(10.0, 10.0), Pt.zero), SURFACE)
        assertTrue(r.model.hardwareKey(true, KeyEvent.KEYCODE_SHIFT_LEFT, KeyEvent.META_SHIFT_ON))
        assertEquals("the pointer went to the finger, the button and the key went down", 3, r.watch.inputs.size)
        r.model.stop()
        assertEquals(
            "the button is let go, then the key",
            listOf(up(ScreenButton.left, 40.0, 40.0), ScreenInput.KeyUp(56, listOf(ScreenModifier.shift))),
            r.watch.inputs.takeLast(2),
        )
        assertTrue("and only then the watch stops", r.watch.stopped)
    }

    @Test fun aCancelledTouchAndLostKeysLetGoWhileTheWatchGoesOn() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.model.handle(ScreenGesture.Press(GesturePhase.began, Pt(10.0, 10.0), Pt.zero), SURFACE)
        r.model.handle(ScreenGesture.Cancelled, SURFACE)
        assertEquals(listOf(ScreenInput.Move(40.0, 40.0), down(ScreenButton.left, 40.0, 40.0), up(ScreenButton.left, 40.0, 40.0)), r.watch.inputs)
        assertTrue(r.model.hardwareKey(true, KeyEvent.KEYCODE_A, 0))
        r.model.releaseHeld()
        assertEquals("the held key goes up", ScreenInput.KeyUp(0, emptyList()), r.watch.inputs.last())
        assertFalse("the watch goes on", r.watch.stopped)
    }

    @Test fun leavingWhileTheComputerIsStillAnsweringLeavesNoWatchBehind() = runTest {
        val r = ScreenRig(backgroundScope)
        r.client.screens.gateWatch()
        r.model.start(); testScheduler.runCurrent()
        assertTrue("no watch yet: the environment hasn't answered", r.client.screens.watches.isEmpty())
        r.model.stop(); testScheduler.runCurrent()
        r.client.screens.releaseWatch(); testScheduler.runCurrent()
        assertTrue("the late answer started nothing", r.client.screens.watches.isEmpty())
        assertEquals(ScreenWatchModel.State.Starting, r.model.state)
    }

    @Test fun aNoticeFromTheComputerIsShownThenReplacedByALaterOne() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        assertNull("no notice yet", r.model.computerNotice)
        r.watch.say(ScreenCursorEvent.Notice("Control needs Accessibility for MOSS Screen on that Mac."))
        testScheduler.runCurrent()
        assertEquals("Control needs Accessibility for MOSS Screen on that Mac.", r.model.computerNotice)
        r.watch.say(ScreenCursorEvent.Notice("Another sentence."))
        testScheduler.runCurrent()
        assertEquals("a later notice replaces it", "Another sentence.", r.model.computerNotice)
        r.watch.say(ScreenCursorEvent.Notice(""))
        testScheduler.runCurrent()
        assertNull("an empty notice clears it", r.model.computerNotice)
        r.watch.say(ScreenCursorEvent.Notice("Again."))
        testScheduler.runCurrent()
        r.watch.end(TabEndReason.stopped); testScheduler.runCurrent()
        assertNull("the end takes it away", r.model.computerNotice)
    }

    // The sound

    private class Ear(val changed: (ScreenSoundChange) -> Unit) : ScreenSounding {
        val packets = mutableListOf<ByteArray>()
        var closed = false
        override fun packet(opus: ByteArray) { packets.add(opus) }
        override fun close() { closed = true }
    }

    private val offers = ScreenCursorEvent.Session(ScreenSession(sound = true, clip = true, path = ScreenPath.direct))

    @Test fun theComputerIsHeardOnlyWhileThePersonWantsIt() = runTest {
        val r = ScreenRig(backgroundScope)
        val ears = mutableListOf<Ear>()
        r.model.makeSpeaker = { Ear(it).also { e -> ears.add(e) } }
        r.model.start(); testScheduler.runCurrent()
        assertFalse("nothing to hear until the environment says so", r.model.canHear)
        r.watch.say(offers); testScheduler.runCurrent()
        assertTrue(r.model.canHear)
        assertFalse("off at every opening", r.model.hears)
        r.watch.play(byteArrayOf(1)); testScheduler.runCurrent()
        assertTrue("the phone's sound isn't touched before the press", ears.isEmpty())
        r.model.turnSound(true)
        assertEquals(listOf(true), r.watch.sound)
        r.watch.play(byteArrayOf(2)); testScheduler.runCurrent()
        assertEquals(2.toByte(), ears[0].packets.single().single())
        r.model.turnSound(false)
        assertFalse(r.model.hears)
        assertTrue(ears[0].closed)
        r.model.turnSound(true)
        r.model.stop()
        assertTrue("leaving gives the phone's sound back", ears[1].closed)
        assertFalse(r.model.hears)
    }

    @Test fun aCallHoldsTheSoundAndHeadphonesTakenOffEndIt() = runTest {
        val r = ScreenRig(backgroundScope)
        val ears = mutableListOf<Ear>()
        r.model.makeSpeaker = { Ear(it).also { e -> ears.add(e) } }
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(offers); testScheduler.runCurrent()
        r.model.turnSound(true)
        ears[0].changed(ScreenSoundChange.held); testScheduler.runCurrent()
        assertEquals(listOf(true, false), r.watch.sound)
        assertTrue("it comes back after the call", r.model.hears)
        ears[0].changed(ScreenSoundChange.back); testScheduler.runCurrent()
        assertEquals(listOf(true, false, true), r.watch.sound)
        ears[0].changed(ScreenSoundChange.gone); testScheduler.runCurrent()
        assertFalse(r.model.hears)
        assertNull(r.model.said)
        r.model.turnSound(true)
        ears[0].changed(ScreenSoundChange.gone); testScheduler.runCurrent()
        assertTrue("a word about a sound that is over changes nothing in the next one", r.model.hears)
        ears[1].changed(ScreenSoundChange.refused); testScheduler.runCurrent()
        assertFalse(r.model.hears)
        assertEquals(ScreenWatchModel.noSoundWords, r.model.said)
    }

    @Test fun theSoundRestsWithTheAppAndGoesWhereTheComputerCannotSendIt() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.makeSpeaker = { Ear(it) }
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(offers); testScheduler.runCurrent()
        r.model.rest(); r.model.back()
        assertEquals("it was off, and stays off", emptyList<Boolean>(), r.watch.sound)
        r.model.turnSound(true)
        r.model.rest()
        assertFalse(r.model.hears)
        r.model.back()
        assertTrue(r.model.hears)
        r.watch.say(ScreenCursorEvent.Session(ScreenSession(clip = true))); testScheduler.runCurrent()
        assertFalse(r.model.canHear); assertFalse(r.model.hears)
        r.watch.say(offers); testScheduler.runCurrent()
        assertTrue("offered again", r.model.hears)
    }

    @Test fun oneAppIsHeardAloneAndNeverEverythingInItsPlace() = runTest {
        val r = ScreenRig(backgroundScope)
        val ears = mutableListOf<Ear>()
        r.model.makeSpeaker = { Ear(it).also { e -> ears.add(e) } }
        r.model.start(); testScheduler.runCurrent()
        val music = SoundingApp("com.example.music", "Music")
        fun says(from: ScreenSoundOffer?) { r.watch.say(ScreenCursorEvent.Session(ScreenSession(sound = true, soundFrom = from))); testScheduler.runCurrent() }
        says(ScreenSoundOffer(listOf(music)))
        r.model.chooseSound(ScreenSoundSource.App(music))
        assertTrue("choosing it is the press", r.model.hears)
        assertEquals(listOf("com.example.music"), r.watch.heard)
        assertEquals("Music", r.model.soundWords)
        ears[0].changed(ScreenSoundChange.held); testScheduler.runCurrent()
        ears[0].changed(ScreenSoundChange.back); testScheduler.runCurrent()
        r.model.rest(); r.model.back()
        assertEquals("a call, and the app away and back: the same one", List(3) { "com.example.music" }, r.watch.heard)
        says(ScreenSoundOffer(emptyList(), gone = true))
        assertTrue(r.model.soundGone)
        assertEquals("Music isn't open", r.model.soundWords)
        assertEquals(listOf(music), r.model.soundApps)
        r.model.chooseSound(ScreenSoundSource.Front)
        assertFalse(r.model.soundGone)
        assertEquals("front", r.watch.heard.last())
        // A computer that stops offering it (an older MOSS there now) sends nothing, and the choice comes back with the offer.
        says(null)
        assertFalse(r.model.hears)
        r.model.turnSound(true)
        assertFalse(r.model.hears)
        says(ScreenSoundOffer(listOf(music)))
        assertTrue(r.model.hears)
        assertEquals("front", r.watch.heard.last())
        assertFalse("everything was never asked for", r.watch.sound.contains(true))
        r.model.chooseSound(null)
        assertFalse(r.model.hears)
        r.model.chooseSound(ScreenSoundSource.All)
        assertEquals(true, r.watch.sound.last())
        r.model.stop()
    }

    @Test fun aComputerThatSendsOnlyEverythingOffersNoChoice() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.makeSpeaker = { Ear(it) }
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(ScreenCursorEvent.Session(ScreenSession(sound = true))); testScheduler.runCurrent()
        r.model.chooseSound(ScreenSoundSource.Front)
        assertFalse(r.model.canChooseSound || r.model.hears)
        r.model.turnSound(true)
        assertEquals(listOf(true), r.watch.sound)
        assertEquals(emptyList<String>(), r.watch.heard)
        r.model.stop()
    }

    @Test fun theSoundOfAnotherDisplayGoesOnAsItWas() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.makeSpeaker = { Ear(it) }
        r.model.wantsSound = true
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(offers); testScheduler.runCurrent()
        assertTrue(r.model.hears)
    }

    @Test fun aLittleSoundIsKeptInHandAndLateSoundIsLeftOut() {
        assertEquals(0.08, SoundInHand.before(0.0)!!, 0.0)
        assertEquals(0.0, SoundInHand.before(0.02)!!, 0.0)
        assertEquals(0.0, SoundInHand.before(0.35)!!, 0.0)
        assertNull(SoundInHand.before(0.36))
    }

    // Copy and paste

    @Test fun copyPressesTheComputersKeysAndWhatComesGoesOnThePhonesClipboard() = runTest {
        val r = ScreenRig(backgroundScope)
        val put = mutableListOf<ScreenClip>()
        var phoneSaysIt = false
        r.model.putOnClipboard = { put.add(it); phoneSaysIt }
        r.model.start(); testScheduler.runCurrent()
        r.model.copy()
        assertTrue("not offered yet", r.watch.inputs.isEmpty())
        r.watch.say(offers); testScheduler.runCurrent()
        assertEquals(1, r.watch.takesCopies)
        r.model.toggle(ScreenModifier.option)
        r.model.copy()
        val command = listOf(ScreenModifier.command)
        assertEquals("its own modifier, whatever is held for the next key", listOf(ScreenInput.KeyDown(8, command), ScreenInput.KeyUp(8, command)), r.watch.inputs)
        assertEquals(setOf(ScreenModifier.option), r.model.heldForNext)
        r.watch.say(ScreenCursorEvent.Copied(ScreenClip.Text("from there"))); testScheduler.runCurrent()
        assertEquals(listOf<ScreenClip>(ScreenClip.Text("from there")), put)
        assertEquals(ScreenWatchModel.copiedWords, r.model.said)
        testScheduler.advanceTimeBy(ScreenWatchModel.COPY_WAIT_MS + 1)
        assertNull("it came: nothing more is said", r.model.said)
        phoneSaysIt = true
        r.watch.say(ScreenCursorEvent.Copied(ScreenClip.Text("again"))); testScheduler.runCurrent()
        assertNull("the phone shows it by itself", r.model.said)
        r.model.copy()
        testScheduler.advanceTimeBy(ScreenWatchModel.COPY_WAIT_MS + 1)
        assertEquals(ScreenWatchModel.nothingCopiedWords, r.model.said)
        r.model.copy()
        r.watch.say(ScreenCursorEvent.Notice("Files aren't copied between the two screens.", brief = true)); testScheduler.runCurrent()
        testScheduler.advanceTimeBy(ScreenWatchModel.COPY_WAIT_MS + 1)
        assertEquals("the environment said why", "Files aren't copied between the two screens.", r.model.said)
        assertNull("about this moment, not about the watch", r.model.computerNotice)
        testScheduler.advanceTimeBy(2_000)
        assertNull("and it goes by itself", r.model.said)
    }

    @Test fun aPasteGoesBeforeItsKeysAndARefusedOneSendsNone() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(offers); testScheduler.runCurrent()
        r.watch.pasteRefusal = "Not pasted: that is more than 8 MB."
        r.model.paste(ScreenClip.Text("x"))
        assertEquals("Not pasted: that is more than 8 MB.", r.model.said)
        assertTrue(r.watch.inputs.isEmpty())
        r.watch.pasteRefusal = null
        r.model.paste(ScreenClip.Text("from here"))
        assertEquals(listOf<ScreenClip>(ScreenClip.Text("from here")), r.watch.pasted)
        val command = listOf(ScreenModifier.command)
        assertEquals(listOf(ScreenInput.KeyDown(9, command), ScreenInput.KeyUp(9, command)), r.watch.inputs)
        r.model.paste(null)
        assertEquals(ScreenWatchModel.nothingToPasteWords, r.model.said)
    }

    @Test fun aPullKeepsTheSameChoiceWhenMoreActionsArrive() {
        val early = ScreenFanAct.entries.filterNot { it == ScreenFanAct.copy || it == ScreenFanAct.paste }
        val start = Offset(4f, 400f)
        val point = Offset(115f, 318f)
        val first = ScreenFanPull().move(start, point, 800f, early)
        assertEquals(ScreenFanAct.windows, first.aim)
        val held = first.move(start, point, 800f, ScreenFanAct.entries)
        assertEquals(first.aim, held.aim)
        assertNull(held.move(start, start, 800f, ScreenFanAct.entries).released().dragging)
    }

    @Test fun theFanReachesEitherEndEvenWhenTheFingerReturnsToTheEdge() {
        for (y in listOf(0f, 400f, 800f)) {
            for ((dy, end) in listOf(-136f to ScreenFanAct.search, 136f to ScreenFanAct.screenshot)) {
                val start = Offset(4f, y)
                val out = ScreenFanPull().move(start, Offset(84f, y), 800f, ScreenFanAct.entries)
                val middle = checkNotNull(out.middle)
                assertTrue(middle in 165f..635f)
                val atEdge = out.move(start, Offset(12f, middle + dy), 800f, ScreenFanAct.entries)
                assertEquals(1f, atEdge.out)
                assertEquals(end, atEdge.aim)
                assertNull(atEdge.released().middle)
            }
        }
        val early = ScreenFanPull().move(Offset.Zero, Offset(40f, 1f), 390f, ScreenFanAct.entries).released()
        assertTrue(early.stays)
        assertEquals(1f, early.out)
    }

    @Test fun shortcutsGoToTheWatchedSystemAndIgnoreHeldKeys() = runTest {
        val cmd = listOf(ScreenModifier.command)
        val ctrl = listOf(ScreenModifier.control)
        for ((os, keys) in mapOf(
            "macos" to listOf(49 to cmd, 126 to ctrl, 6 to cmd),
            "windows" to listOf(1 to cmd, 48 to cmd, 6 to ctrl),
            "linux" to listOf(55 to emptyList(), 55 to emptyList(), 6 to ctrl),
        )) {
            val r = ScreenRig(backgroundScope, display = MAIN.copy(os = os))
            assertTrue(r.model.fanActions.isEmpty())
            r.model.start(); testScheduler.runCurrent()
            assertFalse(ScreenFanAct.paste in r.model.fanActions)
            r.watch.say(offers); testScheduler.runCurrent()
            assertTrue(ScreenFanAct.copy in r.model.fanActions)
            r.model.toggle(ScreenModifier.shift)
            for (action in listOf(ScreenFanAct.search, ScreenFanAct.windows, ScreenFanAct.undo)) r.model.shortcut(action)
            assertEquals(keys.flatMap { (code, flags) -> listOf(ScreenInput.KeyDown(code, flags), ScreenInput.KeyUp(code, flags)) }, r.watch.inputs)
            assertTrue(ScreenModifier.shift in r.model.heldForNext)
            r.watch.say(ScreenCursorEvent.Session(ScreenSession(locked = true))); testScheduler.runCurrent()
            assertEquals(listOf(ScreenFanAct.keyboard), r.model.fanActions)
            r.model.stop()
        }
    }

    @Test fun aWindowsOrLinuxComputerGetsItsOwnCopyAndPasteKeys() = runTest {
        val r = ScreenRig(backgroundScope, display = MAIN.copy(os = "linux"))
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(offers); testScheduler.runCurrent()
        r.model.copy(); r.model.paste(ScreenClip.Text("x"))
        val control = listOf(ScreenModifier.control)
        assertEquals(listOf(ScreenInput.KeyDown(114, control), ScreenInput.KeyUp(114, control), ScreenInput.KeyDown(9, control), ScreenInput.KeyUp(9, control)), r.watch.inputs)
    }

    // How it runs

    @Test fun theDelayIsFromAPressToTheFirstPictureTakenAfterIt() {
        val t = ScreenMeter(0.0)
        assertEquals(1L, t.pressed(1.0))
        assertNull("one at a time", t.pressed(1.1))
        t.drew(500, 0.004, 1.02)
        t.answered(9, 0)
        t.answered(1, 1_000)
        t.drew(900, 0.004, 1.04)
        t.drew(1_000, 0.004, 1.05)
        val (n, report) = t.count(2.0, 1920, 1080, ScreenSession(path = ScreenPath.direct), false)
        assertEquals(50.0, n.delayMs!!, 0.001)
        assertEquals(4.0, n.decodeMs!!, 0.001)
        assertEquals(1.5, n.fps, 0.0)
        assertFalse(report)
        val reports = (3..65).filter { t.count(it.toDouble(), 0, 0, null, false).second }
        assertEquals("the fifth second, then one in thirty", listOf(6, 31, 61), reports)
    }

    @Test fun theFiguresAreSaidInAFewWords() {
        fun n(fps: Double, delay: Double? = null, path: ScreenPath? = null, limit: ScreenLimit? = null) = ScreenNumbers(fps, 1, 1, delay, null, path, limit)
        assertEquals("31 pictures a second · 45 ms · Direct", n(30.6, 45.2, ScreenPath.direct).line)
        assertEquals("1 picture a second · Same network", n(1.0, null, ScreenPath.lan).line)
        assertEquals("2.5 pictures a second · 200 ms · Through a relay", n(2.54, 200.0, ScreenPath.relay, ScreenLimit.relay).line)
        assertEquals("Screen is still · Direct", n(0.0, null, ScreenPath.direct, ScreenLimit.quiet).line)
        assertNull(n(0.0, null, ScreenPath.direct, ScreenLimit.quiet).why)
        assertEquals("The connection is slow", n(12.0, null, ScreenPath.direct, ScreenLimit.link).why)
    }

    @Test fun aPressIsMarkedAndTheLastFiguresGoToTheLogs() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.model.press(ScreenKeys.Soft.escape)
        assertTrue("an older environment doesn't know the mark", r.watch.marks.isEmpty())
        r.watch.say(offers); testScheduler.runCurrent()
        r.model.press(ScreenKeys.Soft.escape)
        assertEquals(listOf(1L), r.watch.marks)
        testScheduler.advanceTimeBy(1_001)
        assertEquals(ScreenPath.direct, r.model.numbers?.path)
        assertEquals(720, r.model.numbers?.width)
        r.model.stop()
        assertEquals(1, r.watch.reports.size)
        assertNull(r.model.numbers)
    }

    @Test fun whatIsOnThatScreenIsSaidAndWhatCannotBeDoneFromHereComesWithTheDisplays() = runTest {
        assertEquals("Another user is on that screen.", ScreenSession(locked = true, otherUser = true).words)
        assertEquals("Locked. Type its password as you would there.", ScreenSession(locked = true).words)
        assertNull(ScreenSession(sound = true).words)
        val m = ScreenDisplaysModel(FakeEngineClient(Scenario.screenShare))
        m.load()
        assertEquals(FakeScreenSamples.away, m.away)
    }

    @Test fun aSharpPointerIsAsLargeAsAPlainOne() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.watch.say(ScreenCursorEvent.Shape("sharp", byteArrayOf(1), Pt(1.0, 2.0), 2.0))
        r.watch.say(ScreenCursorEvent.Cursor(1.0, 1.0, "sharp")); testScheduler.runCurrent()
        assertEquals(Dim(6.0, 9.0), r.model.cursorShape?.size)
    }

    @Test fun aRefusalsWordsAreShownAndAnEmptyOrInternalOneShowsTheGenericText() = runTest {
        val words = "Screen viewing isn't allowed on this Mac yet: allow Screen Recording for MOSS Screen in MOSS's Settings"
        val refused = ScreenRig(backgroundScope) { failNext = ScreenRefused(words) }
        refused.model.start(); testScheduler.runCurrent()
        assertEquals("the environment's sentence", ScreenWatchModel.State.Failed(words), refused.model.state)
        val empty = ScreenRig(backgroundScope) { failNext = ScreenRefused("") }
        empty.model.start(); testScheduler.runCurrent()
        assertEquals("an empty refusal", ScreenWatchModel.State.Failed(ScreenWatchModel.notWatchableWords), empty.model.state)
        assertEquals("an internal error has no sentence for a person", ScreenWatchModel.notWatchableWords, ScreenWatchModel.failureWords(Exception("internal")))
        val list = ScreenDisplaysModel(FakeEngineClient(Scenario.screenShare).also { it.failNext = ScreenRefused(words) })
        list.load()
        assertEquals("the list shows the sentence too", ScreenDisplaysModel.State.Failed(words), list.state)
        val blank = ScreenDisplaysModel(FakeEngineClient(Scenario.screenShare).also { it.failNext = ScreenRefused("") })
        blank.load()
        assertEquals(ScreenDisplaysModel.State.Failed("Your environment can't be reached right now."), blank.state)
    }

    @Test fun watchAgainStartsASecondWatch() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.watch.end(TabEndReason.stopped); testScheduler.runCurrent()
        r.model.retry(); testScheduler.runCurrent()
        assertEquals(2, r.client.screens.watches.size)
        assertEquals(ScreenWatchModel.State.Live, r.model.state)
        assertEquals(2, r.model.framesShown)
    }

    @Test fun resumingDropsTheDecoderAndAsksForAKeyframe() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.model.resume()
        assertEquals(1, r.video.resets)
        assertEquals(1, r.watch.keyframeRequests)
    }

    @Test fun videoGoesToTheDecoderAndALostFrameAsksForAKeyframe() = runTest {
        val script = listOf<TabPiece>(TabPiece.Config(TabVideoCodec.h264, 1440, 900, "avc1.42001f")) +
            listOf(TabPiece.Frame(true, 1, byteArrayOf(1))) + listOf<Long>(2, 3).map { TabPiece.Frame(false, it, byteArrayOf(1)) }
        val video = ScreenStubVideo(mutableListOf(DecodeResult.shown, DecodeResult.lost, DecodeResult.waiting))
        val r = ScreenRig(backgroundScope, script, video)
        r.model.start(); testScheduler.runCurrent()
        assertTrue(r.model.showsVideo)
        assertEquals(1440 to 900, video.configured)
        assertEquals(listOf(1L, 2L, 3L), video.decoded)
        assertEquals("shown, lost and waiting are each answered", listOf(1L, 2L, 3L), r.watch.acked)
        assertEquals(1, r.model.framesShown)
        assertEquals("only the lost frame asked", 1, r.watch.keyframeRequests)
    }

    private fun high(vararg stamps: Long) = listOf<TabPiece>(TabPiece.Config(TabVideoCodec.h264, 1440, 900, "avc1.640034")) + stamps.map { TabPiece.Frame(it == stamps.first(), it, byteArrayOf(1)) }

    @Test fun aPhoneWhoseDecoderTakesHighNamesItAndOneThatDoesNotNamesNothing() = runTest {
        val can = ScreenRig(backgroundScope, high(1, 2), ScreenStubVideo().also { it.can = listOf("h264-high") })
        can.model.start(); testScheduler.runCurrent()
        assertEquals(listOf(listOf("h264-high")), can.client.screens.named)
        assertEquals(2, can.model.framesShown)
        assertEquals(emptyList<List<String>>(), can.watch.named)
        val cannot = ScreenRig(backgroundScope)
        cannot.model.start(); testScheduler.runCurrent()
        assertEquals(listOf(emptyList<String>()), cannot.client.screens.named)
    }

    @Test fun whereTheDecoderGivesNothingForHighTheComputerIsAskedOnceWithoutItAndItIsNotNamedAgain() = runTest {
        val video = ScreenStubVideo(mutableListOf(DecodeResult.shown, DecodeResult.lost)).also { it.can = listOf("h264-high") }
        val r = ScreenRig(backgroundScope, high(1), video)
        r.model.start(); testScheduler.runCurrent()
        // Its decoder failed on the first picture; the next ones of the same stream are still on their way.
        video.gaveNothing = true
        r.watch.another = high(2, 3).drop(1)
        r.watch.bring(TabPiece.Frame(true, 4, byteArrayOf(1)))
        testScheduler.runCurrent()
        assertEquals("asked once, without it", listOf(emptyList<String>()), r.watch.named)
        assertEquals("every frame is answered", listOf(1L, 4L, 2L, 3L), r.watch.acked)
        assertEquals("what still came of it isn't decoded", listOf(1L, 4L), video.decoded)
        video.gaveNothing = false
        r.watch.bring(TabPiece.Config(TabVideoCodec.h264, 1440, 900, "avc1.420034")); r.watch.bring(TabPiece.Frame(true, 5, byteArrayOf(1)))
        testScheduler.runCurrent()
        assertEquals(listOf(1L, 4L, 5L), video.decoded)
        assertEquals(ScreenWatchModel.State.Live, r.model.state)
        assertFalse("the same watch goes on", r.watch.stopped)
        r.model.stop(); r.model.start(); testScheduler.runCurrent()
        assertEquals("not named again", listOf(listOf("h264-high"), emptyList()), r.client.screens.named)
    }

    @Test fun aLostDeltaJustAfterTheSurfaceOpensStillGetsANewKeyframe() = runTest {
        // ScreenHost.keyRequest honours only one request per half second. A surface asks when it opens,
        // then the codec takes that keyframe but loses the next input. Later deltas need a new keyframe.
        val incoming = Channel<TabPiece>(Channel.UNLIMITED)
        val requests = mutableListOf<Long>()
        val watch = object : ScreenWatching by FakeScreenWatch(emptyList()) {
            var acceptedAt = -500L
            override suspend fun nextPiece() = incoming.receive()
            override fun requestKeyframe() {
                val now = testScheduler.currentTime
                requests += now
                if (now - acceptedAt < 500) return
                acceptedAt = now
                incoming.trySend(TabPiece.Frame(true, now * 1000, byteArrayOf(1)))
            }
        }
        val client = object : EngineClient by FakeEngineClient() {
            override suspend fun watchScreen(display: Long, on: String?, codecs: List<String>) = watch
        }
        val decoder = object : TabVideoDecoder by ScreenStubVideo() {
            override suspend fun decode(annexB: ByteArray, key: Boolean, timestampUs: Long) = when {
                key -> DecodeResult.shown
                timestampUs == 33_000L -> DecodeResult.lost
                else -> DecodeResult.waiting
            }
        }
        val model = ScreenWatchModel(MAIN, client, video = decoder, scope = backgroundScope, clock = { testScheduler.currentTime / 1000.0 })
        incoming.trySend(TabPiece.Config(TabVideoCodec.h264, 1280, 800, "avc1.42001f"))
        model.start()
        testScheduler.runCurrent()
        model.resume()
        testScheduler.runCurrent()
        assertEquals(1, model.framesShown)
        repeat(30) {
            testScheduler.advanceTimeBy(33)
            incoming.trySend(TabPiece.Frame(false, testScheduler.currentTime * 1000, byteArrayOf(2)))
            testScheduler.runCurrent()
        }
        assertEquals("new keyframe within the same second, requests at $requests ms", 2, model.framesShown)
        assertEquals("one request for the surface and one for the loss", 2, requests.size)
        model.stop()
    }

    @Test fun aFreshKeyframeOrClosingTheWatchCancelsTheOutstandingNeed() = runTest {
        val config = TabPiece.Config(TabVideoCodec.h264, 1280, 800, "avc1.42001f")
        val key = TabPiece.Frame(true, 1, byteArrayOf(1))
        val r = ScreenRig(backgroundScope, listOf(config, key, key, key),
            ScreenStubVideo(mutableListOf(DecodeResult.lost, DecodeResult.lost, DecodeResult.shown)))
        r.model.start()
        testScheduler.runCurrent()
        testScheduler.advanceTimeBy(1000)
        assertEquals(1, r.model.framesShown)
        assertEquals(1, r.watch.keyframeRequests)
        r.seconds = 1.0
        r.model.resume()
        r.model.resume()
        r.model.stop()
        testScheduler.advanceTimeBy(1000)
        assertEquals(2, r.watch.keyframeRequests)
    }

    @Test fun aPhoneWithNoH264DecoderGetsPicturesAndVp8SaysSoAndIsLetGo() = runTest {
        val h264 = listOf<TabPiece>(TabPiece.Config(TabVideoCodec.h264, 1440, 900, "avc1.42001f"), TabPiece.Frame(true, 1, byteArrayOf(1)))
        val none = ScreenRig(backgroundScope, h264, ScreenStubVideo(mutableListOf(DecodeResult.unsupported))) { pictureScript = stillsScript(1000, 2000) }
        none.model.start(); testScheduler.runCurrent()
        assertEquals(1, none.client.pictureScreens)
        assertTrue("the video is let go", none.client.screens.watches.first().stopped)
        assertEquals(ScreenWatchModel.State.Live, none.model.state)
        assertTrue(none.model.pictures); assertFalse(none.model.showsVideo); assertTrue(none.model.canControl)
        val vp8 = ScreenRig(backgroundScope, listOf(TabPiece.Config(TabVideoCodec.vp8, 1440, 900, "vp8"), TabPiece.Frame(true, 1, byteArrayOf(1))))
        vp8.model.start(); testScheduler.runCurrent()
        assertEquals(ScreenWatchModel.State.Failed(ScreenWatchModel.noVideoWords), vp8.model.state)
        assertTrue(vp8.watch.stopped)
        assertEquals("no frame of it was shown", 0, vp8.model.framesShown)
    }

    // The cursor

    @Test fun theCursorIsDrawnFromItsShapeAtItsHotspotScaledToTheView() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        assertEquals(Pt(720.0, 450.0), r.model.cursor)
        // The arrow is 12 x 18 display points, its hotspot at the tip; a display point is a quarter of a pixel here.
        assertEquals(Place(180.0, 112.5, 3.0, 4.5), r.model.cursorFrame(SURFACE))
        r.watch.say(ScreenCursorEvent.Shape("iBeam", byteArrayOf(1), Pt(4.0, 8.0)))
        r.watch.say(ScreenCursorEvent.Cursor(100.0, 40.0, "iBeam"))
        testScheduler.runCurrent()
        assertEquals(Pt(100.0, 40.0), r.model.cursor)
        assertEquals(Place(24.0, 8.0, 3.0, 4.5), r.model.cursorFrame(SURFACE))
        assertEquals("the phone's pointer follows the environment's", Pt(100.0, 40.0), r.model.pointer.position)
    }

    @Test fun aCursorNamingAShapeNotSentYetIsNotDrawnUntilItArrives() = runTest {
        val r = ScreenRig(backgroundScope) { screens.cursor = listOf(ScreenCursorEvent.Cursor(10.0, 20.0, "late")) }
        r.model.start(); testScheduler.runCurrent()
        assertNull("no shape yet", r.model.cursorFrame(SURFACE))
        r.watch.say(ScreenCursorEvent.Shape("late", byteArrayOf(1), Pt(2.0, 2.0)))
        testScheduler.runCurrent()
        assertEquals(Place(2.0, 4.5, 3.0, 4.5), r.model.cursorFrame(SURFACE))
    }

    @Test fun theCursorFrameScalesThePictureAndItsHotspot() {
        val f = ScreenGeometry.cursorFrame(Pt(100.0, 50.0), Pt(4.0, 6.0), Dim(16.0, 24.0), Dim(720.0, 450.0), Dim(1440.0, 900.0))
        assertEquals(Place(48.0, 22.0, 8.0, 12.0), f)
        assertNull("a display with no size has no cursor", ScreenGeometry.cursorFrame(Pt.zero, Pt.zero, Dim(1.0, 1.0), Dim(10.0, 10.0), Dim(0.0, 0.0)))
    }

    // View points and display points

    @Test fun viewPointsMapToDisplayPointsAndBack() {
        val d = MAIN.size
        assertEquals(Pt(720.0, 450.0), ScreenGeometry.displayPoint(Pt(180.0, 112.5), SURFACE, d))
        assertEquals("a point off the picture is brought to the display's edge", Pt(0.0, 900.0), ScreenGeometry.displayPoint(Pt(-10.0, 500.0), SURFACE, d))
        assertNull("a surface with no size has no point", ScreenGeometry.displayPoint(Pt(1.0, 1.0), Dim(0.0, 0.0), d))
        assertEquals(Pt(180.0, 112.5), ScreenGeometry.surfacePoint(Pt(720.0, 450.0), SURFACE, d))
        assertEquals(4.0, ScreenGeometry.ratio(SURFACE, d), 0.0)
    }

    // Touches as input

    @Test fun trackpadModeMovesThePointerByTheFingerAndClicksWhereItIs() {
        val p = ScreenPointer(MAIN.size)
        val at = Pt(5.0, 5.0)
        assertEquals("the pointer starts in the middle", Pt(720.0, 450.0), p.position)
        assertEquals(listOf(down(ScreenButton.left, 720.0, 450.0), up(ScreenButton.left, 720.0, 450.0)), p.handle(ScreenGesture.Tap(at), SURFACE, 0.0))
        assertEquals(emptyList<ScreenInput>(), p.handle(ScreenGesture.Pan(GesturePhase.began, at, Pt.zero), SURFACE, 10.0))
        assertEquals(listOf<ScreenInput>(ScreenInput.Move(760.0, 470.0)), p.handle(ScreenGesture.Pan(GesturePhase.changed, at, Pt(10.0, 5.0)), SURFACE, 10.0))
        assertEquals("kept on the display", listOf<ScreenInput>(ScreenInput.Move(1440.0, 0.0)),
            p.handle(ScreenGesture.Pan(GesturePhase.changed, at, Pt(1000.0, -1000.0)), SURFACE, 10.0))
        assertEquals(emptyList<ScreenInput>(), p.handle(ScreenGesture.Pan(GesturePhase.ended, at, Pt.zero), SURFACE, 10.0))
        assertEquals("a two-finger tap is a right click", listOf(down(ScreenButton.right, 1440.0, 0.0), up(ScreenButton.right, 1440.0, 0.0)),
            p.handle(ScreenGesture.TwoFingerTap(at), SURFACE, 20.0))
        assertEquals("two fingers dragged down scroll the environment's view up: a positive wheel, in display points",
            listOf<ScreenInput>(ScreenInput.Wheel(0.0, 40.0)), p.handle(ScreenGesture.Scroll(at, 0.0, 10.0), SURFACE, 30.0))
        assertEquals(emptyList<ScreenInput>(), p.handle(ScreenGesture.Scroll(at, 0.0, 0.0), SURFACE, 30.0))
        // With direct touch what lies under the fingers scrolls: the pointer goes there as they begin, once.
        val d = ScreenPointer(Dim(1440.0, 900.0)).also { it.direct = true }
        val fingers = Pt(SURFACE.width / 4, SURFACE.height / 4)
        assertEquals(ScreenInput.Move(360.0, 225.0), d.handle(ScreenGesture.Scroll(fingers, 0.0, 10.0), SURFACE, 30.0).first())
        assertEquals(1, d.handle(ScreenGesture.Scroll(fingers, 0.0, 10.0), SURFACE, 30.1).size)
        // Held, then dragged: the button goes down, the pointer moves with it, and it comes up at the end.
        assertEquals(listOf(down(ScreenButton.left, 1440.0, 0.0)), p.handle(ScreenGesture.Press(GesturePhase.began, at, Pt.zero), SURFACE, 40.0))
        assertEquals(setOf(ScreenButton.left), p.held)
        assertEquals(listOf<ScreenInput>(ScreenInput.Move(1400.0, 40.0)), p.handle(ScreenGesture.Press(GesturePhase.changed, at, Pt(-10.0, 10.0)), SURFACE, 40.0))
        assertEquals(listOf(up(ScreenButton.left, 1400.0, 40.0)), p.handle(ScreenGesture.Press(GesturePhase.ended, at, Pt.zero), SURFACE, 40.0))
        assertTrue(p.held.isEmpty())
    }

    @Test fun twoQuickTapsAreADoubleClick() {
        val p = ScreenPointer(MAIN.size)
        val at = Pt(5.0, 5.0)
        fun click(now: Double, n: Int) =
            assertEquals("a click at $now", listOf(down(ScreenButton.left, 720.0, 450.0, n), up(ScreenButton.left, 720.0, 450.0, n)), p.handle(ScreenGesture.Tap(at), SURFACE, now))
        click(0.0, 1)
        click(0.2, 2)
        click(0.4, 3)
        click(5.0, 1)
    }

    @Test fun directTouchPutsThePointerWhereTheFingerIs() {
        val p = ScreenPointer(MAIN.size)
        p.direct = true
        assertEquals(listOf(ScreenInput.Move(360.0, 180.0), down(ScreenButton.left, 360.0, 180.0), up(ScreenButton.left, 360.0, 180.0)),
            p.handle(ScreenGesture.Tap(Pt(90.0, 45.0)), SURFACE, 0.0))
        assertEquals(listOf(ScreenInput.Move(0.0, 0.0), down(ScreenButton.left, 0.0, 0.0)), p.handle(ScreenGesture.Pan(GesturePhase.began, Pt.zero, Pt.zero), SURFACE, 10.0))
        assertEquals(listOf<ScreenInput>(ScreenInput.Move(1440.0, 900.0)), p.handle(ScreenGesture.Pan(GesturePhase.changed, Pt(360.0, 225.0), Pt.zero), SURFACE, 10.0))
        assertEquals(listOf(ScreenInput.Move(1440.0, 900.0), up(ScreenButton.left, 1440.0, 900.0)), p.handle(ScreenGesture.Pan(GesturePhase.ended, Pt(400.0, 300.0), Pt.zero), SURFACE, 10.0))
        assertEquals(listOf(ScreenInput.Move(720.0, 450.0), down(ScreenButton.right, 720.0, 450.0), up(ScreenButton.right, 720.0, 450.0)),
            p.handle(ScreenGesture.TwoFingerTap(Pt(180.0, 112.5)), SURFACE, 20.0))
    }

    @Test fun aCancelledTouchLetsGoOfEveryButtonHeld() {
        val p = ScreenPointer(MAIN.size)
        p.handle(ScreenGesture.Press(GesturePhase.began, Pt.zero, Pt.zero), SURFACE, 0.0)
        assertEquals(listOf(up(ScreenButton.left, 720.0, 450.0)), p.handle(ScreenGesture.Press(GesturePhase.cancelled, Pt.zero, Pt.zero), SURFACE, 0.0))
        assertTrue(p.held.isEmpty())
        val d = ScreenPointer(MAIN.size)
        d.direct = true
        d.handle(ScreenGesture.Pan(GesturePhase.began, Pt.zero, Pt.zero), SURFACE, 0.0)
        assertEquals(listOf(up(ScreenButton.left, 0.0, 0.0)), d.handle(ScreenGesture.Pan(GesturePhase.cancelled, Pt.zero, Pt.zero), SURFACE, 0.0))
        assertEquals("with nothing held, a cancel sends nothing", emptyList<ScreenInput>(), d.handle(ScreenGesture.Cancelled, SURFACE, 0.0))
    }

    @Test fun aMouseOrTrackpadPointerActsWhereItPoints() {
        val p = ScreenPointer(MAIN.size)
        assertEquals(listOf<ScreenInput>(ScreenInput.Move(720.0, 0.0)), p.handle(ScreenGesture.Hover(Pt(180.0, 0.0)), SURFACE, 0.0))
        assertEquals(listOf(ScreenInput.Move(720.0, 0.0), down(ScreenButton.right, 720.0, 0.0)), p.handle(ScreenGesture.PointerDown(Pt(180.0, 0.0), ScreenButton.right), SURFACE, 0.0))
        assertEquals(listOf(up(ScreenButton.right, 720.0, 0.0)), p.handle(ScreenGesture.Cancelled, SURFACE, 0.0))
        assertEquals("a button let go already isn't let go twice", listOf<ScreenInput>(ScreenInput.Move(720.0, 0.0)),
            p.handle(ScreenGesture.PointerUp(Pt(180.0, 0.0), ScreenButton.right), SURFACE, 0.0))
    }

    @Test fun aMouseWheelIsInNotchesAndATurnDownScrollsTheViewDown() {
        val p = ScreenPointer(MAIN.size)
        val at = Pt(5.0, 5.0)
        assertEquals("one notch down is a negative step of 40 pixels, however the picture is scaled", listOf<ScreenInput>(ScreenInput.Wheel(0.0, -40.0)),
            p.handle(ScreenGesture.Wheel(at, 0.0, 1.0), SURFACE, 0.0))
        assertEquals("two notches up", listOf<ScreenInput>(ScreenInput.Wheel(0.0, 80.0)), p.handle(ScreenGesture.Wheel(at, 0.0, -2.0), SURFACE, 0.0))
        assertEquals(emptyList<ScreenInput>(), p.handle(ScreenGesture.Wheel(at, 0.0, 0.0), SURFACE, 0.0))
    }

    @Test fun thePointerFollowsTheComputersCursorExceptDuringADrag() {
        val p = ScreenPointer(MAIN.size)
        p.follow(Pt(100.0, 200.0))
        assertEquals(Pt(100.0, 200.0), p.position)
        p.follow(Pt(-50.0, 2000.0))
        assertEquals("a pointer on another display is brought to this one's edge", Pt(0.0, 900.0), p.position)
        p.handle(ScreenGesture.Press(GesturePhase.began, Pt.zero, Pt.zero), SURFACE, 0.0)
        p.follow(Pt(5.0, 5.0))
        assertEquals("the environment's late reports don't pull a drag back", Pt(0.0, 900.0), p.position)
    }

    @Test fun theDirectTouchSwitchChangesWhatATapDoes() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        assertTrue("on to begin with", r.model.directTouch)
        r.model.handle(ScreenGesture.Tap(Pt(90.0, 45.0)), SURFACE)
        assertEquals("a tap moves the pointer to the finger first", ScreenInput.Move(360.0, 180.0), r.watch.inputs.first())
        r.model.useDirectTouch(false)
        r.seconds = 10.0
        r.model.handle(ScreenGesture.Tap(Pt(10.0, 10.0)), SURFACE)
        assertEquals("off, it clicks where the pointer is", listOf(down(ScreenButton.left, 360.0, 180.0), up(ScreenButton.left, 360.0, 180.0)), r.watch.inputs.takeLast(2))
    }

    // Keys

    @Test fun hardwareKeysMapFromAndroidKeyCodesToVirtualKeyCodes() {
        fun code(androidKey: Int, expected: Int, what: String) = assertEquals(what, expected, ScreenKeys.code(androidKey))
        code(KeyEvent.KEYCODE_A, 0, "A")
        code(KeyEvent.KEYCODE_Z, 6, "Z")
        code(KeyEvent.KEYCODE_1, 18, "1")
        code(KeyEvent.KEYCODE_0, 29, "0")
        code(KeyEvent.KEYCODE_ENTER, 36, "return")
        code(KeyEvent.KEYCODE_NUMPAD_ENTER, 76, "keypad enter")
        code(KeyEvent.KEYCODE_ESCAPE, 53, "escape")
        code(KeyEvent.KEYCODE_DEL, 51, "backspace is the environment's delete")
        code(KeyEvent.KEYCODE_FORWARD_DEL, 117, "forward delete")
        code(KeyEvent.KEYCODE_TAB, 48, "tab")
        code(KeyEvent.KEYCODE_SPACE, 49, "space")
        code(KeyEvent.KEYCODE_F1, 122, "F1")
        code(KeyEvent.KEYCODE_F12, 111, "F12")
        code(KeyEvent.KEYCODE_DPAD_LEFT, 123, "left")
        code(KeyEvent.KEYCODE_DPAD_RIGHT, 124, "right")
        code(KeyEvent.KEYCODE_DPAD_DOWN, 125, "down")
        code(KeyEvent.KEYCODE_DPAD_UP, 126, "up")
        code(KeyEvent.KEYCODE_MOVE_HOME, 115, "home")
        code(KeyEvent.KEYCODE_MOVE_END, 119, "end")
        code(KeyEvent.KEYCODE_PAGE_UP, 116, "page up")
        code(KeyEvent.KEYCODE_PAGE_DOWN, 121, "page down")
        code(KeyEvent.KEYCODE_SHIFT_LEFT, 56, "left shift")
        code(KeyEvent.KEYCODE_ALT_LEFT, 58, "left alt is option")
        code(KeyEvent.KEYCODE_CTRL_LEFT, 59, "left control")
        code(KeyEvent.KEYCODE_META_LEFT, 55, "left meta is command")
        code(KeyEvent.KEYCODE_META_RIGHT, 54, "right meta is command")
        code(KeyEvent.KEYCODE_MINUS, 27, "minus")
        code(KeyEvent.KEYCODE_SLASH, 44, "slash")
        code(KeyEvent.KEYCODE_NUMPAD_0, 82, "keypad 0")
        assertNull("Back goes to the system", ScreenKeys.code(KeyEvent.KEYCODE_BACK))
        assertNull("Home goes to the system", ScreenKeys.code(KeyEvent.KEYCODE_HOME))
        assertNull("volume goes to the system", ScreenKeys.code(KeyEvent.KEYCODE_VOLUME_UP))
        assertNull("a key with no code isn't sent", ScreenKeys.code(KeyEvent.KEYCODE_UNKNOWN))
    }

    @Test fun modifiersAreNamedInAFixedOrderAndCapsLockIsNone() {
        assertEquals(listOf(ScreenModifier.shift, ScreenModifier.command), ScreenKeys.flags(KeyEvent.META_META_ON or KeyEvent.META_SHIFT_ON))
        assertEquals(listOf(ScreenModifier.control, ScreenModifier.option), ScreenKeys.flags(KeyEvent.META_ALT_ON or KeyEvent.META_CTRL_ON))
        assertEquals("caps lock is not a modifier the environment takes", emptyList<ScreenModifier>(), ScreenKeys.flags(KeyEvent.META_CAPS_LOCK_ON))
        assertEquals(emptyList<ScreenModifier>(), ScreenKeys.flags(0))
        assertEquals(listOf(53, 48, 123, 126, 125, 124, 117, 115, 119, 116, 121, 122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111), ScreenKeys.Soft.entries.map { it.code })
    }

    @Test fun commandIsSentAsControlToAWindowsOrLinuxComputerAndAMacKeepsItsOwn() = runTest {
        assertEquals(listOf(ScreenModifier.control), ScreenKeys.flags(KeyEvent.META_META_ON, "windows"))
        assertEquals(listOf(ScreenModifier.shift, ScreenModifier.control), ScreenKeys.flags(KeyEvent.META_META_ON or KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON, "linux"))
        assertEquals(listOf(ScreenModifier.command), ScreenKeys.flags(KeyEvent.META_META_ON, "macos"))
        assertEquals(listOf(ScreenModifier.command), ScreenKeys.flags(KeyEvent.META_META_ON, null))
        assertEquals(59, ScreenKeys.code(KeyEvent.KEYCODE_META_LEFT, "windows"))
        assertEquals(62, ScreenKeys.code(KeyEvent.KEYCODE_META_RIGHT, "linux"))
        assertEquals(55, ScreenKeys.code(KeyEvent.KEYCODE_META_LEFT, "macos"))
        val r = ScreenRig(backgroundScope, display = MAIN.copy(os = "windows"))
        r.model.start(); testScheduler.runCurrent()
        assertTrue(r.model.hardwareKey(true, KeyEvent.KEYCODE_META_LEFT, KeyEvent.META_META_ON))
        assertTrue(r.model.hardwareKey(true, KeyEvent.KEYCODE_C, KeyEvent.META_META_ON))
        assertEquals(listOf<ScreenInput>(ScreenInput.KeyDown(59, listOf(ScreenModifier.control)), ScreenInput.KeyDown(8, listOf(ScreenModifier.control))), r.watch.inputs.takeLast(2))
    }

    @Test fun theSoftwareKeyboardSendsTextAndItsKeysAsKeys() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.model.type("hi")
        r.model.type("\n")
        r.model.type("\t")
        r.model.deleteBackward()
        r.model.press(ScreenKeys.Soft.escape)
        r.model.press(ScreenKeys.Soft.left)
        assertEquals(
            listOf(
                ScreenInput.Text("hi"),
                ScreenInput.KeyDown(36), ScreenInput.KeyUp(36),
                ScreenInput.KeyDown(48), ScreenInput.KeyUp(48),
                ScreenInput.KeyDown(51), ScreenInput.KeyUp(51),
                ScreenInput.KeyDown(53), ScreenInput.KeyUp(53),
                ScreenInput.KeyDown(123), ScreenInput.KeyUp(123),
            ),
            r.watch.inputs,
        )
    }

    @Test fun aLongPasteGoesInLinesOf1024UnitsAndNeverSplitsAPair() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        r.model.type("a".repeat(2050))
        assertEquals(listOf(1024, 1024, 2), r.watch.inputs.map { (it as ScreenInput.Text).text.length })
        r.watch.inputs.clear()
        r.model.type("a".repeat(1023) + "😀")
        assertEquals("the pair that would be cut goes whole in the next line", listOf(1023, 2), r.watch.inputs.map { (it as ScreenInput.Text).text.length })
    }

    @Test fun aModifierIsHeldForTheNextKeyAndItsOwnKeyGoesDownFirst() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        val command = listOf(ScreenModifier.command)
        r.model.toggle(ScreenModifier.command)
        assertEquals(setOf(ScreenModifier.command), r.model.heldForNext)
        r.model.type("c")
        assertEquals(listOf(ScreenInput.KeyDown(55, command), ScreenInput.KeyDown(8, command), ScreenInput.KeyUp(8, command), ScreenInput.KeyUp(55)), r.watch.inputs)
        assertEquals(emptySet<ScreenModifier>(), r.model.heldForNext)
        r.model.type("c")
        assertEquals(ScreenInput.Text("c"), r.watch.inputs.last())
        // Pressed again before a key: let go, and nothing was sent.
        val sent = r.watch.inputs.size
        r.model.toggle(ScreenModifier.option); r.model.toggle(ScreenModifier.option)
        r.model.press(ScreenKeys.Soft.left)
        assertEquals(listOf(ScreenInput.KeyDown(123), ScreenInput.KeyUp(123)), r.watch.inputs.drop(sent))
        // Two at once: in one order down, in the other up. A character that needs Shift has it.
        r.model.toggle(ScreenModifier.control); r.model.toggle(ScreenModifier.option)
        r.model.press(ScreenKeys.Soft.forwardDelete)
        assertEquals(listOf(58, 59, 117, -117, -59, -58), r.watch.inputs.takeLast(6).map { i -> if (i is ScreenInput.KeyDown) i.code else -(i as ScreenInput.KeyUp).code })
        r.model.toggle(ScreenModifier.command)
        r.model.type("?")
        assertTrue(ScreenInput.KeyDown(44, listOf(ScreenModifier.shift, ScreenModifier.command)) in r.watch.inputs)
    }

    @Test fun charactersAreOnTheirKeysAndEachComputersModifiersHaveItsNames() {
        assertEquals(0 to false, ScreenKeys.key('a'))
        assertEquals(6 to true, ScreenKeys.key('Z'))
        assertEquals(18 to false, ScreenKeys.key('1'))
        assertEquals(18 to true, ScreenKeys.key('!'))
        assertEquals(49 to false, ScreenKeys.key(' '))
        assertEquals(44 to false, ScreenKeys.key('/'))
        assertEquals(27 to true, ScreenKeys.key('_'))
        assertNull(ScreenKeys.key('ž'))
        assertEquals(listOf("⌘", "⌥", "⌃", "⇧"), ScreenKeys.modifiers(null).map { it.label })
        assertEquals(listOf("ctrl", "alt", "shift", "super"), ScreenKeys.modifiers("windows").map { it.label })
    }

    @Test fun thePointerIsNeverASpeckAndItsTipStaysWhereItPoints() {
        assertEquals(Place(177.0, 111.0, 9.0, 13.5), ScreenGeometry.cursorFrame(Pt(720.0, 450.0), Pt(4.0, 2.0), Dim(12.0, 18.0), SURFACE, Dim(1440.0, 900.0), 0.75))
    }

    // Larger, and moved

    private val display = Dim(1440.0, 900.0)

    @Test fun thePictureFitsAndTwoFingersMakeItLargerAroundThemselves() {
        val z = ScreenZoom().lay(Dim(360.0, 500.0), display)
        assertEquals(Dim(360.0, 225.0), z.size)
        assertEquals(Pt(0.0, 137.5), z.origin)
        assertFalse(z.isPart)
        // What is under the fingers stays there.
        val at = Pt(90.0, 250.0)
        val large = z.pinch(4.0, at, Pt.zero)
        assertEquals(1440.0, large.size.width, 0.01)
        assertEquals(0.25, (at.x - large.origin.x) / large.size.width, 0.001)
        assertEquals(0.5, (at.y - large.origin.y) / large.size.height, 0.001)
        // Never past its edges, never over six times, never smaller than it fits.
        assertEquals(Pt(0.0, 0.0), large.pinch(1.0, at, Pt(5000.0, 5000.0)).origin)
        assertEquals(6.0, large.pinch(100.0, at, Pt.zero).scale, 0.0)
        assertEquals(z, large.pinch(0.001, at, Pt.zero))
    }

    @Test fun aLargerPictureMovesWithThePointerAndTheKeyboardLeavesItsSize() {
        val z = ScreenZoom().lay(Dim(360.0, 500.0), display)
        assertEquals("it fits: nothing moves", z, z.follow(Pt(1440.0, 900.0), display, 80.0))
        val corner = z.pinch(4.0, Pt.zero, Pt.zero).follow(Pt(1440.0, 900.0), display, 80.0)
        assertEquals("the corner is seen", Pt(360.0 - 1440, 500.0 - 900), corner.origin)
        assertEquals("well inside: it stays", corner, corner.follow(Pt(1200.0, 700.0), display, 80.0))
        assertTrue(corner.follow(Pt(1100.0, 700.0), display, 80.0).origin.x > corner.origin.x)
        // On its side with the keyboard up the room is low: the picture keeps its size, and the pointer is brought into what is left.
        val side = ScreenZoom().lay(Dim(700.0, 390.0), display).lay(Dim(700.0, 150.0), display)
        assertEquals(390.0, side.size.height, 0.01)
        assertEquals(150.0 - 390, side.follow(Pt(720.0, 890.0), display, 80.0).origin.y, 0.01)
    }

    @Test fun onItsSideTheButtonsAreBesideThePictureWhereverThatCostsItNothing() {
        val mac = Dim(1440.0, 900.0); val hd = Dim(1920.0, 1080.0)
        // A long phone has room for them beside both, at the right whichever way it lies: its camera there is between them.
        val phone = Dim(915.0, 412.0)
        for (d in listOf(mac, hd)) {
            assertEquals(ScreenSide(beside = true, left = 30.0, right = 64.0), ScreenSide.of(phone, 30.0, 0.0, d))
            assertEquals(ScreenSide(beside = true, left = 0.0, right = 64.0), ScreenSide.of(phone, 0.0, 30.0, d))
        }
        // One whose camera is in the corner has them beside it.
        assertEquals(ScreenSide(beside = true, left = 0.0, right = 94.0, off = 30.0), ScreenSide.of(phone, 0.0, 30.0, mac, cutAtAnEnd = true))
        fun atAnEnd(vararg cuts: Place) = ScreenSide.cutAtAnEnd(cuts.toList(), phone, 126.0)
        assertFalse("in the middle", atAnEnd(Place(885.0, 176.0, 30.0, 60.0)))
        assertTrue("in the corner", atAnEnd(Place(885.0, 20.0, 30.0, 30.0)))
        assertFalse("at the other side", atAnEnd(Place(0.0, 20.0, 30.0, 30.0)))
        assertFalse(atAnEnd())
        // Where the screen fills the phone they lie over it.
        val small = Dim(667.0, 375.0)
        assertEquals(ScreenSide(beside = false, left = 0.0, right = 0.0), ScreenSide.of(small, 0.0, 0.0, hd))
        assertTrue(ScreenSide.of(small, 0.0, 0.0, mac).beside)
    }

    @Test fun aPageTurnedByItsButtonTurnsWithTheHandOnceThePhoneIsHeldThatWay() {
        // Shown a quarter turn to the left (ROTATION_90), the phone is held at 270 degrees.
        assertTrue(heldAsShown(270, 1)); assertTrue(heldAsShown(250, 1)); assertFalse(heldAsShown(0, 1)); assertFalse(heldAsShown(90, 1))
        assertTrue(heldAsShown(90, 3))
        assertTrue(heldAsShown(350, 0)); assertTrue(heldAsShown(10, 0)); assertFalse(heldAsShown(45, 0))
        assertFalse("lying flat it is held no way", heldAsShown(-1, 0))
    }

    @Test fun aTouchInTheRoomIsOneOnThePicture() {
        val z = ScreenZoom().lay(Dim(360.0, 500.0), display)
        assertEquals(ScreenGesture.Tap(Pt(180.0, 112.5)), z.onPicture(ScreenGesture.Tap(Pt(180.0, 250.0))))
        assertEquals(ScreenGesture.Tap(Pt(360.0, 225.0)), z.pinch(2.0, Pt(180.0, 250.0), Pt.zero).onPicture(ScreenGesture.Tap(Pt(180.0, 250.0))))
    }

    @Test fun aHardwareKeyGoesDownAndUpWithItsModifiersAndLostKeysLetGo() = runTest {
        val r = ScreenRig(backgroundScope)
        r.model.start(); testScheduler.runCurrent()
        assertTrue(r.model.hardwareKey(true, KeyEvent.KEYCODE_A, KeyEvent.META_SHIFT_ON or KeyEvent.META_META_ON))
        assertFalse("a key with no code goes to the system", r.model.hardwareKey(true, KeyEvent.KEYCODE_BACK, 0))
        assertEquals(listOf<ScreenInput>(ScreenInput.KeyDown(0, listOf(ScreenModifier.shift, ScreenModifier.command))), r.watch.inputs)
        r.model.cancelKeys()
        assertEquals(ScreenInput.KeyUp(0, listOf(ScreenModifier.shift, ScreenModifier.command)), r.watch.inputs.last())
        val before = r.watch.inputs.size
        r.model.cancelKeys()
        assertEquals("with nothing held, a cancel sends nothing", before, r.watch.inputs.size)
        assertTrue(r.model.hardwareKey(true, KeyEvent.KEYCODE_ENTER, 0))
        assertTrue(r.model.hardwareKey(false, KeyEvent.KEYCODE_ENTER, 0))
        assertEquals(listOf<ScreenInput>(ScreenInput.KeyDown(36), ScreenInput.KeyUp(36)), r.watch.inputs.takeLast(2))
    }

    // The wire

    @Test fun eachInputIsTheProtocolsJsonObject() {
        assertEquals("""{"kind":"move","x":1.5,"y":2}""", ScreenInput.Move(1.5, 2.0).json)
        assertEquals("""{"button":"right","clicks":2,"kind":"down","x":3,"y":4}""", ScreenInput.Down(ScreenButton.right, 3.0, 4.0, 2).json)
        assertEquals("""{"button":"left","clicks":1,"kind":"up","x":0,"y":900}""", ScreenInput.Up(ScreenButton.left, 0.0, 900.0, 1).json)
        assertEquals("""{"dx":0,"dy":-40,"kind":"wheel"}""", ScreenInput.Wheel(0.0, -40.0).json)
        assertEquals("""{"code":36,"flags":["shift","command"],"kind":"keyDown"}""", ScreenInput.KeyDown(36, listOf(ScreenModifier.shift, ScreenModifier.command)).json)
        assertEquals("no flags, no field", """{"code":36,"kind":"keyUp"}""", ScreenInput.KeyUp(36).json)
        assertEquals("""{"kind":"text","text":"héllo \"x\" \\ \u0001\n"}""", ScreenInput.Text("héllo \"x\" \\ \u0001\n").json)
        assertFalse("one line: a newline in the text is escaped", ScreenInput.Text("a\nb").json.contains("\n"))
    }
}
