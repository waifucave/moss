package com.waifucave.moss.phone

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeTabWatch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.TabWatchModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** The video decoder stand-in: it answers each frame with the next of `results` (then `shown`) and keeps what it was asked. */
private class StubVideo(val results: MutableList<DecodeResult> = mutableListOf()) : TabVideoDecoder {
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
}

private fun jpegConfig() = TabPiece.Config(TabVideoCodec.jpeg, 640, 400, "jpeg")
private fun frames(key: Boolean, vararg stamps: Long): List<TabPiece> = stamps.map { TabPiece.Frame(key, it, byteArrayOf(1, 2, 3)) }
private fun jpegScript(vararg stamps: Long): List<TabPiece> = listOf<TabPiece>(jpegConfig()) + frames(true, *stamps)

/** A fake client in the browser scenario with a scripted watch, and the model over it (pictures are not decoded: each frame is `TabPicture(null)`). */
private class Rig(scope: CoroutineScope, script: List<TabPiece>, val video: StubVideo = StubVideo(), setup: FakeEngineClient.() -> Unit = {}) {
    val client = FakeEngineClient(Scenario.browserTab).also { it.setTabScript(script); it.tabStill = { byteArrayOf(1) }; it.setup() }
    val model = TabWatchModel(SampleData.alphaTab, client, video, { TabPicture(null) }, scope)
    val watch: FakeTabWatch get() = client.watches.last()
}

/** The Android viewer of a tab on the computer: the iPhone's `TabWatchTests`, in the same plain rows, against the fake client. */
class TabWatchTest {
    private val surface = Size(320f, 200f)   // half the tab's 640 by 400: every point scales by two

    // The tabs on offer

    @Test fun theFakeOffersAlphasTabOnlyInTheBrowserScenario() = runTest {
        assertEquals(emptyList<ViewableTab>(), FakeEngineClient(Scenario.idle).watchableTabs())
        assertEquals(listOf(SampleData.alphaTab), FakeEngineClient(Scenario.browserTab).watchableTabs())
    }

