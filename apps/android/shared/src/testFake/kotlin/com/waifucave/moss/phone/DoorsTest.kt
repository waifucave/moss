package com.waifucave.moss.phone

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.MatrixCursor
import android.graphics.Bitmap
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.Handed
import com.waifucave.moss.phone.vm.HandedReader
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowMediaPlayer
import org.robolectric.shadows.util.DataSource
import java.io.File

/** Another app's files, as its provider hands them out. `/unsized/…` doesn't say how big it is; `/gone/…` can't be opened. */
class OtherAppsFiles : ContentProvider() {
    override fun onCreate() = true
    private fun bytes(uri: Uri): ByteArray = when (val name = uri.lastPathSegment!!) {
        "sunset.png" -> java.io.ByteArrayOutputStream().also { Bitmap.createBitmap(90, 60, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFFF0694C.toInt()) }.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        "huge.bin" -> ByteArray(FakeEngineClient.FILE_LIMIT.toInt() + 5)
        else -> name.toByteArray()
    }
    override fun getType(uri: Uri) = if (uri.lastPathSegment!!.endsWith(".png")) "image/png" else "application/octet-stream"
    override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?) =
        MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply {
            addRow(arrayOf<Any?>(uri.lastPathSegment, if (uri.pathSegments.first() == "sized") bytes(uri).size else null))
        }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (uri.pathSegments.first() == "gone") throw java.io.FileNotFoundException()
        val f = File.createTempFile("shared", null, context!!.cacheDir).apply { writeBytes(bytes(uri)); deleteOnExit() }
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }
    override fun insert(uri: Uri, v: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<String>?) = 0
}

private const val OTHER = "org.example.photos.files"
private fun other(path: String): Uri = Uri.parse("content://$OTHER/$path")

