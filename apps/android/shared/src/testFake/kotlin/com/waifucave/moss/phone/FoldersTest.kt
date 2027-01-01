package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.BoxAct
import com.waifucave.moss.phone.vm.FoldersModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The folders of a chat or session beside its own: given and taken back by the person's press, on the environment it runs on. */
class FoldersTest {
    private suspend fun folders(id: String, c: FakeEngineClient) = FoldersModel(c.sessions().first { it.id == id }, c).also { it.load() }

    @Test fun theNameOfAnAbsoluteFolderStaysWhole() {
        assertEquals("/tmp/notes", FoldersModel.words("/tmp/notes"))
        assertEquals("notes", FoldersModel.words("home/Studio/notes"))
    }

    @Test fun aFolderIsGivenAndTakenBack() = runTest {
        val c = FakeEngineClient(Scenario.chatVersions)
        val m = folders("chat1", c)
        assertEquals(emptyList<String>(), m.given)
        val first = m.offered.first()
        assertTrue(m.offered.all { it.startsWith("home/Studio/") })
        m.add(first)
        assertEquals(listOf(first), m.given)
        assertFalse("one it has isn't offered again", first in m.offered)
        m.typed = " Documents/taxes "
        m.addTyped()
        assertEquals(listOf(first, "home/Studio/Documents/taxes"), m.given)
        assertEquals("", m.typed)
        m.remove(first)
        assertEquals(listOf("home/Studio/Documents/taxes"), m.given)
        assertEquals(listOf<BoxAct>(BoxAct.Folder(first, true), BoxAct.Folder("home/Studio/Documents/taxes", true), BoxAct.Folder(first, false)), c.acts)
    }

    @Test fun aRefusalIsSaidInTheEnvironmentsWords() = runTest {
        val c = FakeEngineClient(Scenario.chatVersions)
        val m = folders("chat1", c)
        c.startRefusal = "home/Studio/nowhere isn't there"
        m.typed = "nowhere"
        m.addTyped()
        assertEquals("home/Studio/nowhere isn't there", m.refused)
        assertEquals("what was typed stays, to be corrected", "nowhere", m.typed)
        assertEquals(emptyList<String>(), m.given)
    }
}
