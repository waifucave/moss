package com.waifucave.moss.phone

import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.Handed
import com.waifucave.moss.phone.vm.HandedReader
import com.waifucave.moss.phone.vm.HostDraftStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Pictures and files attached to a message not yet sent are still there after Android ended the app. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class AttachedKeptTest {
    @Before fun otherApp() { Robolectric.buildContentProvider(OtherAppsFiles::class.java).create("org.example.photos.files") }

    private val client = FakeEngineClient(Scenario.quiet)
    private fun box(words: HostDraftStore) =
        ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "alpha" }), client, hostID = "h", draftStore = words)
    private fun restarted(words: HostDraftStore) = HostDraftStore.of(words.saved())
    private fun other(path: String) = Uri.parse("content://org.example.photos.files/$path")

    @Test fun whatIsAttachedIsThereAgainAndWhatWasTakenOutStaysOut() = runTest {
        val words = HostDraftStore()
        val before = box(words)
        before.loadComposer()
        val reader = HandedReader(ApplicationProvider.getApplicationContext<android.content.Context>().contentResolver)
        before.takeIn(Handed("", listOf(other("sized/sunset.png"), other("sized/notes.txt"))), reader, ConversationModel.TakenIn())
        assertEquals(1 to 1, before.staged.size to before.stagedFiles.size)

        val kept = restarted(words)
        val after = box(kept)
        assertEquals(before.staged, after.staged)
        assertEquals(before.stagedFiles, after.stagedFiles)
        assertArrayEquals(before.staged[0].thumbnail, after.staged[0].thumbnail)
        assertTrue(after.copy(after.staged[0].path)!!.isFile)
        // (Android is handed where they are, not what is in them.)
        assertTrue(words.saved().sumOf { it.length } < 2_000)

        after.unstage(after.staged[0])
        after.unstageFile(after.stagedFiles[0])
        val again = box(restarted(kept))
        assertEquals(0 to 0, again.staged.size to again.stagedFiles.size)
    }
}
