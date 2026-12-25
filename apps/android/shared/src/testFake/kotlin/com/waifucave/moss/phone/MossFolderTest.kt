package com.waifucave.moss.phone

import android.content.pm.ProviderInfo
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import androidx.test.core.app.ApplicationProvider
import com.waifucave.moss.phone.files.MossFolder
import com.waifucave.moss.phone.files.MossFolderProvider
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileNotFoundException

/** The MOSS folder as the phone's Files app sees it, and what Settings says of it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 35])
class MossFolderTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val root = MossFolder.root(context)
    private val files: MossFolderProvider = Robolectric.buildContentProvider(MossFolderProvider::class.java).create(ProviderInfo().apply {
        authority = MossFolder.authority(context); exported = true; grantUriPermissions = true
        readPermission = "android.permission.MANAGE_DOCUMENTS"; writePermission = "android.permission.MANAGE_DOCUMENTS"
    }).get()

    @After fun away() { root.deleteRecursively() }

    private fun names(parent: String): List<String> = files.queryChildDocuments(parent, null, null as String?).use { c ->
        generateSequence { if (c.moveToNext()) c.getString(c.getColumnIndexOrThrow(Document.COLUMN_DISPLAY_NAME)) else null }.toList()
    }

    @Test fun itIsOnePlaceNamedMossAndEmptyAtFirst() {
        files.queryRoots(null).use { c ->
            assertEquals(1, c.count)
            c.moveToFirst()
            assertEquals("MOSS", c.getString(c.getColumnIndexOrThrow(Root.COLUMN_TITLE)))
        }
        assertEquals(emptyList<String>(), names(MossFolderProvider.TOP))
        assertEquals("Empty", MossFolder.holds(root).words(context))
        assertFalse(MossFolder.arriving(context).path.startsWith(root.path))
    }

    @Test fun aFileMadeByAnAgentShowsAndOneMadeInFilesIsThere() {
        File(root, "trip").mkdirs(); File(root, "trip/plan.txt").writeText("day one")
        assertEquals(listOf("trip"), names(MossFolderProvider.TOP))
        assertEquals(listOf("plan.txt"), names("trip"))
        val made = files.createDocument("trip", "text/plain", "plan.txt")
        assertEquals("trip/plan (2).txt", made)
        assertTrue(File(root, "trip/plan (2).txt").isFile)
        assertEquals("trip/new.txt", files.renameDocument(made, "new.txt"))
        files.deleteDocument("trip/plan.txt")
        assertEquals(listOf("new.txt"), names("trip"))
        assertEquals(1, MossFolder.holds(root).files)
    }

    @Test fun aPathOutsideTheFolderIsRefused() {
        for (id in listOf("../secret", "trip/../../secret")) {
            assertThrows(FileNotFoundException::class.java) { files.queryDocument(id, null) }
            assertThrows(FileNotFoundException::class.java) { files.openDocument(id, "r", null) }
            assertFalse(files.isChildDocument(MossFolderProvider.TOP, id))
        }
        assertThrows(FileNotFoundException::class.java) { files.deleteDocument(MossFolderProvider.TOP) }
    }
}