    @Test fun aBotsConversationFindsItsOwnTab() = runTest {
        val client = FakeEngineClient(Scenario.browserTab)
        val alpha = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        alpha.refreshBrowser()
        assertEquals(SampleData.alphaTab, alpha.browserTab)
        val luna = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[1]), client)
        luna.refreshBrowser()
        assertNull(luna.browserTab)
    }

    @Test fun aSessionDoesNotShowABotsTab() = runTest {
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions[0]), FakeEngineClient(Scenario.browserTab))
        m.refreshBrowser()
        assertNull(m.browserTab)
    }

    @Test fun aComputerThatOffersNoWatchingShowsNoBrowser() = runTest {
        val client = FakeEngineClient(Scenario.browserTab)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        m.refreshBrowser()
        assertNotNull(m.browserTab)
        client.setOffersWatching(false)
        m.refreshBrowser()
        assertNull(m.browserTab)
        assertNull(m.watchModel())
    }

    @Test fun aTurnStartingOrEndingReadsTheTabsAgain() = runTest {
        val client = FakeEngineClient(Scenario.browserTab)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        val before = client.watchableCalls
        m.apply(EngineEvent.StatusLine("s_alpha", "Alpha is working"))
        assertEquals(before + 1, client.watchableCalls)
        m.apply(EngineEvent.StatusLine("s_alpha", "Alpha is still working"))   // the same turn: nothing to read again
        assertEquals(before + 1, client.watchableCalls)
        m.apply(EngineEvent.StatusLine("s_alpha", null))
        assertEquals(before + 2, client.watchableCalls)
    }

    @Test fun aTabIsNamedByItsTitleThenItsHost() {
        val tab = SampleData.alphaTab
        assertEquals("Quarterly report", tab.name)
        assertEquals("example.com", tab.copy(title = "").name)
        assertEquals("Browser tab", tab.copy(title = "", url = "").name)
    }

    // Watching: pictures, and no stream

    @Test fun openingTheViewShowsTheNewestPictureAndStartsNoStream() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        assertEquals(TabWatchModel.State.Starting, r.model.state)
        r.model.start(); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        assertNotNull(r.model.picture)
        assertTrue(r.model.canTakeOver)
        testScheduler.advanceTimeBy(3_100)
        // Once a second, and the one that is here isn't sent again.
        assertEquals(listOf(null, 1L, 1L, 1L), r.client.pictureAsks)
        assertTrue("nothing is streamed for a tab that is only watched", r.client.watches.isEmpty())
    }

    @Test fun aNewPictureOfTheAgentsArrivesInTheView() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        val first = r.model.picture
        r.client.setTabPicture(byteArrayOf(2))
        testScheduler.advanceTimeBy(1_100)
        assertNotSame(first, r.model.picture)
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        // Left, nothing is asked for any more.
        r.model.stop()
        val asks = r.client.pictureAsks.size
        testScheduler.advanceTimeBy(5_000)
        assertEquals(asks, r.client.pictureAsks.size)
        assertTrue(r.client.watches.isEmpty())
    }

    @Test fun aTabWithNoPictureYetCanBeTakenOverAndShowsItsFirstWhenItComes() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000)) { setTabPicture(null) }
        r.model.start(); testScheduler.runCurrent()
        assertFalse(r.model.seen)
        assertTrue(r.model.canTakeOver)
        r.client.setTabPicture(byteArrayOf(2))
        testScheduler.advanceTimeBy(1_100)
        assertTrue(r.model.seen)
    }

    @Test fun aPageWithNoPictureYetIsLoadingAndTheOneBeforeIsNotShownForIt() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        assertTrue(r.model.seen); assertFalse(r.model.loading)
        r.client.setTabPicture(null)
        testScheduler.advanceTimeBy(1_100)
        assertTrue(r.model.loading); assertFalse(r.model.seen); assertTrue(r.model.canTakeOver)
        r.client.setTabPicture(byteArrayOf(2))
        testScheduler.advanceTimeBy(1_100)
        assertTrue(r.model.seen); assertFalse(r.model.loading)
    }

    @Test fun theAppAwayFromTheFrontAsksForNothing() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        r.model.inFront(false)
        testScheduler.advanceTimeBy(5_000)
        assertEquals(1, r.client.pictureAsks.size)
        r.model.inFront(true)
        testScheduler.advanceTimeBy(1_100)
        assertTrue(r.client.pictureAsks.size > 1)
    }

    @Test fun aClosedTabEndsTheViewAndOneOutOfReachComesBackByItself() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        r.client.tabProblem = Exception("unreachable")
        testScheduler.advanceTimeBy(1_100)
        assertEquals(TabWatchModel.State.Ended("The connection to your environment was lost."), r.model.state)
        assertNotNull("what was seen stays", r.model.picture)
        r.client.tabProblem = null
        testScheduler.advanceTimeBy(4_100)
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        r.client.tabProblem = TabGone()
        testScheduler.advanceTimeBy(1_100)
        assertEquals(TabWatchModel.State.Ended("The tab was closed."), r.model.state)
        assertFalse(r.model.canTakeOver)
    }

    @Test fun anOlderEnvironmentsTabIsStreamedAsBefore() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000)) { offersPictures = false }
        r.model.start(); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Live, r.model.state)
        assertEquals(1, r.model.framesShown)
        r.model.takeOver()
        assertTrue(r.model.held)
        r.model.giveBack(); testScheduler.runCurrent()
        assertEquals(listOf(1, 1, 1), listOf(r.client.watches.size, r.watch.takes, r.watch.giveBacks))
        assertFalse("it goes on showing the tab", r.watch.stopped)
        assertTrue(r.model.canTakeOver)
        r.model.stop()
        assertTrue(r.watch.stopped)
    }

    // The stream, once the tab is taken over

    private suspend fun kotlinx.coroutines.test.TestScope.taken(r: Rig): Rig {
        r.model.start(); testScheduler.runCurrent()
        r.model.takeOver(); testScheduler.runCurrent()
        return r
    }

    @Test fun theStreamShowsEachFrameAndAnswersIt() = runTest {
        val r = taken(Rig(backgroundScope, jpegScript(1000, 2000)))
        assertEquals(TabWatchModel.State.Live, r.model.state)
        assertEquals(2, r.model.framesShown)
        assertEquals(listOf(1000L, 2000L), r.watch.acked)
        assertNotNull(r.model.picture)
        assertFalse(r.model.showsVideo)
        assertEquals(Size(640f, 400f), r.model.size)
        // While it is live, no single picture is asked for.
        testScheduler.advanceTimeBy(5_000)
        assertEquals(1, r.client.pictureAsks.size)
        assertEquals(1, r.client.watches.size)
    }

    @Test fun aWatchOverASlowRelayIsToldSo() = runTest {
        val plain = taken(Rig(backgroundScope, jpegScript(1000)))
        assertFalse(plain.model.relayed)
        val relayed = taken(Rig(backgroundScope, jpegScript(1000)) { setRelayed(true) })
        assertTrue(relayed.model.relayed)
        assertEquals("Connected through a slow relay: video is not available", TabWatchModel.relayWords)
    }

    @Test fun videoGoesToTheDecoderAndALostFrameAsksForAKeyframe() = runTest {
        val script = listOf<TabPiece>(TabPiece.Config(TabVideoCodec.h264, 800, 500, "avc1.42001f")) + frames(true, 1) + frames(false, 2, 3)
        val video = StubVideo(mutableListOf(DecodeResult.shown, DecodeResult.lost, DecodeResult.waiting))
        val r = taken(Rig(backgroundScope, script, video))
        assertTrue(r.model.showsVideo)
        assertEquals(800 to 500, video.configured)
        assertEquals(Size(800f, 500f), r.model.size)
        assertEquals(listOf(1L, 2L, 3L), video.decoded)
        assertEquals(listOf(1L, 2L, 3L), r.watch.acked)      // shown, lost and waiting are each answered
        assertEquals(1, r.model.framesShown)
        assertEquals(1, r.watch.keyframeRequests)              // only the lost one asked; the one waiting for a keyframe did not
        assertEquals(TabWatchModel.State.Live, r.model.state)
    }

    @Test fun aPhoneWithNoH264DecoderGetsPicturesInstead() = runTest {
        val script = listOf<TabPiece>(TabPiece.Config(TabVideoCodec.h264, 800, 500, "avc1.42001f")) + frames(true, 1)
        val r = taken(Rig(backgroundScope, script, StubVideo(mutableListOf(DecodeResult.unsupported))) { pictureScript = jpegScript(1000, 2000, 3000) })
        assertEquals(1, r.client.pictureWatches)
        assertTrue("the video is let go", r.client.watches.first().stopped)
        assertEquals(TabWatchModel.State.Live, r.model.state)
        assertTrue(r.model.pictures); assertFalse(r.model.showsVideo)
        assertEquals(3, r.model.framesShown)
        assertFalse(r.watch.stopped)
        assertTrue("the tab is held through the pictures' stream", r.model.held && r.watch.held && !r.client.watches.first().held)
    }

    @Test fun anOlderMossThatSendsVp8IsNamedWithAWayOn() = runTest {
        val r = Rig(backgroundScope, listOf(TabPiece.Config(TabVideoCodec.vp8, 640, 400, "vp8")) + frames(true, 1))
        taken(r)
        assertEquals("Update MOSS on ${SampleData.alphaTab.computer} to watch this here.", r.model.controlNote)
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        assertFalse(r.model.held)
        assertTrue(r.watch.stopped)
        assertEquals(0, r.model.framesShown)
    }

    @Test fun aWatchThatCannotStartSaysSo() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000)) { tabProblem = Exception("no") }
        r.model.start(); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Failed("This tab can't be watched right now."), r.model.state)
    }

    @Test fun theTabClosingEndsTheWatchInPlainWords() = runTest {
        val r = taken(Rig(backgroundScope, jpegScript(1000)))
        r.watch.end(TabEndReason.closed); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Ended("The tab was closed."), r.model.state)
        assertFalse(r.model.held)
        assertTrue(r.model.seen)   // the last picture stays on screen
    }

    @Test fun aStreamThatIsLostIsPicturesAgainAndSaysWhy() = runTest {
        val r = taken(Rig(backgroundScope, jpegScript(1000)))
        r.watch.linkDrops(); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        assertFalse(r.model.held)
        assertEquals("The connection to your environment was lost.", r.model.controlNote)
    }

    @Test fun everyEndHasItsOwnWords() {
        val said = TabEndReason.entries.map { TabWatchModel.words(it) }
        assertEquals(TabEndReason.entries.size, said.toSet().size)
        assertTrue(said.all { it.isNotBlank() })
    }

    @Test fun watchAgainLooksAtTheTabAgain() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000)) { tabProblem = TabGone() }
        r.model.start(); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Ended("The tab was closed."), r.model.state)
        r.client.tabProblem = null
        r.model.retry(); testScheduler.runCurrent()
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        assertTrue(r.model.seen)
    }

    @Test fun resumingDropsTheDecoderAndAsksForAKeyframe() = runTest {
        val r = held()
        r.model.resume()
        assertEquals(1, r.video.resets)
        assertEquals(1, r.watch.keyframeRequests)
    }

    // Taking over and giving back

    private suspend fun kotlinx.coroutines.test.TestScope.held(): Rig = taken(Rig(backgroundScope, jpegScript(1000)))

    @Test fun takingOverHoldsTheTab() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        assertTrue(r.model.canTakeOver)
        r.model.takeOver()
        assertTrue(r.model.held)
        assertEquals(TabWatchModel.State.Live, r.model.state)
        assertEquals(1, r.watch.takes)
        assertFalse(r.model.canTakeOver)
    }

    @Test fun aTakeOverTheComputerRefusesIsSaidPlainly() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000)) { setTakeRefused(true) }
        r.model.start(); testScheduler.runCurrent()
        r.model.takeOver()
        assertFalse(r.model.held)
        assertEquals("This tab can't be taken over right now.", r.model.controlNote)
        assertTrue(r.model.canTakeOver)   // it can be tried again
        assertTrue("nothing is streamed for nobody", r.watch.stopped)
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
    }

    @Test fun nothingCanBeTakenBeforeTheTabIsShown() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        assertFalse(r.model.canTakeOver)
        r.model.takeOver()
        assertFalse(r.model.held)
        assertTrue(r.client.watches.isEmpty())
    }

    @Test fun givingBackLetsTheBotGoOn() = runTest {
        val r = held()
        r.model.giveBack()
        assertFalse(r.model.held)
        assertEquals(1, r.watch.giveBacks)
        assertFalse(r.watch.held)
        assertTrue(r.model.canTakeOver)
        // Nothing is streamed any more; what was live stays until the newest picture is here, whatever its number.
        assertTrue(r.watch.stopped)
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
        val live = r.model.picture
        testScheduler.advanceTimeBy(1_100)
        assertEquals(listOf(null, null), r.client.pictureAsks)
        assertNotSame(live, r.model.picture)
        // Taken again, it has a stream of its own.
        r.model.takeOver()
        assertTrue(r.model.held); assertEquals(2, r.client.watches.size)
    }

    @Test fun touchesAndTypingAreRefusedWhileTheTabIsNotHeld() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        r.model.handle(TabGesture.Tap(Offset(10f, 10f)), surface)
        r.model.type("hello")
        r.model.pressReturn()
        r.model.pressBackspace()
        assertTrue(r.client.watches.isEmpty())
        r.model.takeOver()
        assertEquals(emptyList<TabInput>(), r.watch.inputs)
    }

    // Input

    @Test fun aTapIsAPressAndAReleaseAtThePagePoint() = runTest {
        val r = held()
        r.model.handle(TabGesture.Tap(Offset(160f, 100f)), surface)
        assertEquals(
            listOf(TabInput.Mouse(TabInput.MouseAction.down, 320.0, 200.0, 1), TabInput.Mouse(TabInput.MouseAction.up, 320.0, 200.0, 1)),
            r.watch.inputs,
        )
    }

    @Test fun aPointOutsideThePictureIsKeptInsideThePage() = runTest {
        val r = held()
        r.model.handle(TabGesture.Tap(Offset(400f, -10f)), surface)
        assertEquals(TabInput.Mouse(TabInput.MouseAction.down, 640.0, 0.0, 1), r.watch.inputs.first())
    }

    @Test fun viewPointsMapToPagePointsByTheStreamsSize() = runTest {
        val r = held()
        assertEquals(0.0 to 0.0, r.model.tabPoint(Offset(0f, 0f), surface))
        assertEquals(640.0 to 400.0, r.model.tabPoint(Offset(320f, 200f), surface))
        assertEquals(160.0 to 100.0, r.model.tabPoint(Offset(80f, 50f), surface))
        // A surface of another size maps by its own: the same relative point is the same page point.
        assertEquals(320.0 to 200.0, r.model.tabPoint(Offset(500f, 250f), Size(1000f, 500f)))
        assertNull(r.model.tabPoint(Offset(1f, 1f), Size(0f, 0f)))
    }

    @Test fun aDragIsMovesBetweenAPressAndARelease() = runTest {
        val r = held()
        r.model.handle(TabGesture.DragBegan(Offset(80f, 50f)), surface)
        r.model.handle(TabGesture.DragMoved(Offset(160f, 100f)), surface)
        r.model.handle(TabGesture.DragEnded(Offset(320f, 200f)), surface)
        assertEquals(
            listOf(
                TabInput.Mouse(TabInput.MouseAction.move, 160.0, 100.0, null), TabInput.Mouse(TabInput.MouseAction.down, 160.0, 100.0, 1),
                TabInput.Mouse(TabInput.MouseAction.move, 320.0, 200.0, null),
                TabInput.Mouse(TabInput.MouseAction.move, 640.0, 400.0, null), TabInput.Mouse(TabInput.MouseAction.up, 640.0, 400.0, 1),
            ),
            r.watch.inputs,
        )
    }

    @Test fun aTwoFingerPanIsTheWheelInThePagesPixels() = runTest {
        val r = held()
        r.model.handle(TabGesture.Scroll(Offset(160f, 100f), dx = -10f, dy = -20f), surface)
        assertEquals(listOf<TabInput>(TabInput.Wheel(320.0, 200.0, -20.0, -40.0)), r.watch.inputs)
    }

    @Test fun typingIsTextAndReturnAndBackspaceAreKeys() = runTest {
        val r = held()
        r.model.type("hi")
        r.model.pressReturn()
        r.model.pressBackspace()
        assertEquals(
            listOf(
                TabInput.Ime("hi"),
                TabInput.Key(TabInput.KeyAction.down, "Enter"), TabInput.Key(TabInput.KeyAction.up, "Enter"),
                TabInput.Key(TabInput.KeyAction.down, "Backspace"), TabInput.Key(TabInput.KeyAction.up, "Backspace"),
            ),
            r.watch.inputs,
        )
    }

    @Test fun aNewLineInTypedTextIsTheReturnKey() = runTest {
        val r = held()
        r.model.type("a\nb")
        assertEquals(
            listOf(TabInput.Ime("a"), TabInput.Key(TabInput.KeyAction.down, "Enter"), TabInput.Key(TabInput.KeyAction.up, "Enter"), TabInput.Ime("b")),
            r.watch.inputs,
        )
    }

    @Test fun longTextGoesInPiecesTheEngineTakes() = runTest {
        val r = held()
        r.model.type("x".repeat(2500))
        assertEquals(listOf(1000, 1000, 500), r.watch.inputs.map { (it as TabInput.Ime).text.length })
    }

    @Test fun theComputersSentenceAboutRefusedInputShowsThenGoes() = runTest {
        val r = held()
        r.watch.failInput("The page isn't taking input right now.")
        testScheduler.runCurrent()
        assertEquals("The page isn't taking input right now.", r.model.inputNote)
        r.model.handle(TabGesture.Tap(Offset(1f, 1f)), surface)   // the person's next input takes it away
        assertNull(r.model.inputNote)
        r.watch.failInput("Again.")
        testScheduler.runCurrent()
        assertEquals("Again.", r.model.inputNote)
        testScheduler.advanceTimeBy(TabWatchModel.INPUT_NOTE_SECONDS * 1000L + 1)
        testScheduler.runCurrent()
        assertNull(r.model.inputNote)
    }

    @Test fun theSentenceGoesWithTheHold() = runTest {
        val r = held()
        r.watch.failInput("The page isn't taking input right now."); testScheduler.runCurrent()
        assertNotNull(r.model.inputNote)
        r.model.giveBack()
        assertNull(r.model.inputNote)
    }

    // Leaving

    @Test fun leavingTheScreenWhileOnlyWatchingHasNothingToEnd() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000))
        r.model.start(); testScheduler.runCurrent()
        r.model.stop(); testScheduler.runCurrent()
        assertTrue(r.client.watches.isEmpty())
    }

    @Test fun leavingWhileHeldGivesTheTabBackBeforeStopping() = runTest {
        val r = held()
        r.model.stop(); testScheduler.runCurrent()
        assertFalse(r.model.held)
        assertFalse(r.watch.held)
        assertEquals(1, r.watch.giveBacks)
        assertTrue(r.watch.stopped)
    }

    @Test fun aTakeAnsweredAfterTheScreenWasLeftIsGivenBackAtOnce() = runTest {
        val r = Rig(backgroundScope, jpegScript(1000)) { gatesTakes = true }
        r.model.start(); testScheduler.runCurrent()
        launch { r.model.takeOver() }
        testScheduler.runCurrent()
        r.model.stop()
        r.watch.releaseTake()
        testScheduler.runCurrent()
        assertFalse(r.model.held)
        assertFalse(r.watch.held)
        assertEquals(1, r.watch.giveBacks)
        assertTrue(r.watch.stopped)
    }

    @Test fun theWatchEndingWhileHeldLetsGoOfIt() = runTest {
        val r = held()
        r.watch.end(TabEndReason.failed); testScheduler.runCurrent()
        assertFalse(r.model.held)
        assertEquals("Your environment couldn't keep showing this tab.", r.model.controlNote)
        assertEquals(TabWatchModel.State.Pictures, r.model.state)
    }

    // Pointing at a part of the page, and the page's size

    private val box = mutableListOf<PointedPart>()
    private fun kotlinx.coroutines.test.TestScope.pointing(room: Boolean = true): Triple<TabWatchModel, FakeEngineClient, StubVideo> {
        val client = FakeEngineClient(Scenario.browserTab).also { it.setTabScript(jpegScript(1000)); it.code.pagePicture = { byteArrayOf(1) }; it.tabStill = { byteArrayOf(1) } }
        val video = StubVideo()
        val m = TabWatchModel(SampleData.alphaTab, client, video, { TabPicture(null) }, backgroundScope, into = { if (room) box += it; room },
            cut = { _, at -> com.waifucave.moss.phone.vm.BoxPicture("${at.width.toInt()}x${at.height.toInt()}".toByteArray(), byteArrayOf(1)) })
        m.start(); testScheduler.runCurrent()
        return Triple(m, client, video)
    }

    @Test fun aChosenPartGoesIntoTheMessageAsItsPictureAndThePagesWords() = runTest {
        val (m, client) = pointing()
        assertTrue(m.canPoint)
        m.startPointing(); testScheduler.runCurrent()
        val page = m.pointing!!
        m.choose(PageChoice.Part(PagePoints.partAt(page.parts, 60.0, 250.0)!!))
        var added = false
        m.addPointed { added = true }; testScheduler.runCurrent()
        assertTrue(added); assertNull(m.pointing)
        assertEquals("Button “Download”", box.single().name)
        assertEquals("184x72", box.single().picture.decodeToString())
        assertEquals("What the page says.txt", box.single().file)
        assertTrue(box.single().words.endsWith("Its words:\n> Download\n> as a table\n"))
        assertEquals(listOf<PageChoice>(PageChoice.Part(2)), client.code.pointedAt)
        assertFalse(m.held); assertTrue(client.watches.isEmpty())
    }

    @Test fun aMarkedAreaGoesAsItIs() = runTest {
        val (m) = pointing()
        m.startPointing(); testScheduler.runCurrent()
        m.choose(PageChoice.Marked(PageArea(10.0, 10.0, 90.0, 40.0)))
        m.addPointed {}; testScheduler.runCurrent()
        assertEquals("Marked area", box.single().name); assertEquals("90x40", box.single().picture.decodeToString())
    }

    @Test fun aPageThatWentOnSinceItWasReadIsSaidAndIsPointedAtAnew() = runTest {
        val (m, client) = pointing()
        m.startPointing(); testScheduler.runCurrent()
        m.choose(PageChoice.Part(0))
        client.code.pageChanged = true
        m.addPointed { fail("not added") }; testScheduler.runCurrent()
        assertNull(m.pointing); assertEquals("The page has changed. Point at it again.", m.pointNote); assertTrue(box.isEmpty())
        client.code.pageChanged = false
        m.startPointing(); testScheduler.runCurrent()
        assertNotNull(m.pointing); assertNull(m.pointNote)
    }

    @Test fun whatHasNoRoomOrCannotBeReadIsSaidAndTheChoiceStays() = runTest {
        val (m, client) = pointing(room = false)
        m.startPointing(); testScheduler.runCurrent()
        m.choose(PageChoice.Part(0))
        m.addPointed { fail("not added") }; testScheduler.runCurrent()
        assertEquals("Your message has no room for this. Send it first.", m.pointNote); assertNotNull(m.pointing); assertEquals(PageChoice.Part(0), m.chosen)
        client.code.pageAway = true
        m.addPointed { fail("not added") }; testScheduler.runCurrent()
        assertEquals("This part couldn't be read. Choose it again.", m.pointNote)
        m.stopPointing()
        m.startPointing(); testScheduler.runCurrent()
        assertNull(m.pointing); assertEquals("The page couldn't be read. Try again.", m.pointNote)
    }

    @Test fun aPartThatWasReadButCouldNotBePutIntoTheMessageIsSaidAsThat() = runTest {
        val client = FakeEngineClient(Scenario.browserTab).also { it.setTabScript(jpegScript(1000)); it.code.pagePicture = { byteArrayOf(1) }; it.tabStill = { byteArrayOf(1) } }
        val m = TabWatchModel(SampleData.alphaTab, client, StubVideo(), { TabPicture(null) }, backgroundScope, into = { error("not added") },
            cut = { _, _ -> com.waifucave.moss.phone.vm.BoxPicture(byteArrayOf(1), byteArrayOf(1)) })
        m.start(); testScheduler.runCurrent()
        m.startPointing(); testScheduler.runCurrent()
        m.choose(PageChoice.Part(0))
        m.addPointed { fail("not added") }; testScheduler.runCurrent()
        assertEquals("This part couldn't be added to your message. Try again.", m.pointNote)
        assertNotNull(m.pointing); assertEquals(PageChoice.Part(0), m.chosen)
    }

    @Test fun anEnvironmentThatOffersNeitherShowsNeither() = runTest {
        val (m, client) = pointing()
        // (Its size is chosen while it is streamed here.)
        assertTrue(m.canPoint); assertFalse(m.canResize)
        m.takeOver(); testScheduler.runCurrent()
        assertTrue(m.canPoint && m.canResize)
        client.code.controls.value = PhoneControls(setOf("private"))
        assertFalse(m.canPoint || m.canResize)
        assertFalse("no message box", Rig(backgroundScope, jpegScript(1000)).model.also { it.start(); testScheduler.runCurrent() }.canPoint)
    }

    @Test fun thePageIsShownAsAPhonesAndAgainAfterAnotherWatch() = runTest {
        val (m, client) = pointing()
        val phone = PageDevice.of(PageDevice.Kind.phone)
        m.takeOver(); testScheduler.runCurrent()
        m.show(phone); testScheduler.runCurrent()
        assertEquals(phone, m.device)
        client.watches.last().resize(390, 844, byteArrayOf(1)); testScheduler.runCurrent()
        assertEquals(Size(390f, 844f), m.size)
        m.giveBack(); m.takeOver(); testScheduler.runCurrent()
        m.show(null); testScheduler.runCurrent()
        assertEquals(listOf(phone, phone, null), client.code.shownAs)
    }

    @Test fun aSizeThatIsRefusedStaysAsItWas() = runTest {
        val (m, client) = pointing()
        m.takeOver(); testScheduler.runCurrent()
        client.code.pageAway = true
        m.show(PageDevice.of(PageDevice.Kind.tablet)); testScheduler.runCurrent()
        assertNull(m.device); assertEquals("Couldn't change the page's size.", m.deviceNote)
    }

    @Test fun whatIsPointedAtStandsInTheConversationsMessage() = runTest {
        val client = FakeEngineClient(Scenario.browserTab)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        m.refreshBrowser()
        assertTrue(m.stagePointed(PointedPart("Button", byteArrayOf(1), byteArrayOf(2), "What the page says.txt", "> Pay")))
        assertEquals(1, m.staged.size); assertEquals("What the page says.txt", m.stagedFiles.single().name)
    }
}