/** What another app shares: read from its Intent, put into the message box, never sent. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class HandedTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()
    private val own = "com.waifucave.moss.android"
    private val reader get() = HandedReader(context.contentResolver)
    @Before fun otherApp() { Robolectric.buildContentProvider(OtherAppsFiles::class.java).create(OTHER) }

    private fun box(c: FakeEngineClient) = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), c)

    @Test fun wordsALinkAndFilesAreReadAndNothingElse() {
        val link = Handed.from(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, "A page").putExtra(Intent.EXTRA_TEXT, " https://example.org/a "), own)!!
        assertEquals("https://example.org/a", link.text)
        assertEquals("A page", Handed.from(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_SUBJECT, "A page"), own)!!.text)
        val two = Handed.from(Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM, arrayListOf(other("sized/a.txt"), other("sized/b.txt"))), own)!!
        assertEquals(listOf(other("sized/a.txt"), other("sized/b.txt")), two.files)
        assertNull(Handed.from(Intent(Intent.ACTION_SEND).setType("text/plain"), own))
        assertNull(Handed.from(Intent(Intent.ACTION_VIEW).putExtra(Intent.EXTRA_TEXT, "words"), own))
        assertNull(Handed.from(null, own))
    }

    @Test fun onlyAnotherAppsFilesAreTaken() {
        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM,
            arrayListOf(Uri.parse("file:///data/a.txt"), Uri.parse("content://$own.replyfiles/a.txt"), other("sized/a.txt")))
        assertEquals(listOf(other("sized/a.txt")), Handed.from(intent, own)!!.files)
    }

    @Test fun whatIsSharedWaitsInTheBoxUnsentBehindWhatStandsThere() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = box(c); m.loadComposer()
        m.draft = "Look at this:"
        val put = ConversationModel.TakenIn()
        m.takeIn(Handed("https://example.org/a", listOf(other("sized/sunset.png"), other("unsized/notes.txt"))), reader, put)
        assertEquals("Look at this:\nhttps://example.org/a", m.draft)
        assertEquals("${m.stagedFiles.map { it.name }} ${m.errorText}", 1, m.staged.size)
        assertEquals(listOf("notes.txt"), m.stagedFiles.map { it.name })
        assertNull(m.errorText)
        assertTrue(m.holds(put))
        assertTrue("nothing is sent", c.sent.isEmpty())
    }

    @Test fun aFileOverTheLimitIsSaidAlsoWhenItsAppDoesNotTellTheSizeAndTheRestGoesIn() = runTest {
        for (where in listOf("sized", "unsized")) {
            val m = box(FakeEngineClient(Scenario.quiet)); m.loadComposer()
            m.takeIn(Handed("", listOf(other("$where/huge.bin"), other("sized/notes.txt"))), reader, ConversationModel.TakenIn())
            assertEquals(listOf("notes.txt"), m.stagedFiles.map { it.name })
            assertTrue("$where: ${m.errorText}", m.errorText!!.startsWith("That file is too big."))
        }
    }

    @Test fun aFileThatCannotBeReadIsSaid() = runTest {
        val m = box(FakeEngineClient(Scenario.quiet)); m.loadComposer()
        m.takeIn(Handed("", listOf(other("gone/notes.txt"))), reader, ConversationModel.TakenIn())
        assertEquals("That file couldn't be read.", m.errorText)
        assertTrue(m.stagedFiles.isEmpty())
    }

    @Test fun aPickedFileStandsInTheBoxWhileItGoesAndItsCrossStopsIt() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = box(c); m.loadComposer()
        m.draft = "Look"
        for (stop in listOf(false, true)) {
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>(); c.uploadGate = gate
            val going = launch { m.stageFile("walk-$stop.mp4", 4) { "walk".toByteArray() } }
            runCurrent()
            assertEquals(listOf("walk-$stop.mp4"), m.coming.map { it.name })
            assertFalse("nothing is sent without it", m.canSend)
            if (stop) {
                m.stopComing(m.coming.single())
                runCurrent()
                assertTrue("Send doesn't wait for what was taken out", m.canSend)
            } else gate.complete(Unit)
            going.join()
            assertTrue(m.coming.isEmpty())
        }
        assertEquals(listOf("walk-false.mp4"), m.stagedFiles.map { it.name })
    }

    @Test fun anEmptyFileIsSaidToBeEmpty() = runTest {
        val m = box(FakeEngineClient(Scenario.quiet)); m.loadComposer()
        m.stageFile("empty.txt", 0) { ByteArray(0) }
        assertEquals("That file is empty.", m.errorText)
        assertTrue(m.stagedFiles.isEmpty() && m.coming.isEmpty())
    }

    @Test fun sharedWordsAreNoCommand() {
        assertEquals("> /rename Mine", Handed("/rename Mine").words(first = true))
        assertEquals("/rename Mine", Handed("/rename Mine").words(first = false))
        assertEquals("/usr/bin is a folder", Handed("/usr/bin is a folder").words(first = true))
    }

    @Test fun takenToAnotherOneThePersonsOwnWordsStay() = runTest {
        val m = box(FakeEngineClient(Scenario.quiet)); m.loadComposer()
        m.stageFile("mine.txt", 4) { "mine".toByteArray() }
        m.draft = "My words"
        val put = ConversationModel.TakenIn()
        m.takeIn(Handed("Theirs", listOf(other("sized/notes.txt"))), reader, put)
        m.takeOut(put)
        assertEquals("My words", m.draft)
        assertEquals(listOf("mine.txt"), m.stagedFiles.map { it.name })
        assertFalse(m.holds(put))
    }

    @Test fun aSharedPictureIsReadAsOneAndNotOverTheLimit() = runTest {
        val sunset = other("sized/sunset.png")
        assertTrue(reader.about(sunset).picture)
        assertTrue(reader.bytes(sunset, 100_000)!!.isNotEmpty())
        val ready = reader.picture(sunset, 100_000)!!
        assertTrue(ready.full.isNotEmpty())
        org.junit.Assert.assertArrayEquals(reader.bytes(sunset, 100_000), ready.full)
        assertTrue(ready.small.isNotEmpty())
        assertNull(reader.picture(sunset, 10))
        assertNull(reader.picture(other("sized/notes.txt"), 100_000))
    }

    /** A model on a Windows or Linux environment reads no HEIC or BMP: such a picture is written again, never sent as it is. */
    @Test fun aPictureGoesAsItIsOnlyInAKindEveryEnvironmentShows() {
        for (kind in listOf("image/jpeg", "image/png", "image/gif", "image/webp")) assertTrue(kind, HandedReader.goesAsItIs(kind, 100))
        for (kind in listOf("image/heic", "image/heif", "image/bmp", "image/avif", null)) assertFalse("$kind", HandedReader.goesAsItIs(kind, 100))
        assertFalse(HandedReader.goesAsItIs("image/png", com.waifucave.moss.phone.vm.BoxPicture.MAX_BYTES + 1))
    }

    @Test fun aTallPictureFitsTheChipAndAnOversizePictureIsScaledForSending() {
        val picture = com.waifucave.moss.phone.vm.BoxPicture.of(Bitmap.createBitmap(60, 3000, Bitmap.Config.ARGB_8888))
        fun height(bytes: ByteArray) = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size).height
        assertEquals(168, height(picture.small))
        assertEquals(1568, height(picture.full))
    }

    @Test fun severalPickedItemsKeepTheirOrderAndAMissingOneDoesNotLoseTheRest() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = box(c); m.loadComposer()
        val sunset = other("sized/sunset.png")
        val first = other("sized/first.txt")
        val last = other("unsized/last.mp4")
        m.pick(listOf(first, other("gone/lost.txt"), last), reader, media = false)
        assertEquals(listOf("first.txt", "last.mp4"), m.stagedFiles.map { it.name })
        assertEquals("That file couldn't be read.", m.errorText)
        m.pick(listOf(sunset, other("sized/walk.mp4")), reader, media = true)
        assertEquals(1, m.staged.size)
        assertEquals("walk.mp4", m.stagedFiles.last().name)
        assertTrue(m.copy(m.stagedFiles.last().path)!!.isFile)
        assertNull(m.errorText)
        assertTrue(c.sent.isEmpty())
        assertTrue(m.send())
    }

    @Test fun aPhotoTakenHereIsSentAsTheCameraWroteItAndAHeavierOneKeepsItsPixels() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val m = box(c)
        fun photo(width: Int, height: Int, noise: Boolean): java.io.File {
            val file = com.waifucave.moss.phone.vm.TakenPhoto.file(context, com.waifucave.moss.phone.vm.TakenPhoto.name())
            assertEquals("${context.packageName}.replyfiles", com.waifucave.moss.phone.vm.TakenPhoto.uri(context, file.name).authority)
            val random = java.util.Random(1)
            val pixels = IntArray(width * height) { if (noise) random.nextInt() or (0xff shl 24) else 0xff336699.toInt() }
            file.outputStream().use { Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 100, it) }
            return file
        }
        suspend fun sent(file: java.io.File): ByteArray { m.addPhoto(Uri.fromFile(file), reader); assertNull(m.errorText); return requireNotNull(m.copy(m.staged.last().path)).readBytes() }
        fun size(data: ByteArray) = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }.also { android.graphics.BitmapFactory.decodeByteArray(data, 0, data.size, it) }.let { it.outWidth to it.outHeight }
        val plain = photo(4000, 3000, noise = false)
        assertArrayEquals(plain.readBytes(), sent(plain))
        val heavy = photo(3200, 2400, noise = true)
        assertTrue(heavy.length() > com.waifucave.moss.phone.vm.BoxPicture.MAX_BYTES)
        val sent = sent(heavy)
        assertEquals(3200 to 2400, size(sent)); assertTrue(sent.size <= com.waifucave.moss.phone.vm.BoxPicture.MAX_BYTES)
    }

    @Test fun aPhotoTooLargeForThisPhonesMemoryKeepsAsManyPixelsAsItHasRoomFor() = runTest {
        val mb = 1024L * 1024
        assertEquals(1, HandedReader.roomy(8160, 6120, 1500 * mb)); assertEquals(2, HandedReader.roomy(8160, 6120, 300 * mb)); assertEquals(4, HandedReader.roomy(16320, 12240, 300 * mb))
        val file = java.io.File(context.cacheDir, "heavy.jpg")
        val random = java.util.Random(1)
        file.outputStream().use { Bitmap.createBitmap(IntArray(3600 * 2700) { random.nextInt() or (0xff shl 24) }, 3600, 2700, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 100, it) }
        val picture = requireNotNull(HandedReader(context.contentResolver) { 40 * mb }.picture(Uri.fromFile(file), 50 * mb, whole = true))
        val size = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }.also { android.graphics.BitmapFactory.decodeByteArray(picture.full, 0, picture.full.size, it) }
        assertEquals(1800 to 1350, size.outWidth to size.outHeight)
    }

    @Test fun aBigPictureIsReadSmaller() {
        assertEquals(1, HandedReader.sample(4000, 3000))
        assertEquals(4, HandedReader.sample(12000, 9000))
    }
}

