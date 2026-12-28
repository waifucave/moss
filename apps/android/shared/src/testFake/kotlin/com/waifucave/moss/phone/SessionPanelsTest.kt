package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class SessionPanelsTest {
    @Test fun organizeAndRestoreAreReflectedByTheEnvironment() = runTest {
        val c = FakeEngineClient()
        val model = SessionsListModel(c)
        model.load()
        model.organize("c2", SessionEdit.Title("Notes"))
        model.organize("c2", SessionEdit.Pinned(true))
        model.organize("c2", SessionEdit.Archived(true))
        assertTrue(model.groups.none { g -> g.sessions.any { it.id == "c2" } })
        model.organize("c2", SessionEdit.Archived(false))
        model.load()
        val row = model.groups.flatMap { it.sessions }.single { it.id == "c2" }
        assertEquals("Notes", row.title)
        assertTrue(row.pinned)
        model.organize("c2", SessionEdit.Pinned(false))
        assertFalse(c.sessions().single { it.id == "c2" }.pinned)
        assertTrue(runCatching { SessionEdit.Title("x".repeat(201)) }.isFailure)
    }

    @Test fun aSessionKeepsItsEnvironmentAwakeAndTurnsAConnectorOff() = runTest {
        val model = SessionsListModel(FakeEngineClient())
        model.setOption("c2", SessionOption.Awake(true))
        model.setOption("c2", SessionOption.Connector("issues", false))
        val now = model.options("c2")
        assertTrue(now.awake)
        assertEquals(listOf("calendar" to true, "issues" to false, "walks" to true), now.connectors.map { it.id to it.on })
        val page = now.connectors.single { it.id == "walks" }.pages.single()
        assertEquals("Weekly distance", page.name)
        assertEquals("walks", model.client.openPage("c2", page.id).from)
        assertFalse(model.options("c1").awake)
    }

    @Test fun readsOnlyCompleteUnchangedFilesAndRejectsBadNames() = runTest {
        val c = FakeEngineClient()
        var stamp = 1L
        var next = 2L
        var total = 4L
        val paged = object : EngineClient by c {
            override suspend fun sessionFiles(id: String, path: String, offset: Long) =
                if (offset == 0L) SessionFilePage(data = "ab".toByteArray(), next = next, size = total, modified = 1L)
                else SessionFilePage(data = "cd".toByteArray(), size = total, modified = stamp)
        }
        assertEquals("abcd", paged.readSessionFile("s", "file").decodeToString())
        stamp = 2
        assertTrue(runCatching { paged.readSessionFile("s", "file") }.isFailure)
        stamp = 1; next = 0
        assertTrue(runCatching { paged.readSessionFile("s", "file") }.isFailure)
        total = 33554433
        assertTrue(runCatching { paged.readSessionFile("s", "file") }.exceptionOrNull() is PreviewTooLarge)
        for (name in listOf("", ".", "..", "a/b", "/absolute", "a\u0000b")) assertTrue(runCatching { childPath("src", name) }.isFailure)
        assertEquals("src/notes", childPath("src", "notes"))
    }
}