/** The icon's shortcuts: what they are, and what one asks for. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class AppShortcutsTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()

    @Test fun somethingNewFirstThenTheLastOnesAndTheBotsStandInTheShareSheet() = runBlocking {
        AppShortcuts.put(context, "studio", "New message", listOf(ShortcutPlace("alpha", "Alpha", bot = true, face = BotFaceSpec(color = "coral")), ShortcutPlace("luna", "Luna", bot = true)))
        val now = ShortcutManagerCompat.getDynamicShortcuts(context).sortedBy { it.rank }
        assertEquals(listOf("New message", "Alpha", "Luna"), now.map { it.shortLabel.toString() })
        assertEquals(Doors.Asked.New, DoorActivity.askedIn(now[0].intent))
        assertEquals(Doors.Asked.Open("studio/alpha"), DoorActivity.askedIn(now[1].intent))
        assertEquals(setOf(AppShortcuts.SHARE), now[1].categories)
        AppShortcuts.put(context, "studio", "New session", listOf(ShortcutPlace("c1", "", bot = false)))
        val code = ShortcutManagerCompat.getDynamicShortcuts(context).sortedBy { it.rank }
        assertEquals(listOf("New session", "Session"), code.map { it.shortLabel.toString() })
        AppShortcuts.clear(context)
        assertTrue(ShortcutManagerCompat.getDynamicShortcuts(context).isEmpty())
    }

    @Test fun aShortcutOfAnotherEnvironmentNamesNothingHere() {
        assertEquals("pack/luna", AppShortcuts.idIn(AppShortcuts.key("studio", "pack/luna"), "studio"))
        assertNull(AppShortcuts.idIn("laptop/alpha", "studio"))
        assertNull(AppShortcuts.idIn("studio/", "studio"))
        assertNull(DoorActivity.askedIn(Intent(Intent.ACTION_VIEW).putExtra(DoorActivity.PLACE, "studio/alpha")))
    }
}

/** Sharing as the person sees it: into the conversation chosen last, unsent, with the way to another. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class SharingTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private lateinit var client: FakeEngineClient

    @Before fun otherApp() { Robolectric.buildContentProvider(OtherAppsFiles::class.java).create(OTHER); noDoors() }
    @After fun noDoors() { Doors.handed = null; Doors.asked = null }

    private fun show(code: Boolean, dark: Boolean = false, launch: FakeLaunch) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        client = launch.client()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) {
                Themed(dark, 1f) { if (code) MossCodeApp(client, launch.still().launch, dark) else MossApp(client, launch.still().launch, dark) }
            }
        }
    }
    private fun waitFor(tag: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }
    private fun waitForNo(tag: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
        compose.waitForIdle()
    }
    @OptIn(ExperimentalRoborazziApi::class)
    private fun picture(name: String, dark: Boolean) {
        compose.mainClock.advanceTimeBy(1_000); compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/doors-$name-${if (dark) "dark" else "light"}.png")
    }

    private fun shareWithABot(dark: Boolean) {
        show(code = false, dark, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper"))
        waitFor("composer-input")
        compose.runOnIdle { Doors.handed = Handed("https://example.org/a-walk-by-the-river", listOf(other("sized/sunset.png"), other("sized/Route.pdf"))) }
        waitFor("handed-strip")
        compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Remove Route.pdf", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-input").assertTextContains("https://example.org/a-walk-by-the-river")
        picture("share-bot", dark)
        compose.onNodeWithTag("handed-move").performClick()
        waitFor("door-place-pip")
        picture("share-choose", dark)
        compose.onNodeWithTag("door-place-pip").performClick()
        waitForNo("door-places")
        waitFor("handed-strip")
        compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription("Remove Route.pdf", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-input").assertTextContains("https://example.org/a-walk-by-the-river")
        assertTrue("nothing is sent", client.sent.isEmpty())
        assertTrue(client.stagedFiles.toString(), client.stagedFiles.last().startsWith("staged/s_pip/"))
    }
    @Test fun sharedWithTheBotChosenLastThenWithAnother() = shareWithABot(dark = false)
    @Test fun sharedWithABotInTheDark() = shareWithABot(dark = true)

    @Test fun sharedWithTheSessionChosenLast() {
        show(code = true, launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2"))
        waitFor("composer-input")
        compose.runOnIdle { Doors.handed = Handed("The log says: out of space") }
        waitFor("handed-strip")
        compose.onNodeWithTag("composer-input").assertTextContains("The log says: out of space")
        picture("share-session", dark = false)
        assertTrue("nothing is sent", client.sent.isEmpty())
    }

    @Test fun withNoSessionChosenYetThePersonChooses() {
        show(code = true, launch = FakeLaunch.of(Screen.home, scenario = Scenario.quiet))
        compose.runOnIdle { Doors.handed = Handed("The log says: out of space") }
        waitFor("door-place-c2")
        compose.onNodeWithTag("door-place-c2").performClick()
        waitFor("handed-strip")
        compose.onNodeWithTag("composer-input").assertTextContains("The log says: out of space")
    }

    @Test fun newMessageListsTheBotsAndOpensTheOneChosen() {
        show(code = false, launch = FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper"))
        waitFor("composer-input")
        compose.runOnIdle { Doors.asked = Doors.Asked.New }
        waitFor("door-place-pip")
        compose.onNodeWithTag("door-place-pip").performClick()
        waitForNo("door-places")
        compose.waitUntil(20_000) { compose.onAllNodesWithText("Message Pip", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(client.sent.isEmpty())
    }

    @Test fun aPlayableDraftVideoOpensItsControlsAndBackKeepsItUnsent() {
        val c = FakeEngineClient(Scenario.quiet)
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c2" }), c)
        runBlocking {
            m.loadComposer()
            m.pick(listOf(other("sized/walk.mp4")), HandedReader(compose.activity.contentResolver), media = true)
        }
        val file = requireNotNull(m.copy(m.stagedFiles.single().path))
        ShadowMediaPlayer.addMediaInfo(DataSource.toDataSource(file.path), ShadowMediaPlayer.MediaInfo(12000, 0))
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true) {
                MossTheme(false) { ZoomsFiles { Composer(m, ComposerPreset(), false, {}) } }
            }
        }
        compose.onNodeWithTag("staged-preview-walk.mp4", useUnmergedTree = true).assertIsDisplayed().performClick()
        waitFor("zoom")
        waitFor("film-play")
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitForNo("zoom")
        waitFor("staged-preview-walk.mp4")
        assertTrue(c.sent.isEmpty())
        m.unstageFile(m.stagedFiles.single())
        assertFalse(file.exists())
    }

    @Test fun codeCanPreviewAPickedMediaFileAndBackKeepsItInTheDraft() {
        show(code = true, launch = FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2"))
        waitFor("composer-input")
        compose.runOnIdle { Doors.handed = Handed("", listOf(other("sized/walk.mp4"))) }
        waitFor("staged-preview-walk.mp4")
        compose.onNodeWithTag("staged-preview-walk.mp4", useUnmergedTree = true).assertIsDisplayed().performClick()
        compose.waitForIdle()
        assertTrue("A preview tap must not remove the file",
            compose.onAllNodesWithTag("staged-preview-walk.mp4", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithTag("zoom", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        waitFor("zoom")
        waitFor("draft-playback-error")
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitForNo("zoom")
        waitFor("staged-preview-walk.mp4")
        assertTrue(client.sent.isEmpty())
    }

    @Test fun theShortcutIcons() {
        val faces = SampleData.bots.take(6).map { AppShortcuts.faceIcon(it.name, it.face) } + AppShortcuts.faceIcon("Gold", BotFaceSpec(shape = "ball", color = "gold", material = "glow"))
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        compose.setContent {
            MossTheme(false) {
                // As a launcher cuts them: the middle 72 of 108, round.
                FlowRow(Modifier.fillMaxSize().background(MossTheme.colors.softButton).padding(24.dp), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    faces.forEach { Box(Modifier.size(72.dp).clip(CircleShape)) { Image(it.asImageBitmap(), null, Modifier.requiredSize(108.dp)) } }
                    listOf(R.drawable.ic_shortcut_new, R.drawable.ic_shortcut_session).forEach { Image(androidx.compose.ui.res.painterResource(it), null, Modifier.size(72.dp)) }
                }
            }
        }
        picture("shortcut-icons", dark = false)
    }
}
